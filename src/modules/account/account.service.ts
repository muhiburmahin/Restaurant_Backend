/**
 * Account service — a logged-in guest sees and manages only their own
 * reservations and orders here. It also handles reordering a past order.
 */
import { Injectable } from '@nestjs/common';
import type {
  Order,
  OrderStatus,
  Prisma,
  Reservation,
  ReservationStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError } from '../../common/errors/app-error';
import { paginate, type PaginatedResult } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import { ReservationsService } from '../reservations/reservations.service';
import { OrdersService } from '../orders/orders.service';
import { maskEmail, maskPhone, pickupCodeVisible } from '../orders/pricing';
import type {
  AccountCancelDto,
  AccountModifyReservationDto,
  AccountOrdersQueryDto,
  AccountReservationsQueryDto,
} from './account.dto';

/**
 * My Account bookings/orders (design screen 20).
 *
 * Ownership rule for every method here: rows are matched by
 * `id + userId = caller` (lists by `userId = caller` alone). Another
 * account's record is indistinguishable from a missing one (404, no
 * enumeration oracle). Mutations delegate to the shared guest paths in
 * ReservationsService/OrdersService (deposit refunds, balance restore,
 * state machines) using the booking phone already on the owned row —
 * the caller never supplies a phone or code.
 */

const UPCOMING_RESERVATION_STATUSES: ReservationStatus[] = [
  'PENDING',
  'CONFIRMED',
  'SEATED',
];
const FINISHED_RESERVATION_STATUSES: ReservationStatus[] = [
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
];
const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  'NEW',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'OUT_FOR_DELIVERY',
];
const PAST_ORDER_STATUSES: OrderStatus[] = ['DELIVERED', 'COLLECTED', 'CANCELLED'];

// Round-31C: narrowed to the fields the serializers below read
// (was full area/table/item/modifier rows incl. the modifiers JSON).
const RESERVATION_INCLUDE = {
  area: { select: { slug: true, name: true } },
  location: { select: { slug: true, name: true, timezone: true } },
  reservationTables: {
    select: {
      tableId: true, blocking: true,
      table: { select: { label: true, seats: true } },
    },
  },
  // Round 36C past-booking spend: captured deposit payments only
  // (same status set as ReservationDepositService.depositPaidCents),
  // with succeeded refunds so the serializer can net them out.
  payments: {
    where: {
      purpose: 'RESERVATION_DEPOSIT',
      status: { in: ['DEPOSIT_HELD', 'PAID', 'PARTIALLY_REFUNDED'] },
    },
    select: {
      amountCents: true,
      refunds: {
        where: { status: 'SUCCEEDED' },
        select: { amountCents: true },
      },
    },
  },
} satisfies Prisma.ReservationInclude;

const ORDER_INCLUDE = {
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
} satisfies Prisma.OrderInclude;

type ReservationRow = Reservation & {
  area?: { slug: string; name: string } | null;
  location?: { slug: string; name: string; timezone: string } | null;
  reservationTables?: Array<{
    tableId: string;
    blocking: boolean;
    table?: { label: string; seats: number } | null;
  }>;
  payments?: Array<{
    amountCents: number;
    refunds?: Array<{ amountCents: number }>;
  }>;
};

type OrderRow = Order & {
  items?: Array<{
    id: string;
    menuItemId: string | null;
    nameSnapshot: string;
    unitPriceCents: number;
    quantity: number;
    lineTotalCents: number;
    note: string | null;
    itemModifiers?: Array<{
      modifierOptionId: string | null;
      groupNameSnapshot: string;
      optionNameSnapshot: string;
      priceDeltaCents: number;
    }>;
  }>;
};

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reservations: ReservationsService,
    private readonly orders: OrdersService,
  ) {}

  // ---------------------------------------------------------- reservations

  async listReservations(
    userId: string,
    query: AccountReservationsQueryDto,
    now = new Date(),
  ): Promise<PaginatedResult<ReturnType<AccountService['serializeReservation']>>> {
    const scope = query.scope ?? 'upcoming';
    const where: Prisma.ReservationWhereInput = {
      userId,
      ...(query.status ? { status: query.status as ReservationStatus } : {}),
      ...(scope === 'upcoming'
        ? {
            startsAt: { gte: now },
            // An explicit status filter wins over the scope status set.
            ...(query.status
              ? {}
              : { status: { in: UPCOMING_RESERVATION_STATUSES } }),
          }
        : scope === 'past'
          ? {
              OR: [
                { startsAt: { lt: now } },
                { status: { in: FINISHED_RESERVATION_STATUSES } },
              ],
            }
          : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.reservation.findMany({
        where,
        orderBy: parseSort(
          query.sort,
          ['startsAt', 'createdAt', 'partySize'],
          scope === 'upcoming' ? { startsAt: 'asc' } : { startsAt: 'desc' },
        ) as never,
        skip: query.skip,
        take: query.take,
        include: RESERVATION_INCLUDE,
      }),
      this.prisma.reservation.count({ where }),
    ]);
    const points = await this.loyaltyPointsByReservation(
      userId,
      items.map((r) => r.id),
    );
    return paginate(
      items.map((r) =>
        this.serializeReservation(r as ReservationRow, now, points.get(r.id) ?? 0),
      ),
      total,
      query.page,
      query.limit,
    );
  }

  async getReservation(userId: string, id: string) {
    const row = await this.ownedReservation(userId, id);
    const points = await this.loyaltyPointsByReservation(userId, [row.id]);
    return this.serializeReservation(row, new Date(), points.get(row.id) ?? 0);
  }

  /**
   * Points earned per reservation (round 36C): sum of the caller's
   * EARN_RESERVATION ledger entries keyed by reservationId (written
   * by the loyalty.earn_reservation handler on completion, earn
   * basis = deposit credit applied). No relation from Reservation
   * to LoyaltyTransaction exists, hence the separate grouped query;
   * scoping by the caller's loyalty account keeps it own-data only
   * even though the ids already came from owned rows. Reservations
   * with no entry (not completed, no deposit credit, earn still
   * queued) are absent from the map and serialize as 0.
   */
  private async loyaltyPointsByReservation(
    userId: string,
    reservationIds: string[],
  ): Promise<Map<string, number>> {
    if (reservationIds.length === 0) return new Map();
    const grouped = await this.prisma.loyaltyTransaction.groupBy({
      by: ['reservationId'],
      where: {
        reservationId: { in: reservationIds },
        type: 'EARN_RESERVATION',
        account: { userId },
      },
      _sum: { points: true },
    });
    const points = new Map<string, number>();
    for (const row of grouped) {
      if (row.reservationId) {
        points.set(row.reservationId, Math.max(0, row._sum.points ?? 0));
      }
    }
    return points;
  }

  async modifyReservation(
    userId: string,
    id: string,
    dto: AccountModifyReservationDto,
  ) {
    const row = await this.ownedReservation(userId, id);
    // Shared guest modify path (availability, deposit diff, locks); the
    // phone proof comes from the owned row, never from the caller.
    return this.reservations.modifyByCode(row.code, {
      ...dto,
      phone: row.guestPhone,
    });
  }

  async cancelReservation(userId: string, id: string, dto: AccountCancelDto) {
    const row = await this.ownedReservation(userId, id);
    return this.reservations.cancelByCode(row.code, {
      phone: row.guestPhone,
      reason: dto.reason,
    });
  }

  private async ownedReservation(
    userId: string,
    id: string,
  ): Promise<ReservationRow> {
    const row = await this.prisma.reservation.findFirst({
      where: { id, userId },
      include: RESERVATION_INCLUDE,
    });
    if (!row) throw AppError.notFound('Reservation');
    return row as ReservationRow;
  }

  private serializeReservation(
    r: ReservationRow,
    now = new Date(),
    loyaltyPointsEarned = 0,
  ) {
    const mutable =
      (r.status === 'PENDING' || r.status === 'CONFIRMED') &&
      r.startsAt.getTime() > now.getTime();
    // Net deposit actually captured: captured deposit payments
    // minus succeeded refunds (fully-refunded payments fall out of
    // the include's status filter, so they contribute 0). Includes
    // deposit applied to the bill at completion and forfeited
    // deposit — both are money the guest actually spent here. The
    // in-person bill total is never recorded, so this is deposit
    // spend only, never presented as total spend.
    const depositPaidCents = Math.max(
      0,
      (r.payments ?? []).reduce(
        (sum, p) =>
          sum +
          p.amountCents -
          (p.refunds ?? []).reduce((s, refund) => s + refund.amountCents, 0),
        0,
      ),
    );
    return {
      id: r.id,
      code: r.code,
      status: r.status,
      source: r.source,
      guestName: r.guestName,
      guestPhone: maskPhone(r.guestPhone),
      guestEmail: maskEmail(r.guestEmail),
      partySize: r.partySize,
      date: r.date.toISOString().slice(0, 10),
      time: r.time,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt?.toISOString() ?? null,
      timezone: r.location?.timezone ?? null,
      durationMinutes: r.durationMinutes,
      area: r.area ? { slug: r.area.slug, name: r.area.name } : null,
      tables: (r.reservationTables ?? [])
        .filter((t) => t.blocking)
        .map((t) => ({ id: t.tableId, label: t.table?.label, seats: t.table?.seats })),
      occasion: r.occasion,
      allergyNote: r.allergyNote,
      guestNote: r.guestNote,
      depositRequiredCents: r.depositRequiredCents,
      depositStatus: r.depositStatus,
      depositPaidCents,
      loyaltyPointsEarned,
      holdExpiresAt: r.holdExpiresAt?.toISOString() ?? null,
      locationId: r.locationId,
      locationSlug: r.location?.slug ?? null,
      locationName: r.location?.name ?? null,
      canModify: mutable,
      canCancel: mutable,
      seatedAt: r.seatedAt?.toISOString() ?? null,
      completedAt: r.completedAt?.toISOString() ?? null,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      cancelReason: r.cancelReason,
      noShowAt: r.noShowAt?.toISOString() ?? null,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  // ---------------------------------------------------------------- orders

  async listOrders(
    userId: string,
    query: AccountOrdersQueryDto,
  ): Promise<PaginatedResult<ReturnType<AccountService['serializeOrder']>>> {
    const scope = query.scope ?? 'all';
    const where: Prisma.OrderWhereInput = {
      userId,
      ...(query.status
        ? { status: query.status as OrderStatus }
        : scope === 'active'
          ? { status: { in: ACTIVE_ORDER_STATUSES } }
          : scope === 'past'
            ? { status: { in: PAST_ORDER_STATUSES } }
            : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: parseSort(query.sort, ['placedAt', 'totalCents'], {
          placedAt: 'desc',
        }) as never,
        skip: query.skip,
        take: query.take,
        include: ORDER_INCLUDE,
      }),
      this.prisma.order.count({ where }),
    ]);
    return paginate(
      items.map((o) => this.serializeOrder(o as OrderRow)),
      total,
      query.page,
      query.limit,
    );
  }

  async getOrder(userId: string, id: string) {
    const row = await this.ownedOrder(userId, id);
    return this.serializeOrder(row);
  }

  /** Reorder cart data (current prices/availability) for an owned order. */
  async reorderOrder(userId: string, id: string) {
    const row = await this.ownedOrder(userId, id);
    return this.orders.reorder(row.code, row.guestPhone);
  }

  async cancelOrder(userId: string, id: string, dto: AccountCancelDto) {
    const row = await this.ownedOrder(userId, id);
    // Shared guest cancel path: NEW-only rule, balance restore, refund.
    return this.orders.cancelByCode(row.code, row.guestPhone, dto.reason);
  }

  private async ownedOrder(userId: string, id: string): Promise<OrderRow> {
    const row = await this.prisma.order.findFirst({
      where: { id, userId },
      include: ORDER_INCLUDE,
    });
    if (!row) throw AppError.notFound('Order');
    return row as OrderRow;
  }

  private serializeOrder(o: OrderRow) {
    const items = (o.items ?? []).map((i) => ({
      id: i.id,
      menuItemId: i.menuItemId,
      name: i.nameSnapshot,
      quantity: i.quantity,
      unitPriceCents: i.unitPriceCents,
      lineTotalCents: i.lineTotalCents,
      note: i.note,
      modifiers: (i.itemModifiers ?? []).map((m) => ({
        modifierOptionId: m.modifierOptionId,
        group: m.groupNameSnapshot,
        option: m.optionNameSnapshot,
        priceDeltaCents: m.priceDeltaCents,
      })),
    }));
    return {
      id: o.id,
      code: o.code,
      type: o.type,
      status: o.status,
      paymentStatus: o.paymentStatus,
      refundStatus: o.refundStatus,
      guestName: o.guestName,
      guestPhone: maskPhone(o.guestPhone),
      guestEmail: maskEmail(o.guestEmail),
      items,
      subtotalCents: o.subtotalCents,
      discountCents: o.discountCents,
      taxRateMilliPercent: o.taxRateMilliPercent,
      taxCents: o.taxCents,
      deliveryFeeCents: o.deliveryFeeCents,
      tipCents: o.tipCents,
      giftCardAppliedCents: o.giftCardAppliedCents,
      pointsRedeemed: o.pointsRedeemed,
      pointsValueCents: o.pointsValueCents,
      totalCents: o.totalCents,
      loyaltyPointsEarned: o.loyaltyPointsEarned,
      scheduledFor: o.scheduledFor?.toISOString() ?? null,
      promisedAt: o.promisedAt?.toISOString() ?? null,
      prepMinutes: o.prepMinutes,
      pickupCode: pickupCodeVisible(o.status) ? o.pickupCode : null,
      driverName: o.driverName,
      deliveryAddress: o.deliveryAddress,
      allergyNote: o.allergyNote,
      customerNote: o.customerNote,
      cancelReason: o.cancelReason,
      placedAt: o.placedAt.toISOString(),
      acceptedAt: o.acceptedAt?.toISOString() ?? null,
      readyAt: o.readyAt?.toISOString() ?? null,
      completedAt: o.completedAt?.toISOString() ?? null,
      cancelledAt: o.cancelledAt?.toISOString() ?? null,
      version: o.version,
      // Reorder support: everything the cart needs without a second call;
      // POST account/orders/:id/reorder re-prices against today's menu.
      canCancel: o.status === 'NEW',
      canReorder: items.length > 0,
      reorderItems: items.map((i) => ({
        menuItemId: i.menuItemId,
        name: i.name,
        quantity: i.quantity,
        modifierOptionIds: i.modifiers
          .map((m) => m.modifierOptionId)
          .filter((id): id is string => Boolean(id)),
        note: i.note,
      })),
    };
  }
}
