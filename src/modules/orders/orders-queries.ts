import { HttpStatus } from '@nestjs/common';
import type { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { paginate, statusCountFacet, type PaginatedResult } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import { phonesMatch } from '../reservations/reservation-engine';
import { CodeAttemptLimiter } from '../reservations/code-attempt-limiter';
import type { OrderListQueryDto } from './orders.dto';
import { OrdersPricingPresenter } from './orders-pricing-presenter';
import { presentPayment } from '../payments/payments-shared';

export const ORDER_STATUSES = [
  'NEW', 'ACCEPTED', 'PREPARING', 'READY',
  'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED',
] as const satisfies readonly OrderStatus[];

/** Read-side collaborator for OrdersService (see facade). */
export class OrdersQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codeLimiter: CodeAttemptLimiter,
    private readonly presenter: OrdersPricingPresenter,
  ) {}

  // ---------------------------------------------------------- guest access

  async findByCodeVerified(code: string, phone: string) {
    const normalized = code.trim().toUpperCase();
    // Per-sequence + per-phone failed-attempt limiter (shared with
    // reservations): guessing codes with a known phone, or phones for
    // a known code, trips 429 instead of enumerating orders.
    await this.codeLimiter.assertNotLimited(normalized, phone);
    const order = await this.prisma.order.findUnique({
      where: { code: normalized },
      include: { items: { include: { itemModifiers: true } } },
    });
    // Same error for unknown code and wrong phone: no enumeration oracle.
    if (!order || !phonesMatch(order.guestPhone, phone)) {
      await this.codeLimiter.recordFailure(normalized, phone);
      throw new AppError(
        ErrorCodes.NOT_FOUND,
        'No order matches that code and phone number. Check both and try again.',
        HttpStatus.NOT_FOUND,
        { field: 'code' },
      );
    }
    await this.codeLimiter.clear(normalized, phone);
    return order;
  }

  async getByCode(code: string, phone: string) {
    return this.presenter.serialize(await this.findByCodeVerified(code, phone));
  }

  /** Cart payload to re-order, priced at today's menu with availability. */
  async reorder(code: string, phone: string) {
    const order = await this.findByCodeVerified(code, phone);
    const menuItemIds = order.items
      .map((i) => i.menuItemId)
      .filter((id): id is string => Boolean(id));
    const current = await this.prisma.menuItem.findMany({
      where: { id: { in: menuItemIds } },
      select: {
        id: true, name: true, priceCents: true, status: true, deletedAt: true,
        variants: { where: { isActive: true }, select: { id: true, name: true } },
      },
    });
    const byId = new Map(current.map((i) => [i.id, i]));
    // Modifier options can be retired after the original order; a
    // reorder carrying a dead option id would only fail at checkout.
    const optionIds = [...new Set(order.items.flatMap((i) =>
      i.itemModifiers.map((m) => m.modifierOptionId).filter((id): id is string => Boolean(id))))];
    const options = optionIds.length
      ? await this.prisma.modifierOption.findMany({
          where: { id: { in: optionIds } },
          select: { id: true, isAvailable: true },
        })
      : [];
    const optionAvailable = new Map(options.map((o) => [o.id, o.isAvailable]));
    return {
      originalCode: order.code,
      type: order.type,
      items: order.items.map((item) => {
        const now = item.menuItemId ? byId.get(item.menuItemId) : undefined;
        // OrderItem has no variantId column (schema gap, reported):
        // the variant survives only in the "Dish (Variant)" snapshot.
        // Recover it by name; if the dish now has variants but the
        // ordered one is gone, flag the line instead of silently
        // reordering a different size at a different price.
        let variantId: string | null = null;
        let variantGone = false;
        if (now && now.variants.length > 0) {
          const prefix = `${now.name} (`;
          const snapshotVariant =
            item.nameSnapshot.startsWith(prefix) && item.nameSnapshot.endsWith(')')
              ? item.nameSnapshot.slice(prefix.length, -1)
              : null;
          const match = snapshotVariant
            ? now.variants.find((v) => v.name === snapshotVariant)
            : undefined;
          if (match) variantId = match.id;
          else variantGone = true;
        }
        const modifierOptionIds = item.itemModifiers
          .map((m) => m.modifierOptionId)
          .filter((id): id is string => Boolean(id));
        const modifierGone = modifierOptionIds.some(
          (id) => optionAvailable.get(id) !== true,
        );
        const available = Boolean(
          now && !now.deletedAt && now.status === 'LIVE' && !variantGone && !modifierGone,
        );
        return {
          menuItemId: item.menuItemId,
          variantId,
          name: item.nameSnapshot,
          quantity: item.quantity,
          modifierOptionIds,
          note: item.note,
          priceAtOrderCents: item.unitPriceCents,
          currentBasePriceCents: now?.priceCents ?? null,
          available,
          unavailableReason: available
            ? null
            : now?.status === 'SOLD_OUT'
              ? 'Sold out right now'
              : variantGone
                ? 'That size is no longer available; please choose again'
                : modifierGone
                  ? 'One of the chosen options is no longer available; please choose again'
                  : 'No longer on the menu',
        };
      }),
    };
  }

  // ---------------------------------------------------------------- admin

  async list(
    query: OrderListQueryDto,
  ): Promise<PaginatedResult<unknown> & { statusCounts: Record<OrderStatus, number> }> {
    // Facet scope: type/search filters, but NOT the status filter, so
    // each pipeline chip shows its count under the current selection.
    const facetWhere: Prisma.OrderWhereInput = {
      ...(query.type ? { type: query.type as 'PICKUP' | 'DELIVERY' } : {}),
      ...(query.search
        ? {
            OR: [
              { code: { contains: query.search, mode: 'insensitive' } },
              { guestName: { contains: query.search, mode: 'insensitive' } },
              { guestPhone: { contains: query.search } },
            ],
          }
        : {}),
    };
    const where: Prisma.OrderWhereInput = {
      ...facetWhere,
      ...(query.status ? { status: query.status as OrderStatus } : {}),
    };
    const [[items, total], grouped] = await Promise.all([
      this.prisma.$transaction([
        this.prisma.order.findMany({
          where,
          orderBy: parseSort(query.sort, ['placedAt', 'promisedAt', 'totalCents'], {
            placedAt: 'desc',
          }) as never,
          skip: query.skip,
          take: query.take,
          // Round-31C: serialize() reads only these item/modifier
          // fields (was full rows incl. the modifiers JSON blob).
          include: {
            items: {
              select: {
                id: true, menuItemId: true, nameSnapshot: true,
                unitPriceCents: true, quantity: true, lineTotalCents: true,
                note: true,
                itemModifiers: {
                  select: {
                    modifierOptionId: true, groupNameSnapshot: true,
                    optionNameSnapshot: true, priceDeltaCents: true,
                  },
                },
              },
            },
          },
        }),
        this.prisma.order.count({ where }),
      ]),
      this.prisma.order.groupBy({
        by: ['status'], where: facetWhere, _count: { _all: true },
      }),
    ]);
    return {
      ...paginate(items.map((o) => this.presenter.serialize(o, true)), total, query.page, query.limit),
      statusCounts: statusCountFacet(ORDER_STATUSES, grouped),
    };
  }

  async getAdmin(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: { include: { itemModifiers: true } },
        payments: { include: { refunds: true } },
      },
    });
    if (!order) throw AppError.notFound('Order');
    return { ...this.presenter.serialize(order, true), payments: order.payments.map(presentPayment) };
  }
}
