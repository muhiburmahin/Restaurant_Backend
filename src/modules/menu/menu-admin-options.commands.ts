import type { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { formatBoundValue } from '../../common/validation/zod-helpers';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import type { ListQueryDto } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import { definedOnly, writeAudit } from '../restaurant-config/shared';
import { bad, MenuAdminCatalogueCommands } from './menu-admin-catalogue.commands';
import type {
  CreateAllergenDto,
  CreateDietaryTagDto,
  CreateModifierGroupDto,
  CreateModifierOptionDto,
  CreateScheduleDto,
  CreateVariantDto,
  ModifierGroupsListQueryDto,
  ModifierOptionsListQueryDto,
  ReorderDto,
  SchedulesListQueryDto,
  SetItemAllergensDto,
  SetItemDietaryTagsDto,
  SetItemModifierGroupsDto,
  UpdateAllergenDto,
  UpdateDietaryTagDto,
  UpdateModifierGroupDto,
  UpdateModifierOptionDto,
  UpdateScheduleDto,
  UpdateVariantDto,
  VariantsListQueryDto,
} from './dto';

/** Admin variant/modifier/allergen/dietary/schedule/reorder commands (see MenuService facade). */
export class MenuAdminOptionsCommands {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogue: MenuAdminCatalogueCommands,
  ) {}

  // --------------------------------------------------------------- variants
  /**
   * Round-18C: a variant priced by delta (priceCents null) could take
   * the effective unit price below zero or past the 1,000,000-cent cap
   * the order pricer enforces — the dish then showed on the public
   * menu but every order attempt 400'd. Validate the effective price
   * at write time, where the admin can fix it.
   */
  private validateVariantPrice(
    itemPriceCents: number,
    priceCents: number | null | undefined,
    priceDeltaCents: number | undefined,
  ) {
    const effective = priceCents ?? itemPriceCents + (priceDeltaCents ?? 0);
    if (effective < 0 || effective > 1_000_000) {
      throw bad(
        `Variant price would be ${formatBoundValue('priceCents', effective)}; the effective price (item price + priceDeltaCents, or priceCents) must be between $0.00 and $10,000.00.`,
      );
    }
  }

  async listVariants(query: VariantsListQueryDto) {
    const where: Prisma.MenuItemVariantWhereInput = {
      ...(query.menuItemId ? { menuItemId: query.menuItemId } : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.menuItemVariant.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.menuItemVariant.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createVariant(dto: CreateVariantDto, actorId: string) {
    const itemRow = await this.catalogue.assertItem(dto.menuItemId);
    this.validateVariantPrice(itemRow.priceCents, dto.priceCents, dto.priceDeltaCents);
    const item = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.menuItemVariant.updateMany({
          where: { menuItemId: dto.menuItemId },
          data: { isDefault: false },
        });
      }
      return tx.menuItemVariant.create({ data: definedOnly(dto) });
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item_variant.create', entityType: 'MenuItemVariant',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateVariant(id: string, dto: UpdateVariantDto, actorId: string) {
    const before = await this.prisma.menuItemVariant.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Menu item variant');
    const itemRow = await this.catalogue.assertItem(before.menuItemId);
    this.validateVariantPrice(
      itemRow.priceCents,
      dto.priceCents === undefined ? before.priceCents : dto.priceCents,
      dto.priceDeltaCents === undefined ? before.priceDeltaCents : dto.priceDeltaCents,
    );
    const item = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.menuItemVariant.updateMany({
          where: { menuItemId: before.menuItemId, id: { not: id } },
          data: { isDefault: false },
        });
      }
      return tx.menuItemVariant.update({ where: { id }, data: definedOnly(dto) });
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item_variant.update', entityType: 'MenuItemVariant',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteVariant(id: string, actorId: string) {
    const before = await this.prisma.menuItemVariant.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Menu item variant');
    await this.prisma.menuItemVariant.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item_variant.delete', entityType: 'MenuItemVariant',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  // -------------------------------------------------------------- modifiers
  private validateModifierGroup(minSelect: number, maxSelect: number, isRequired: boolean) {
    if (minSelect > maxSelect) {
      throw bad('minSelect must not be greater than maxSelect.');
    }
    if (isRequired && minSelect < 1) {
      throw bad('minSelect must be at least 1 when the modifier group is required.');
    }
  }

  async listModifierGroups(query: ModifierGroupsListQueryDto) {
    const where: Prisma.ModifierGroupWhereInput = {
      ...(query.menuItemId
        ? {
            OR: [
              { menuItemId: query.menuItemId },
              { itemLinks: { some: { menuItemId: query.menuItemId } } },
            ],
          }
        : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.modifierGroup.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'sortOrder'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
        include: { options: { orderBy: { sortOrder: 'asc' } } },
      }),
      this.prisma.modifierGroup.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createModifierGroup(dto: CreateModifierGroupDto, actorId: string) {
    if (dto.menuItemId) await this.catalogue.assertItem(dto.menuItemId);
    this.validateModifierGroup(dto.minSelect ?? 0, dto.maxSelect ?? 1, dto.isRequired ?? false);
    const item = await this.prisma.modifierGroup.create({
      data: definedOnly(dto),
      include: { options: true },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'modifier_group.create', entityType: 'ModifierGroup',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateModifierGroup(id: string, dto: UpdateModifierGroupDto, actorId: string) {
    const before = await this.prisma.modifierGroup.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Modifier group');
    if (dto.menuItemId) await this.catalogue.assertItem(dto.menuItemId);
    const merged = { ...before, ...definedOnly(dto) };
    this.validateModifierGroup(merged.minSelect, merged.maxSelect, merged.isRequired);
    const item = await this.prisma.modifierGroup.update({
      where: { id },
      data: definedOnly(dto),
      include: { options: { orderBy: { sortOrder: 'asc' } } },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'modifier_group.update', entityType: 'ModifierGroup',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteModifierGroup(id: string, actorId: string) {
    const before = await this.prisma.modifierGroup.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Modifier group');
    await this.prisma.modifierGroup.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'modifier_group.delete', entityType: 'ModifierGroup',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  async listModifierOptions(query: ModifierOptionsListQueryDto) {
    const where: Prisma.ModifierOptionWhereInput = {
      ...(query.groupId ? { groupId: query.groupId } : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.modifierOption.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'sortOrder'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.modifierOption.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createModifierOption(dto: CreateModifierOptionDto, actorId: string) {
    const group = await this.prisma.modifierGroup.findUnique({ where: { id: dto.groupId } });
    if (!group) throw AppError.notFound('Modifier group');
    const item = await this.prisma.modifierOption.create({ data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'modifier_option.create', entityType: 'ModifierOption',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateModifierOption(id: string, dto: UpdateModifierOptionDto, actorId: string) {
    const before = await this.prisma.modifierOption.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Modifier option');
    const item = await this.prisma.modifierOption.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'modifier_option.update', entityType: 'ModifierOption',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteModifierOption(id: string, actorId: string) {
    const before = await this.prisma.modifierOption.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Modifier option');
    await this.prisma.modifierOption.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'modifier_option.delete', entityType: 'ModifierOption',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  async setItemModifierGroups(itemId: string, dto: SetItemModifierGroupsDto, actorId: string) {
    await this.catalogue.assertItem(itemId);
    const unique = [...new Set(dto.modifierGroupIds)];
    if (unique.length !== dto.modifierGroupIds.length) {
      throw bad('modifierGroupIds must not contain duplicates.');
    }
    const groups = await this.prisma.modifierGroup.findMany({
      where: { id: { in: unique } },
      select: { id: true },
    });
    if (groups.length !== unique.length) {
      const found = new Set(groups.map((g) => g.id));
      throw bad(
        `modifierGroupIds contains unknown group id(s): ${unique.filter((id) => !found.has(id)).join(', ')}.`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.menuItemModifierGroup.deleteMany({ where: { menuItemId: itemId } });
      if (unique.length > 0) {
        await tx.menuItemModifierGroup.createMany({
          data: unique.map((modifierGroupId, index) => ({
            menuItemId: itemId,
            modifierGroupId,
            sortOrder: index,
          })),
        });
      }
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item.modifier_groups.update', entityType: 'MenuItem',
      entityId: itemId, after: { modifierGroupIds: unique },
    });
    return this.catalogue.getItem(itemId);
  }

  // ------------------------------------------------------- allergen / dietary
  async listAllergens(query: ListQueryDto) {
    const where: Prisma.AllergenWhereInput = query.search
      ? { name: { contains: query.search, mode: 'insensitive' as const } }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.allergen.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'code', 'sortOrder'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.allergen.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createAllergen(dto: CreateAllergenDto, actorId: string) {
    const item = await this.prisma.allergen.create({ data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'allergen.create', entityType: 'Allergen',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateAllergen(id: string, dto: UpdateAllergenDto, actorId: string) {
    const before = await this.prisma.allergen.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Allergen');
    const item = await this.prisma.allergen.update({ where: { id }, data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'allergen.update', entityType: 'Allergen',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteAllergen(id: string, actorId: string) {
    const before = await this.prisma.allergen.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Allergen');
    await this.prisma.allergen.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'allergen.delete', entityType: 'Allergen',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  async listDietaryTags(query: ListQueryDto) {
    const where: Prisma.DietaryTagWhereInput = query.search
      ? { name: { contains: query.search, mode: 'insensitive' as const } }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.dietaryTag.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'code', 'sortOrder'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.dietaryTag.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createDietaryTag(dto: CreateDietaryTagDto, actorId: string) {
    const item = await this.prisma.dietaryTag.create({ data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'dietary_tag.create', entityType: 'DietaryTag',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateDietaryTag(id: string, dto: UpdateDietaryTagDto, actorId: string) {
    const before = await this.prisma.dietaryTag.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Dietary tag');
    const item = await this.prisma.dietaryTag.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'dietary_tag.update', entityType: 'DietaryTag',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteDietaryTag(id: string, actorId: string) {
    const before = await this.prisma.dietaryTag.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Dietary tag');
    await this.prisma.dietaryTag.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'dietary_tag.delete', entityType: 'DietaryTag',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  /** Replace item allergen links and keep the denormalised enum array in sync. */
  async setItemAllergens(itemId: string, dto: SetItemAllergensDto, actorId: string) {
    await this.catalogue.assertItem(itemId);
    const ids = dto.allergens.map((a) => a.allergenId);
    if (new Set(ids).size !== ids.length) {
      throw bad('allergens must not contain the same allergenId twice.');
    }
    const allergens = await this.prisma.allergen.findMany({ where: { id: { in: ids } } });
    if (allergens.length !== ids.length) {
      const found = new Set(allergens.map((a) => a.id));
      throw bad(
        `allergens contains unknown allergen id(s): ${ids.filter((id) => !found.has(id)).join(', ')}.`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.menuItemAllergen.deleteMany({ where: { menuItemId: itemId } });
      if (dto.allergens.length > 0) {
        await tx.menuItemAllergen.createMany({
          data: dto.allergens.map((link) => ({
            menuItemId: itemId,
            allergenId: link.allergenId,
            severity: link.severity ?? null,
            notes: link.notes ?? null,
          })),
        });
      }
      await tx.menuItem.update({
        where: { id: itemId },
        data: { allergens: allergens.map((a) => a.code), version: { increment: 1 } },
      });
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item.allergens.update', entityType: 'MenuItem',
      entityId: itemId, after: { allergenCodes: allergens.map((a) => a.code) },
    });
    return this.catalogue.getItem(itemId);
  }

  /** Replace item dietary links and keep the denormalised enum array in sync. */
  async setItemDietaryTags(itemId: string, dto: SetItemDietaryTagsDto, actorId: string) {
    await this.catalogue.assertItem(itemId);
    const unique = [...new Set(dto.dietaryTagIds)];
    if (unique.length !== dto.dietaryTagIds.length) {
      throw bad('dietaryTagIds must not contain duplicates.');
    }
    const tags = await this.prisma.dietaryTag.findMany({ where: { id: { in: unique } } });
    if (tags.length !== unique.length) {
      const found = new Set(tags.map((t) => t.id));
      throw bad(
        `dietaryTagIds contains unknown tag id(s): ${unique.filter((id) => !found.has(id)).join(', ')}.`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.menuItemDietaryTag.deleteMany({ where: { menuItemId: itemId } });
      if (unique.length > 0) {
        await tx.menuItemDietaryTag.createMany({
          data: unique.map((dietaryTagId) => ({ menuItemId: itemId, dietaryTagId })),
        });
      }
      await tx.menuItem.update({
        where: { id: itemId },
        data: { dietaryTags: tags.map((t) => t.code), version: { increment: 1 } },
      });
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item.dietary_tags.update', entityType: 'MenuItem',
      entityId: itemId, after: { dietaryTagCodes: tags.map((t) => t.code) },
    });
    return this.catalogue.getItem(itemId);
  }

  // --------------------------------------------------------------- schedules
  async listSchedules(query: SchedulesListQueryDto) {
    const where: Prisma.MenuAvailabilityScheduleWhereInput = {
      ...(query.menuItemId ? { menuItemId: query.menuItemId } : {}),
      ...(query.menuSectionId ? { menuSectionId: query.menuSectionId } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.menuAvailabilitySchedule.findMany({
        where,
        orderBy: parseSort(query.sort, ['dayOfWeek', 'startTime', 'createdAt'], { dayOfWeek: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.menuAvailabilitySchedule.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createSchedule(dto: CreateScheduleDto, actorId: string) {
    const hasSection = Boolean(dto.menuSectionId);
    const hasItem = Boolean(dto.menuItemId);
    if (hasSection === hasItem) {
      throw bad('Exactly one of menuSectionId or menuItemId must be set for an availability schedule.');
    }
    if (dto.startTime === dto.endTime) {
      throw bad('startTime and endTime must be different times.');
    }
    if (dto.menuSectionId) await this.catalogue.assertSection(dto.menuSectionId);
    if (dto.menuItemId) await this.catalogue.assertItem(dto.menuItemId);
    const item = await this.prisma.menuAvailabilitySchedule.create({
      data: {
        menuSectionId: dto.menuSectionId ?? null,
        menuItemId: dto.menuItemId ?? null,
        dayOfWeek: dto.dayOfWeek,
        startTime: dto.startTime,
        endTime: dto.endTime,
        isActive: dto.isActive ?? true,
      },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_schedule.create', entityType: 'MenuAvailabilitySchedule',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateSchedule(id: string, dto: UpdateScheduleDto, actorId: string) {
    const before = await this.prisma.menuAvailabilitySchedule.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Availability schedule');
    const merged = { ...before, ...definedOnly(dto) };
    if (merged.startTime === merged.endTime) {
      throw bad('startTime and endTime must be different times.');
    }
    const item = await this.prisma.menuAvailabilitySchedule.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_schedule.update', entityType: 'MenuAvailabilitySchedule',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteSchedule(id: string, actorId: string) {
    const before = await this.prisma.menuAvailabilitySchedule.findUnique({ where: { id } });
    if (!before) throw AppError.notFound('Availability schedule');
    await this.prisma.menuAvailabilitySchedule.delete({ where: { id } });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_schedule.delete', entityType: 'MenuAvailabilitySchedule',
      entityId: id, before,
    });
    return { deleted: true, id };
  }

  // ----------------------------------------------------------------- reorder

  private async findReorderIds(
    resource: 'menus' | 'sections' | 'categories' | 'items' | 'variants' | 'modifier-groups' | 'modifier-options',
    ids: string[],
  ): Promise<string[]> {
    const where = { id: { in: ids } };
    const select = { id: true } as const;
    const rows =
      resource === 'menus' ? await this.prisma.menu.findMany({ where, select })
      : resource === 'sections' ? await this.prisma.menuSection.findMany({ where, select })
      : resource === 'categories' ? await this.prisma.menuCategory.findMany({ where, select })
      : resource === 'items' ? await this.prisma.menuItem.findMany({ where, select })
      : resource === 'variants' ? await this.prisma.menuItemVariant.findMany({ where, select })
      : resource === 'modifier-groups' ? await this.prisma.modifierGroup.findMany({ where, select })
      : await this.prisma.modifierOption.findMany({ where, select });
    return rows.map((r) => r.id);
  }

  async reorder(
    resource: 'menus' | 'sections' | 'categories' | 'items' | 'variants' | 'modifier-groups' | 'modifier-options',
    dto: ReorderDto,
    actorId: string,
  ) {
    if (dto.items.length === 0) throw bad('items must contain at least one entry.');
    const ids = dto.items.map((i) => i.id);
    if (new Set(ids).size !== ids.length) {
      throw bad('items must not contain the same id twice.');
    }
    const found = await this.findReorderIds(resource, ids);
    if (found.length !== ids.length) {
      const foundSet = new Set(found);
      throw bad(
        `items contains unknown id(s) for ${resource}: ${ids.filter((id) => !foundSet.has(id)).join(', ')}.`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      for (const entry of dto.items) {
        const data = { sortOrder: entry.sortOrder };
        const where = { id: entry.id };
        switch (resource) {
          case 'menus': await tx.menu.update({ where, data }); break;
          case 'sections': await tx.menuSection.update({ where, data }); break;
          case 'categories': await tx.menuCategory.update({ where, data }); break;
          case 'items': await tx.menuItem.update({ where, data }); break;
          case 'variants': await tx.menuItemVariant.update({ where, data }); break;
          case 'modifier-groups': await tx.modifierGroup.update({ where, data }); break;
          case 'modifier-options': await tx.modifierOption.update({ where, data }); break;
        }
      }
    });
    await writeAudit(this.prisma, {
      actorId, action: `${resource}.reorder`, entityType: resource,
      after: dto.items,
    });
    return { reordered: dto.items.length, items: dto.items };
  }
}
