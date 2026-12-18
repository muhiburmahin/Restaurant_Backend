import type { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort, type ListQueryDto } from '../../common/dto/list-query.dto';
import { pickLocationPolicy } from '../reservations/reservation-engine';
import { definedOnly, slugFromName, writeAudit } from './shared';
import type {
  AvailabilityDataQueryDto,
  CreateDiningAreaDto,
  CreateTableCombinationDto,
  CreateTableDto,
  LocationScopedQueryDto,
  UpdateDiningAreaDto,
  UpdateTableCombinationDto,
  UpdateTableDto,
} from './dto';
import { RestaurantConfigCollaborator, bad } from './restaurant-config-shared';

/**
 * Dining areas, tables, table combinations and the availability data
 * payload. Moved verbatim from RestaurantConfigService (round-10 split).
 */
export class RestaurantConfigTables extends RestaurantConfigCollaborator {
  // ------------------------------------------------------------- areas/tables
  async listDiningAreas(query: LocationScopedQueryDto) {
    const location = await this.resolveLocation(query.locationId);
    const where: Prisma.DiningAreaWhereInput = {
      locationId: location.id,
      deletedAt: null,
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.diningArea.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'capacity', 'sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
        include: { _count: { select: { tables: true } } },
      }),
      this.prisma.diningArea.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createDiningArea(dto: CreateDiningAreaDto, actorId: string) {
    const location = await this.resolveLocation(dto.locationId);
    const { locationId: _ignored, ...rest } = dto;
    const item = await this.prisma.diningArea.create({
      data: { locationId: location.id, ...definedOnly(rest), slug: dto.slug ?? slugFromName(dto.name) },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'dining_area.create', entityType: 'DiningArea',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateDiningArea(id: string, dto: UpdateDiningAreaDto, actorId: string) {
    const before = await this.prisma.diningArea.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Dining area');
    const item = await this.prisma.diningArea.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'dining_area.update', entityType: 'DiningArea',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteDiningArea(id: string, actorId: string) {
    const before = await this.prisma.diningArea.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Dining area');
    const item = await this.prisma.diningArea.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'dining_area.delete', entityType: 'DiningArea',
      entityId: id, before, after: item,
    });
    return { deleted: true, id };
  }

  private validateTableSeats(seats: number, minSeats?: number | null, maxSeats?: number | null) {
    if (minSeats != null && maxSeats != null && minSeats > maxSeats) {
      throw bad('minSeats must not be greater than maxSeats.');
    }
    if (minSeats != null && seats < minSeats) {
      throw bad('seats must be at least minSeats.');
    }
    if (maxSeats != null && seats > maxSeats) {
      throw bad('seats must not be greater than maxSeats.');
    }
  }

  async listTables(query: ListQueryDto & { areaId?: string }) {
    const where: Prisma.RestaurantTableWhereInput = {
      ...(query.areaId ? { areaId: query.areaId } : {}),
      ...(query.search ? { label: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.restaurantTable.findMany({
        where,
        orderBy: parseSort(query.sort, ['label', 'seats', 'createdAt'], { label: 'asc' }),
        skip: query.skip,
        take: query.take,
        include: { area: { select: { id: true, name: true, slug: true, locationId: true } } },
      }),
      this.prisma.restaurantTable.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createTable(dto: CreateTableDto, actorId: string) {
    const area = await this.prisma.diningArea.findFirst({
      where: { id: dto.areaId, deletedAt: null },
    });
    if (!area) throw AppError.notFound('Dining area');
    this.validateTableSeats(dto.seats, dto.minSeats, dto.maxSeats);
    const item = await this.prisma.restaurantTable.create({ data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'table.create', entityType: 'RestaurantTable',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateTable(id: string, dto: UpdateTableDto, actorId: string) {
    const before = await this.prisma.restaurantTable.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Table');
    if (dto.areaId) {
      const area = await this.prisma.diningArea.findFirst({
        where: { id: dto.areaId, deletedAt: null },
      });
      if (!area) throw AppError.notFound('Dining area');
    }
    const merged = { ...before, ...definedOnly(dto) };
    this.validateTableSeats(merged.seats, merged.minSeats, merged.maxSeats);
    const item = await this.prisma.restaurantTable.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'table.update', entityType: 'RestaurantTable',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteTable(id: string, actorId: string) {
    const before = await this.prisma.restaurantTable.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Table');
    // Hard delete; FK conflict (past reservations) surfaces as 409 via
    // the global filter — deactivate (isActive=false) instead then.
    await this.prisma.restaurantTable.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'table.delete', entityType: 'RestaurantTable',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  // ---------------------------------------------------------- table combinations
  private async validateCombinationTables(locationId: string, tableIds: string[], maxParty: number) {
    const unique = [...new Set(tableIds)];
    if (unique.length !== tableIds.length) {
      throw bad('tableIds must not contain duplicates.');
    }
    if (unique.length < 2) {
      throw bad('tableIds must contain at least two tables to combine.');
    }
    const tables = await this.prisma.restaurantTable.findMany({
      where: { id: { in: unique } },
      include: { area: { select: { locationId: true } } },
    });
    if (tables.length !== unique.length) {
      const found = new Set(tables.map((t) => t.id));
      const missing = unique.filter((id) => !found.has(id));
      throw bad(`tableIds contains unknown table id(s): ${missing.join(', ')}.`);
    }
    for (const table of tables) {
      if (table.area.locationId !== locationId) {
        throw bad(`Table "${table.label}" belongs to a different location.`);
      }
      if (!table.isCombinable) {
        throw bad(`Table "${table.label}" is marked as not combinable.`);
      }
      if (!table.isActive) {
        throw bad(`Table "${table.label}" is inactive.`);
      }
    }
    const totalSeats = tables.reduce((sum, t) => sum + t.seats, 0);
    if (maxParty > totalSeats) {
      throw bad(`maxParty (${maxParty}) exceeds the combined seats of these tables (${totalSeats}).`);
    }
    return tables;
  }

  async listTableCombinations(query: LocationScopedQueryDto) {
    const location = await this.resolveLocation(query.locationId);
    const where: Prisma.TableCombinationWhereInput = {
      locationId: location.id,
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.tableCombination.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'maxParty', 'sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
        include: {
          members: {
            orderBy: { sortOrder: 'asc' },
            include: { table: { select: { id: true, label: true, seats: true, areaId: true } } },
          },
        },
      }),
      this.prisma.tableCombination.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  private async validateCombinationArea(
    locationId: string,
    areaId: string | null | undefined,
  ): Promise<void> {
    if (!areaId) return;
    const area = await this.prisma.diningArea.findFirst({
      where: { id: areaId, deletedAt: null },
      select: { id: true, locationId: true, name: true },
    });
    if (!area) throw bad(`areaId "${areaId}" is not a dining area.`);
    if (area.locationId !== locationId) {
      throw bad(`Dining area "${area.name}" belongs to a different location than this table combination.`);
    }
  }

  async createTableCombination(dto: CreateTableCombinationDto, actorId: string) {
    const location = await this.resolveLocation(dto.locationId);
    const minParty = dto.minParty ?? 2;
    if (minParty > dto.maxParty) throw bad('minParty must not be greater than maxParty.');
    await this.validateCombinationArea(location.id, dto.areaId);
    await this.validateCombinationTables(location.id, dto.tableIds, dto.maxParty);
    const item = await this.prisma.tableCombination.create({
      data: {
        locationId: location.id,
        areaId: dto.areaId ?? null,
        name: dto.name,
        minParty,
        maxParty: dto.maxParty,
        isActive: dto.isActive ?? true,
        sortOrder: dto.sortOrder ?? 0,
        members: {
          create: dto.tableIds.map((tableId, index) => ({ tableId, sortOrder: index })),
        },
      },
      include: { members: { include: { table: true }, orderBy: { sortOrder: 'asc' } } },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'table_combination.create', entityType: 'TableCombination',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateTableCombination(id: string, dto: UpdateTableCombinationDto, actorId: string) {
    const { before, item } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "TableCombination" WHERE id = ${id} FOR UPDATE`;
      const beforeRow = await tx.tableCombination.findUnique({
        where: { id },
        include: { members: true },
      });
      if (!beforeRow) throw AppError.notFound('Table combination');
      const minParty = dto.minParty ?? beforeRow.minParty;
      const maxParty = dto.maxParty ?? beforeRow.maxParty;
      if (minParty > maxParty) throw bad('minParty must not be greater than maxParty.');
      const areaId = dto.areaId === undefined ? beforeRow.areaId : dto.areaId;
      await this.validateCombinationArea(beforeRow.locationId, areaId);
      const tableIds = dto.tableIds ?? beforeRow.members.map((m) => m.tableId);
      await this.validateCombinationTables(beforeRow.locationId, tableIds, maxParty);
      const { tableIds: _ignored, ...rest } = dto;
      await tx.tableCombination.update({ where: { id }, data: definedOnly(rest) });
      if (dto.tableIds) {
        await tx.tableCombinationMember.deleteMany({ where: { combinationId: id } });
        await tx.tableCombinationMember.createMany({
          data: dto.tableIds.map((tableId, index) => ({
            combinationId: id,
            tableId,
            sortOrder: index,
          })),
        });
      }
      const updated = await tx.tableCombination.findUniqueOrThrow({
        where: { id },
        include: { members: { include: { table: true }, orderBy: { sortOrder: 'asc' } } },
      });
      return { before: beforeRow, item: updated };
    });
    await writeAudit(this.prisma, {
      actorId, action: 'table_combination.update', entityType: 'TableCombination',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteTableCombination(id: string, actorId: string) {
    const before = await this.prisma.tableCombination.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Table combination');
    await this.prisma.tableCombination.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'table_combination.delete', entityType: 'TableCombination',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  /**
   * Availability helper data for the reservation engine / host stand:
   * active areas with capacity, tables that fit the party, and table
   * combinations whose party range covers it. Slot-level occupancy is
   * the reservations module's job; this is the static fit data.
   */
  async availabilityData(query: AvailabilityDataQueryDto) {
    const location = await this.resolveLocation(query.locationId);
    const partySize = query.partySize;
    const [areas, combinations, servicePeriods, policy] = await Promise.all([
      this.prisma.diningArea.findMany({
        where: { locationId: location.id, isActive: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        include: {
          tables: { where: { isActive: true }, orderBy: { label: 'asc' } },
        },
      }),
      this.prisma.tableCombination.findMany({
        where: {
          locationId: location.id,
          isActive: true,
          ...(partySize
            ? { minParty: { lte: partySize }, maxParty: { gte: partySize } }
            : {}),
        },
        orderBy: [{ maxParty: 'asc' }, { sortOrder: 'asc' }],
        include: {
          members: {
            orderBy: { sortOrder: 'asc' },
            include: { table: { select: { id: true, label: true, seats: true, areaId: true } } },
          },
        },
      }),
      this.prisma.servicePeriod.findMany({
        where: { locationId: location.id, isActive: true },
        orderBy: [{ dayOfWeek: 'asc' }, { sortOrder: 'asc' }],
      }),
      this.prisma.reservationPolicy.findMany({
        where: { isActive: true, OR: [{ locationId: location.id }, { locationId: null }] },
        orderBy: { updatedAt: 'desc' },
      }),
    ]);
    return {
      locationId: location.id,
      timezone: location.timezone,
      partySize: partySize ?? null,
      areas: areas.map((area) => ({
        ...area,
        totalTableSeats: area.tables.reduce((sum, t) => sum + t.seats, 0),
        fittingTables: partySize
          ? area.tables.filter(
              (t) =>
                (t.minSeats ?? 1) <= partySize &&
                partySize <= (t.maxSeats ?? t.seats),
            )
          : area.tables,
      })),
      combinations,
      servicePeriods,
      reservationPolicy: pickLocationPolicy(policy, location.id),
    };
  }
}
