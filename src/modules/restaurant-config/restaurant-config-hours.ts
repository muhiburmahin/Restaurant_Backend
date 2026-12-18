import type { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import { definedOnly, parseTimeToMinutes, writeAudit } from './shared';
import type {
  CreateServicePeriodDto,
  CreateSpecialDateDto,
  DayHoursDto,
  LocationScopedQueryDto,
  UpdateServicePeriodDto,
  UpdateSpecialDateDto,
  UpsertHoursDto,
} from './dto';
import {
  RestaurantConfigCollaborator,
  bad,
  parseDateOnly,
  validateDayHours,
} from './restaurant-config-shared';

/**
 * Special-date projection (round 15): `date` is a @db.Date business
 * date — emit YYYY-MM-DD like the input and the reservation
 * serializer, not a midnight-UTC datetime.
 */
export function presentSpecialDate<T extends { date: Date }>(row: T) {
  return { ...row, date: row.date.toISOString().slice(0, 10) };
}

/**
 * Weekly hours, special dates and service periods. Moved verbatim from
 * RestaurantConfigService (round-10 split).
 */
export class RestaurantConfigHours extends RestaurantConfigCollaborator {
  // ------------------------------------------------------------------ hours
  async listHours(query: LocationScopedQueryDto) {
    const location = await this.resolveLocation(query.locationId);
    const items = await this.prisma.openingHour.findMany({
      where: { locationId: location.id },
      orderBy: { dayOfWeek: 'asc' },
    });
    return { locationId: location.id, timezone: location.timezone, items };
  }

  async upsertHours(dto: UpsertHoursDto, actorId: string) {
    const location = await this.resolveLocation(dto.locationId);
    if (dto.days.length === 0) throw bad('days must contain at least one day.');
    const seen = new Set<number>();
    for (const day of dto.days) {
      if (seen.has(day.dayOfWeek)) {
        throw bad(`days contains dayOfWeek ${day.dayOfWeek} more than once.`);
      }
      seen.add(day.dayOfWeek);
      validateDayHours(day);
    }
    const items = await this.prisma.$transaction(
      dto.days.map((day: DayHoursDto) =>
        this.prisma.openingHour.upsert({
          where: {
            locationId_dayOfWeek: { locationId: location.id, dayOfWeek: day.dayOfWeek },
          },
          create: {
            locationId: location.id,
            dayOfWeek: day.dayOfWeek,
            isClosed: day.isClosed ?? false,
            venueOpen: day.isClosed ? null : (day.venueOpen ?? null),
            venueClose: day.isClosed ? null : (day.venueClose ?? null),
            kitchenOpen: day.isClosed ? null : (day.kitchenOpen ?? null),
            kitchenClose: day.isClosed ? null : (day.kitchenClose ?? null),
          },
          update: {
            isClosed: day.isClosed ?? false,
            venueOpen: day.isClosed ? null : (day.venueOpen ?? null),
            venueClose: day.isClosed ? null : (day.venueClose ?? null),
            kitchenOpen: day.isClosed ? null : (day.kitchenOpen ?? null),
            kitchenClose: day.isClosed ? null : (day.kitchenClose ?? null),
          },
        }),
      ),
    );
    await writeAudit(this.prisma, {
      actorId, action: 'hours.update', entityType: 'OpeningHour',
      entityId: location.id, after: items,
    });
    return { locationId: location.id, timezone: location.timezone, items };
  }

  // ------------------------------------------------------------ special dates
  async listSpecialDates(query: LocationScopedQueryDto) {
    const location = await this.resolveLocation(query.locationId);
    const where = { locationId: location.id };
    const [items, total] = await Promise.all([
      this.prisma.specialDate.findMany({
        where,
        orderBy: parseSort(query.sort, ['date', 'label', 'createdAt'], { date: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.specialDate.count({ where }),
    ]);
    return paginate(items.map(presentSpecialDate), total, query.page, query.limit);
  }

  async createSpecialDate(dto: CreateSpecialDateDto, actorId: string) {
    const location = await this.resolveLocation(dto.locationId);
    validateDayHours({
      isClosed: dto.isClosed,
      venueOpen: dto.venueOpen ?? '00:00',
      venueClose: dto.venueClose ?? '23:59',
      kitchenClose: dto.kitchenClose,
    });
    this.validateSpecialDateMerged({
      isClosed: dto.isClosed ?? false,
      venueOpen: dto.venueOpen ?? null,
      venueClose: dto.venueClose ?? null,
      kitchenClose: dto.kitchenClose ?? null,
    });
    const item = await this.prisma.specialDate.create({
      data: {
        locationId: location.id,
        date: parseDateOnly(dto.date),
        label: dto.label,
        isClosed: dto.isClosed ?? false,
        venueOpen: dto.isClosed ? null : (dto.venueOpen ?? null),
        venueClose: dto.isClosed ? null : (dto.venueClose ?? null),
        kitchenClose: dto.isClosed ? null : (dto.kitchenClose ?? null),
        note: dto.note ?? null,
      },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'special_date.create', entityType: 'SpecialDate',
      entityId: item.id, after: item,
    });
    return presentSpecialDate(item);
  }

  private validateSpecialDateMerged(merged: {
    isClosed: boolean;
    venueOpen: string | null;
    venueClose: string | null;
    kitchenClose: string | null;
  }): void {
    if (merged.isClosed) return;
    if ((merged.venueOpen && !merged.venueClose) || (!merged.venueOpen && merged.venueClose)) {
      throw bad('venueOpen and venueClose must be set together for a special date, or both left empty to use regular hours.');
    }
    if (merged.venueOpen && merged.venueClose) {
      if (merged.venueOpen === merged.venueClose) {
        throw bad('venueOpen and venueClose must be different times.');
      }
      if (merged.kitchenClose) {
        const open = parseTimeToMinutes(merged.venueOpen) ?? 0;
        let venueClose = parseTimeToMinutes(merged.venueClose) ?? 0;
        let kitchenClose = parseTimeToMinutes(merged.kitchenClose) ?? 0;
        if (venueClose <= open) venueClose += 1440;
        if (kitchenClose <= open) kitchenClose += 1440;
        if (kitchenClose > venueClose) {
          throw bad('kitchenClose must not be after venueClose for a special date.');
        }
        if (kitchenClose <= open) {
          throw bad('kitchenClose must be after venueOpen for a special date.');
        }
      }
    }
  }

  async updateSpecialDate(id: string, dto: UpdateSpecialDateDto, actorId: string) {
    const { before, item } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SpecialDate" WHERE id = ${id} FOR UPDATE`;
      const beforeRow = await tx.specialDate.findUnique({ where: { id } });
      if (!beforeRow) throw AppError.notFound('Special date');
      const merged = { ...beforeRow, ...definedOnly(dto) };
      this.validateSpecialDateMerged(merged);
      const data: Record<string, unknown> = {
        ...definedOnly(dto),
        ...(dto.date ? { date: parseDateOnly(dto.date) } : {}),
      };
      if (merged.isClosed) {
        data.venueOpen = null;
        data.venueClose = null;
        data.kitchenClose = null;
      }
      const updated = await tx.specialDate.update({ where: { id }, data });
      return { before: beforeRow, item: updated };
    });
    await writeAudit(this.prisma, {
      actorId, action: 'special_date.update', entityType: 'SpecialDate',
      entityId: id, before, after: item,
    });
    return presentSpecialDate(item);
  }

  async deleteSpecialDate(id: string, actorId: string) {
    const before = await this.prisma.specialDate.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Special date');
    await this.prisma.specialDate.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'special_date.delete', entityType: 'SpecialDate',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  // ----------------------------------------------------------- service periods
  private validateServicePeriod(startTime: string, endTime: string, lastSeatingTime?: string | null) {
    if (startTime === endTime) throw bad('startTime and endTime must be different times.');
    const start = parseTimeToMinutes(startTime) ?? 0;
    let end = parseTimeToMinutes(endTime) ?? 0;
    if (end <= start) end += 1440; // overnight period, e.g. 17:00-02:00
    if (end - start > 18 * 60) {
      throw bad('A service period must not span more than 18 hours.');
    }
    if (lastSeatingTime) {
      let last = parseTimeToMinutes(lastSeatingTime) ?? 0;
      if (last < start) last += 1440; // last seating past midnight
      if (last < start || last > end) {
        throw bad('lastSeatingTime must be between startTime and endTime (past-midnight seatings are allowed for overnight periods).');
      }
    }
  }

  async listServicePeriods(query: LocationScopedQueryDto) {
    const location = await this.resolveLocation(query.locationId);
    const where: Prisma.ServicePeriodWhereInput = {
      locationId: location.id,
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.servicePeriod.findMany({
        where,
        orderBy: parseSort(query.sort, ['dayOfWeek', 'name', 'sortOrder', 'createdAt'], { dayOfWeek: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.servicePeriod.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createServicePeriod(dto: CreateServicePeriodDto, actorId: string) {
    const location = await this.resolveLocation(dto.locationId);
    this.validateServicePeriod(dto.startTime, dto.endTime, dto.lastSeatingTime);
    const { locationId: _ignored, ...rest } = dto;
    const item = await this.prisma.servicePeriod.create({
      data: { locationId: location.id, ...definedOnly(rest) },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'service_period.create', entityType: 'ServicePeriod',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateServicePeriod(id: string, dto: UpdateServicePeriodDto, actorId: string) {
    const { before, item } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ServicePeriod" WHERE id = ${id} FOR UPDATE`;
      const beforeRow = await tx.servicePeriod.findUnique({ where: { id } });
      if (!beforeRow) throw AppError.notFound('Service period');
      const merged = { ...beforeRow, ...definedOnly(dto) };
      this.validateServicePeriod(merged.startTime, merged.endTime, merged.lastSeatingTime);
      const updated = await tx.servicePeriod.update({
        where: { id },
        data: definedOnly(dto),
      });
      return { before: beforeRow, item: updated };
    });
    await writeAudit(this.prisma, {
      actorId, action: 'service_period.update', entityType: 'ServicePeriod',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteServicePeriod(id: string, actorId: string) {
    const before = await this.prisma.servicePeriod.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Service period');
    await this.prisma.servicePeriod.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'service_period.delete', entityType: 'ServicePeriod',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

}
