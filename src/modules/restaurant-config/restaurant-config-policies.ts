import type { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort, type ListQueryDto } from '../../common/dto/list-query.dto';
import { definedOnly, writeAudit } from './shared';
import type {
  CancellationPolicyDto,
  CreateFeeDto,
  CreateTaxDto,
  ReservationPolicyDto,
  UpdateFeeDto,
  UpdateTaxDto,
} from './dto';
import {
  RestaurantConfigCollaborator,
  bad,
  parseOptionalDateTime,
} from './restaurant-config-shared';

/**
 * Reservation/cancellation policies, taxes and fees. Moved verbatim from
 * RestaurantConfigService (round-10 split).
 */
export class RestaurantConfigPolicies extends RestaurantConfigCollaborator {
  // ----------------------------------------------------------------- policies
  async listReservationPolicies(query: ListQueryDto) {
    const [items, total] = await Promise.all([
      this.prisma.reservationPolicy.findMany({
        orderBy: parseSort(query.sort, ['createdAt', 'updatedAt'], { updatedAt: 'desc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.reservationPolicy.count(),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  private validateReservationPolicy(
    dto: ReservationPolicyDto,
    base?: {
      minPartySize: number; maxOnlinePartySize: number;
      bookingWindowDays?: number; minAdvanceMinutes?: number;
    },
  ) {
    const min = dto.minPartySize ?? base?.minPartySize ?? 1;
    const max = dto.maxOnlinePartySize ?? base?.maxOnlinePartySize ?? 8;
    if (min > max) throw bad('minPartySize must not be greater than maxOnlinePartySize.');
    // Round-18C: a minimum advance longer than the whole booking
    // window makes every slot unbookable with no error anywhere.
    const windowDays = dto.bookingWindowDays ?? base?.bookingWindowDays;
    const minAdvance = dto.minAdvanceMinutes ?? base?.minAdvanceMinutes;
    if (windowDays !== undefined && minAdvance !== undefined
      && minAdvance > windowDays * 24 * 60) {
      throw bad(
        'minAdvanceMinutes must not exceed the booking window (bookingWindowDays); no reservation could ever be made.',
      );
    }
  }

  async createReservationPolicy(dto: ReservationPolicyDto, actorId: string) {
    this.validateReservationPolicy(dto);
    if (dto.locationId) await this.resolveLocation(dto.locationId);
    const item = await this.prisma.reservationPolicy.create({ data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'reservation_policy.create', entityType: 'ReservationPolicy',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateReservationPolicy(id: string, dto: ReservationPolicyDto, actorId: string) {
    if (dto.locationId) await this.resolveLocation(dto.locationId);
    const { before, item } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ReservationPolicy" WHERE id = ${id} FOR UPDATE`;
      const beforeRow = await tx.reservationPolicy.findUnique({ where: { id } });
      if (!beforeRow) throw AppError.notFound('Reservation policy');
      this.validateReservationPolicy(dto, beforeRow);
      const updated = await tx.reservationPolicy.update({
        where: { id },
        data: definedOnly(dto),
      });
      return { before: beforeRow, item: updated };
    });
    await writeAudit(this.prisma, {
      actorId, action: 'reservation_policy.update', entityType: 'ReservationPolicy',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteReservationPolicy(id: string, actorId: string) {
    const before = await this.prisma.reservationPolicy.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Reservation policy');
    await this.prisma.reservationPolicy.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'reservation_policy.delete', entityType: 'ReservationPolicy',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  async listCancellationPolicies(query: ListQueryDto) {
    const [items, total] = await Promise.all([
      this.prisma.cancellationPolicy.findMany({
        orderBy: parseSort(query.sort, ['createdAt', 'updatedAt'], { updatedAt: 'desc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.cancellationPolicy.count(),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createCancellationPolicy(dto: CancellationPolicyDto, actorId: string) {
    if (dto.locationId) await this.resolveLocation(dto.locationId);
    const item = await this.prisma.cancellationPolicy.create({ data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'cancellation_policy.create', entityType: 'CancellationPolicy',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateCancellationPolicy(id: string, dto: CancellationPolicyDto, actorId: string) {
    if (dto.locationId) await this.resolveLocation(dto.locationId);
    const { before, item } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CancellationPolicy" WHERE id = ${id} FOR UPDATE`;
      const beforeRow = await tx.cancellationPolicy.findUnique({ where: { id } });
      if (!beforeRow) throw AppError.notFound('Cancellation policy');
      const updated = await tx.cancellationPolicy.update({
        where: { id },
        data: definedOnly(dto),
      });
      return { before: beforeRow, item: updated };
    });
    await writeAudit(this.prisma, {
      actorId, action: 'cancellation_policy.update', entityType: 'CancellationPolicy',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteCancellationPolicy(id: string, actorId: string) {
    const before = await this.prisma.cancellationPolicy.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Cancellation policy');
    await this.prisma.cancellationPolicy.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'cancellation_policy.delete', entityType: 'CancellationPolicy',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  // ------------------------------------------------------------------ tax/fees
  async listTaxes(query: ListQueryDto) {
    const where: Prisma.TaxConfigurationWhereInput = query.search
      ? { name: { contains: query.search, mode: 'insensitive' as const } }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.taxConfiguration.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'rateMilliPercent', 'createdAt'], { name: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.taxConfiguration.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createTax(dto: CreateTaxDto, actorId: string) {
    if (dto.locationId) await this.resolveLocation(dto.locationId);
    const effectiveFrom = parseOptionalDateTime(dto.effectiveFrom, 'effectiveFrom');
    const effectiveTo = parseOptionalDateTime(dto.effectiveTo, 'effectiveTo');
    if (effectiveFrom && effectiveTo && effectiveFrom >= effectiveTo) {
      throw bad('effectiveFrom must be before effectiveTo.');
    }
    const item = await this.prisma.taxConfiguration.create({
      data: { ...definedOnly(dto), effectiveFrom, effectiveTo },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'tax.create', entityType: 'TaxConfiguration',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateTax(id: string, dto: UpdateTaxDto, actorId: string) {
    const before = await this.prisma.taxConfiguration.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Tax configuration');
    const effectiveFrom = parseOptionalDateTime(dto.effectiveFrom, 'effectiveFrom');
    const effectiveTo = parseOptionalDateTime(dto.effectiveTo, 'effectiveTo');
    const from = effectiveFrom === undefined ? before.effectiveFrom : effectiveFrom;
    const to = effectiveTo === undefined ? before.effectiveTo : effectiveTo;
    if (from && to && from >= to) throw bad('effectiveFrom must be before effectiveTo.');
    const item = await this.prisma.taxConfiguration.update({
      where: { id },
      data: { ...definedOnly(dto), effectiveFrom, effectiveTo },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'tax.update', entityType: 'TaxConfiguration',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteTax(id: string, actorId: string) {
    const before = await this.prisma.taxConfiguration.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Tax configuration');
    await this.prisma.taxConfiguration.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'tax.delete', entityType: 'TaxConfiguration',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  private validateFee(type: string, amountCents?: number | null, percentMilli?: number | null) {
    if (type === 'FIXED' && (amountCents === undefined || amountCents === null)) {
      throw bad('amountCents is required for a FIXED fee.');
    }
    if (type === 'PERCENT' && (percentMilli === undefined || percentMilli === null)) {
      throw bad('percentMilli is required for a PERCENT fee (2500 = 2.5%).');
    }
  }

  async listFees(query: ListQueryDto) {
    const where: Prisma.FeeConfigurationWhereInput = query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' as const } },
            { key: { contains: query.search, mode: 'insensitive' as const } },
          ],
        }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.feeConfiguration.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'key', 'createdAt'], { name: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.feeConfiguration.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createFee(dto: CreateFeeDto, actorId: string) {
    if (dto.locationId) await this.resolveLocation(dto.locationId);
    this.validateFee(dto.type ?? 'FIXED', dto.amountCents, dto.percentMilli);
    const item = await this.prisma.feeConfiguration.create({ data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'fee.create', entityType: 'FeeConfiguration',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateFee(id: string, dto: UpdateFeeDto, actorId: string) {
    const before = await this.prisma.feeConfiguration.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Fee configuration');
    this.validateFee(
      dto.type ?? before.type,
      dto.amountCents === undefined ? before.amountCents : dto.amountCents,
      dto.percentMilli === undefined ? before.percentMilli : dto.percentMilli,
    );
    const item = await this.prisma.feeConfiguration.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'fee.update', entityType: 'FeeConfiguration',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteFee(id: string, actorId: string) {
    const before = await this.prisma.feeConfiguration.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Fee configuration');
    await this.prisma.feeConfiguration.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'fee.delete', entityType: 'FeeConfiguration',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

}
