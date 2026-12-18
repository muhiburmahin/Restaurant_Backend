import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { paginate, statusCountFacet } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import type { ListQueryDto } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import { formatCents } from '../../common/utils/money.util';
import { definedOnly, slugFromName, versionConflict, writeAudit } from '../restaurant-config/shared';
import { isSafeImageUrl } from './dto';
import { MENU_ITEM_STATUSES } from './menu-public.queries';
import type {
  CategoriesListQueryDto,
  CreateMenuCategoryDto,
  CreateMenuDto,
  CreateMenuItemDto,
  CreateMenuSectionDto,
  ItemsListQueryDto,
  SectionsListQueryDto,
  Toggle86Dto,
  UpdateMenuCategoryDto,
  UpdateMenuDto,
  UpdateMenuItemDto,
  UpdateMenuSectionDto,
} from './dto';

export function bad(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST);
}

export const itemInclude = {
  variants: { where: { isActive: true }, orderBy: { sortOrder: 'asc' as const } },
  modifierGroups: {
    orderBy: { sortOrder: 'asc' as const },
    include: { options: { orderBy: { sortOrder: 'asc' as const } } },
  },
  itemModifierGroups: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      modifierGroup: {
        include: { options: { orderBy: { sortOrder: 'asc' as const } } },
      },
    },
  },
  itemAllergens: { include: { allergen: true } },
  itemDietaryTags: { include: { dietaryTag: true } },
  availabilitySchedules: { orderBy: [{ dayOfWeek: 'asc' as const }, { startTime: 'asc' as const }] },
} satisfies Prisma.MenuItemInclude;

/** Admin menu/section/category/item commands (see MenuService facade). */
export class MenuAdminCatalogueCommands {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  // ------------------------------------------------------------ validation
  validateItemWindow(
    availableFrom?: string | null,
    availableTo?: string | null,
    availableDays?: number[],
  ) {
    if ((availableFrom && !availableTo) || (!availableFrom && availableTo)) {
      throw bad('availableFrom and availableTo must be set together, or both left empty.');
    }
    if (availableFrom && availableTo && availableFrom === availableTo) {
      throw bad('availableFrom and availableTo must be different times.');
    }
    if (availableDays && new Set(availableDays).size !== availableDays.length) {
      throw bad('availableDays must not contain duplicates.');
    }
  }

  async assertCategory(id: string) {
    const category = await this.prisma.menuCategory.findFirst({
      where: { id, deletedAt: null },
    });
    if (!category) throw AppError.notFound('Menu category');
    return category;
  }

  async assertSection(id: string) {
    const section = await this.prisma.menuSection.findFirst({
      where: { id, deletedAt: null },
    });
    if (!section) throw AppError.notFound('Menu section');
    return section;
  }

  async assertItem(id: string) {
    const item = await this.prisma.menuItem.findFirst({
      where: { id, deletedAt: null },
    });
    if (!item) throw AppError.notFound('Menu item');
    return item;
  }

  // ------------------------------------------------------------------ menus
  async listMenus(query: ListQueryDto) {
    const where: Prisma.MenuWhereInput = {
      deletedAt: null,
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.menu.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'kind', 'sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
        include: { _count: { select: { sections: true } } },
      }),
      this.prisma.menu.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createMenu(dto: CreateMenuDto, actorId: string) {
    const item = await this.prisma.menu.create({
      data: { ...definedOnly(dto), slug: dto.slug ?? slugFromName(dto.name) },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu.create', entityType: 'Menu', entityId: item.id, after: item,
    });
    return item;
  }

  async updateMenu(id: string, dto: UpdateMenuDto, actorId: string) {
    const before = await this.prisma.menu.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Menu');
    const item = await this.prisma.menu.update({ where: { id }, data: definedOnly(dto) });
    await writeAudit(this.prisma, {
      actorId, action: 'menu.update', entityType: 'Menu', entityId: id, before, after: item,
    });
    return item;
  }

  async deleteMenu(id: string, actorId: string) {
    const before = await this.prisma.menu.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Menu');
    const item = await this.prisma.menu.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu.delete', entityType: 'Menu', entityId: id, before, after: item,
    });
    return { deleted: true, id };
  }

  // --------------------------------------------------------------- sections
  async listSections(query: SectionsListQueryDto) {
    const where: Prisma.MenuSectionWhereInput = {
      deletedAt: null,
      ...(query.menuId ? { menuId: query.menuId } : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.menuSection.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
        include: { schedules: true, _count: { select: { categories: true, items: true } } },
      }),
      this.prisma.menuSection.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createSection(dto: CreateMenuSectionDto, actorId: string) {
    const menu = await this.prisma.menu.findFirst({
      where: { id: dto.menuId, deletedAt: null },
    });
    if (!menu) throw AppError.notFound('Menu');
    const item = await this.prisma.menuSection.create({
      data: { ...definedOnly(dto), slug: dto.slug ?? slugFromName(dto.name) },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_section.create', entityType: 'MenuSection',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateSection(id: string, dto: UpdateMenuSectionDto, actorId: string) {
    const before = await this.assertSection(id);
    const item = await this.prisma.menuSection.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_section.update', entityType: 'MenuSection',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteSection(id: string, actorId: string) {
    const before = await this.assertSection(id);
    const item = await this.prisma.menuSection.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_section.delete', entityType: 'MenuSection',
      entityId: id, before, after: item,
    });
    return { deleted: true, id };
  }

  // ------------------------------------------------------------- categories
  async listCategories(query: CategoriesListQueryDto) {
    const where: Prisma.MenuCategoryWhereInput = {
      deletedAt: null,
      ...(query.menuSectionId ? { menuSectionId: query.menuSectionId } : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.menuCategory.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
        include: { _count: { select: { items: true } } },
      }),
      this.prisma.menuCategory.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createCategory(dto: CreateMenuCategoryDto, actorId: string) {
    if (dto.menuSectionId) await this.assertSection(dto.menuSectionId);
    const item = await this.prisma.menuCategory.create({
      data: { ...definedOnly(dto), slug: dto.slug ?? slugFromName(dto.name) },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_category.create', entityType: 'MenuCategory',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateCategory(id: string, dto: UpdateMenuCategoryDto, actorId: string) {
    const before = await this.assertCategory(id);
    if (dto.menuSectionId) await this.assertSection(dto.menuSectionId);
    const item = await this.prisma.menuCategory.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_category.update', entityType: 'MenuCategory',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteCategory(id: string, actorId: string) {
    const before = await this.assertCategory(id);
    const item = await this.prisma.menuCategory.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_category.delete', entityType: 'MenuCategory',
      entityId: id, before, after: item,
    });
    return { deleted: true, id };
  }

  // ------------------------------------------------------------------ items
  async listItems(query: ItemsListQueryDto) {
    // Facet scope: every filter EXCEPT status itself, so the filter
    // chips show what each status would yield under the current
    // category/section/search selection.
    const facetWhere: Prisma.MenuItemWhereInput = {
      deletedAt: null,
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.menuSectionId ? { menuSectionId: query.menuSectionId } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' as const } },
              { slug: { contains: query.search, mode: 'insensitive' as const } },
              { description: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const where: Prisma.MenuItemWhereInput = {
      ...facetWhere,
      ...(query.status ? { status: query.status } : {}),
    };
    const [items, total, grouped] = await Promise.all([
      this.prisma.menuItem.findMany({
        where,
        orderBy: parseSort(
          query.sort,
          ['name', 'priceCents', 'status', 'sortOrder', 'createdAt', 'updatedAt'],
          { sortOrder: 'asc' },
        ),
        skip: query.skip,
        take: query.take,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          _count: { select: { variants: true, modifierGroups: true } },
        },
      }),
      this.prisma.menuItem.count({ where }),
      this.prisma.menuItem.groupBy({
        by: ['status'], where: facetWhere, _count: { _all: true },
      }),
    ]);
    return {
      ...paginate(items, total, query.page, query.limit),
      statusCounts: statusCountFacet(MENU_ITEM_STATUSES, grouped),
    };
  }

  async getItem(id: string) {
    const item = await this.prisma.menuItem.findFirst({
      where: { id, deletedAt: null },
      include: {
        ...itemInclude,
        category: { select: { id: true, name: true, slug: true } },
        menuSection: { select: { id: true, name: true, slug: true, menuId: true } },
      },
    });
    if (!item) throw AppError.notFound('Menu item');
    return item;
  }

  async createItem(dto: CreateMenuItemDto, actorId: string) {
    // Defence in depth behind the DTO validator: never store an
    // unsafe-scheme image URL, however this is called.
    if (!isSafeImageUrl(dto.imageUrl)) {
      throw bad('imageUrl must be an https/http URL or a site-relative path.');
    }
    await this.assertCategory(dto.categoryId);
    if (dto.menuSectionId) await this.assertSection(dto.menuSectionId);
    this.validateItemWindow(dto.availableFrom, dto.availableTo, dto.availableDays);
    const item = await this.prisma.menuItem.create({
      data: { ...definedOnly(dto), slug: dto.slug ?? slugFromName(dto.name) },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item.create', entityType: 'MenuItem',
      entityId: item.id, after: item,
    });
    return item;
  }

  async updateItem(id: string, dto: UpdateMenuItemDto, actorId: string) {
    if (dto.imageUrl !== undefined && !isSafeImageUrl(dto.imageUrl)) {
      throw bad('imageUrl must be an https/http URL or a site-relative path.');
    }
    const before = await this.assertItem(id);
    if (dto.categoryId) await this.assertCategory(dto.categoryId);
    if (dto.menuSectionId) await this.assertSection(dto.menuSectionId);
    const merged = { ...before, ...definedOnly(dto) };
    this.validateItemWindow(merged.availableFrom, merged.availableTo, merged.availableDays);
    if (dto.priceCents !== undefined && dto.priceCents !== before.priceCents) {
      // Round-18C: lowering the base price must not push a delta-priced
      // variant's effective price out of the orderable 0..1,000,000 range.
      const variants = await this.prisma.menuItemVariant.findMany({
        where: { menuItemId: id, priceCents: null },
        select: { name: true, priceDeltaCents: true },
      });
      for (const variant of variants) {
        const effective = dto.priceCents + variant.priceDeltaCents;
        if (effective < 0 || effective > 1_000_000) {
          throw bad(
            `A base price of ${formatCents(dto.priceCents)} would make variant "${variant.name}" cost ${formatCents(effective)}; adjust that variant's price difference first.`,
          );
        }
      }
    }
    const { version, ...rest } = dto;
    const result = await this.prisma.menuItem.updateMany({
      where: { id, deletedAt: null, ...(version !== undefined ? { version } : {}) },
      data: { ...definedOnly(rest), version: { increment: 1 } },
    });
    if (result.count === 0) throw versionConflict('Menu item');
    const item = await this.assertItem(id);
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item.update', entityType: 'MenuItem',
      entityId: id, before, after: item,
    });
    return item;
  }

  async deleteItem(id: string, actorId: string) {
    const before = await this.assertItem(id);
    const item = await this.prisma.menuItem.update({
      where: { id },
      data: { deletedAt: new Date(), status: 'ARCHIVED', version: { increment: 1 } },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'menu_item.delete', entityType: 'MenuItem',
      entityId: id, before, after: item,
    });
    return { deleted: true, id };
  }

  /** 86 board toggle: LIVE <-> SOLD_OUT. Idempotent in both directions. */
  async toggle86(id: string, dto: Toggle86Dto, actorId: string) {
    const before = await this.assertItem(id);
    if (before.status === 'HIDDEN' || before.status === 'ARCHIVED') {
      throw bad(
        `Menu item "${before.name}" is ${before.status.toLowerCase()} and cannot be 86'd. Set it LIVE first.`,
      );
    }
    const target = dto.soldOut ? 'SOLD_OUT' : 'LIVE';
    if (before.status === target) {
      return { id, name: before.name, status: before.status, soldOut: dto.soldOut, changed: false };
    }
    const item = await this.prisma.menuItem.update({
      where: { id },
      data: { status: target, version: { increment: 1 } },
    });
    await writeAudit(this.prisma, {
      actorId,
      action: dto.soldOut ? 'menu_item.86' : 'menu_item.un86',
      entityType: 'MenuItem',
      entityId: id,
      before: { status: before.status },
      after: { status: item.status },
    });
    return { id, name: item.name, status: item.status, soldOut: dto.soldOut, changed: true };
  }
}
