/**
 * Promotions service — admins manage promo codes and guests check a code
 * before paying.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma, PromoType } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort, type ListQueryDto } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import { definedOnly, writeAudit } from '../restaurant-config/shared';
import { evaluatePromo, normalizePromoCode } from './promo-validation';
import type { CreatePromoDto, UpdatePromoDto, ValidatePromoDto } from './promotions.dto';

function bad(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST);
}

function parseOptionalDateTime(
  value: string | null | undefined,
  field: string,
): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw bad(`${field} must be a valid ISO date-time.`);
  return date;
}

@Injectable()
export class PromotionsService {
  constructor(private readonly prisma: PrismaService) {}

  private validateShape(shape: {
    type: PromoType;
    percentOff?: number | null;
    amountOffCents?: number | null;
    startsAt?: Date | null;
    endsAt?: Date | null;
  }) {
    if (shape.type === 'PERCENT' && (shape.percentOff === undefined || shape.percentOff === null)) {
      throw bad('percentOff is required for a PERCENT promo code.');
    }
    if (
      shape.type === 'FIXED_AMOUNT' &&
      (shape.amountOffCents === undefined || shape.amountOffCents === null)
    ) {
      throw bad('amountOffCents is required for a FIXED_AMOUNT promo code.');
    }
    if (
      shape.percentOff !== undefined && shape.percentOff !== null &&
      (shape.percentOff < 1 || shape.percentOff > 100)
    ) {
      throw bad('percentOff must be between 1 and 100 percent.');
    }
    if (
      shape.amountOffCents !== undefined && shape.amountOffCents !== null &&
      (shape.amountOffCents < 1 || shape.amountOffCents > 1_000_000)
    ) {
      throw bad('amountOffCents must be between 1 and 1,000,000 cents.');
    }
    if (shape.startsAt && shape.endsAt && shape.startsAt > shape.endsAt) {
      throw bad('startsAt must be before endsAt.');
    }
  }

  async listPromos(query: ListQueryDto) {
    const where: Prisma.PromoCodeWhereInput = {
      deletedAt: null,
      ...(query.search
        ? { code: { contains: query.search.toUpperCase(), mode: 'insensitive' as const } }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.promoCode.findMany({
        where,
        orderBy: parseSort(query.sort, ['code', 'type', 'usedCount', 'createdAt', 'endsAt'], {
          createdAt: 'desc',
        }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.promoCode.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async getPromo(id: string) {
    const promo = await this.prisma.promoCode.findFirst({
      where: { id, deletedAt: null },
    });
    if (!promo) throw AppError.notFound('Promo code');
    return promo;
  }

  async createPromo(dto: CreatePromoDto, actorId: string) {
    const startsAt = parseOptionalDateTime(dto.startsAt, 'startsAt');
    const endsAt = parseOptionalDateTime(dto.endsAt, 'endsAt');
    this.validateShape({ ...dto, startsAt, endsAt });
    const code = normalizePromoCode(dto.code);
    // Round 17: the unique code constraint spans soft-deleted rows,
    // so a deleted code could never be recreated (raw P2002). A
    // still-live duplicate is an exact conflict; a soft-deleted one
    // is resurrected with the new terms and a fresh usage count, so
    // last season's redemptions do not eat this season's limit.
    const existing = await this.prisma.promoCode.findUnique({
      where: { code },
    });
    if (existing && !existing.deletedAt) {
      throw AppError.conflict(
        `Promo code "${code}" already exists. Edit it instead of creating a duplicate.`,
      );
    }
    const data = {
      ...definedOnly(dto),
      code,
      startsAt,
      endsAt,
    };
    const promo = existing
      ? await this.prisma.promoCode.update({
          where: { id: existing.id },
          // Fields the new terms omit must not leak from the old
          // incarnation (a stale percentOff/maxDiscount/window).
          data: Object.assign(
            {
              percentOff: null,
              amountOffCents: null,
              minSubtotalCents: 0,
              maxDiscountCents: null,
              usageLimit: null,
            },
            data,
            {
              startsAt: startsAt ?? null,
              endsAt: endsAt ?? null,
              isActive: dto.isActive ?? true,
              usedCount: 0,
              deletedAt: null,
            },
          ),
        })
      : await this.prisma.promoCode.create({ data });
    await writeAudit(this.prisma, {
      actorId, action: 'promo.create', entityType: 'PromoCode',
      entityId: promo.id, after: promo,
    });
    return promo;
  }

  async updatePromo(id: string, dto: UpdatePromoDto, actorId: string) {
    const before = await this.getPromo(id);
    const startsAt = parseOptionalDateTime(dto.startsAt, 'startsAt');
    const endsAt = parseOptionalDateTime(dto.endsAt, 'endsAt');
    const merged = {
      type: dto.type ?? before.type,
      percentOff: dto.percentOff === undefined ? before.percentOff : dto.percentOff,
      amountOffCents:
        dto.amountOffCents === undefined ? before.amountOffCents : dto.amountOffCents,
      startsAt: startsAt === undefined ? before.startsAt : startsAt,
      endsAt: endsAt === undefined ? before.endsAt : endsAt,
    };
    this.validateShape(merged);
    // Round-6 invariant: usedCount <= usageLimit. Lowering the limit
    // below redemptions already made would break it (and strand the
    // count above the cap forever); reject with the exact numbers.
    if (dto.usageLimit !== undefined && dto.usageLimit !== null
      && dto.usageLimit < before.usedCount) {
      throw bad(
        `usageLimit cannot be below the ${before.usedCount} redemption(s) already made.`,
      );
    }
    const promo = await this.prisma.promoCode.update({
      where: { id },
      data: {
        ...definedOnly(dto),
        ...(dto.code ? { code: normalizePromoCode(dto.code) } : {}),
        startsAt,
        endsAt,
      },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'promo.update', entityType: 'PromoCode',
      entityId: id, before, after: promo,
    });
    return promo;
  }

  async deletePromo(id: string, actorId: string) {
    const before = await this.getPromo(id);
    const promo = await this.prisma.promoCode.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'promo.delete', entityType: 'PromoCode',
      entityId: id, before, after: promo,
    });
    return { deleted: true, id };
  }

  /**
   * Public validation for checkout. Exact rejection reasons; usage is
   * NOT consumed here (order placement increments usedCount).
   */
  async validatePromo(dto: ValidatePromoDto) {
    const code = normalizePromoCode(dto.code);
    const promo = await this.prisma.promoCode.findUnique({ where: { code } });
    const result = evaluatePromo(promo, {
      subtotalCents: dto.subtotalCents,
      deliveryFeeCents: dto.deliveryFeeCents,
    });
    if (!result.valid) {
      throw new AppError(
        result.reason === 'NOT_FOUND' ? ErrorCodes.NOT_FOUND : ErrorCodes.VALIDATION_ERROR,
        result.message,
        result.reason === 'NOT_FOUND' ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST,
        { reason: result.reason },
      );
    }
    if (result.type === 'FREE_DELIVERY' && dto.orderType === 'PICKUP') {
      // Grants nothing on pickup and is not consumed at checkout.
      return {
        ...result,
        deliveryDiscountCents: 0,
        message: `Promo code "${result.code}" only applies to delivery orders; it will not be used for pickup.`,
      };
    }
    return {
      ...result,
      message:
        result.type === 'FREE_DELIVERY'
          ? `Promo code "${result.code}" applied: delivery is free.`
          : `Promo code "${result.code}" applied.`,
    };
  }
}
