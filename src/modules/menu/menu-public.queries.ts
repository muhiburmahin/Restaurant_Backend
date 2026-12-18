import { HttpStatus } from '@nestjs/common';
import type { AllergenCode, DietaryTagCode, Prisma } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { zonedParts } from '../restaurant-config/shared';
import { restaurantTimezone } from '../../config/brand';
import { publicItemSelect, MenuPresenter } from './menu-presenter';
import type { PublicItemRow } from './menu-presenter';
import type { PublicMenuQueryDto } from './dto';

export const DIETARY_FILTER_CODES = ['VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'SPICY'] as const;

export const ALLERGEN_FILTER_CODES = ['NUTS', 'DAIRY', 'GLUTEN', 'SHELLFISH', 'EGG', 'SOY'] as const;

export const MENU_ITEM_STATUSES = ['LIVE', 'SOLD_OUT', 'HIDDEN', 'ARCHIVED'] as const;

export interface PublicMenuFilters {
  search: string | null;
  dietary: DietaryTagCode[];
  excludeAllergens: AllergenCode[];
  signature: boolean | null;
}

function parseCodeList<T extends string>(
  raw: string | string[] | undefined,
  allowed: readonly T[],
  field: string,
): T[] {
  if (raw === undefined) return [];
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim().toUpperCase().replace(/[\s-]+/g, '_'))
    .filter(Boolean);
  const out: T[] = [];
  for (const part of parts) {
    if (!(allowed as readonly string[]).includes(part)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `${field} "${part}" is not valid. Use ${allowed.join(', ')} (comma-separated).`,
        HttpStatus.BAD_REQUEST,
        { field },
      );
    }
    if (!out.includes(part as T)) out.push(part as T);
  }
  return out;
}

/**
 * Parse + validate the public-menu server-side filters. Invalid codes
 * are exact-field 400s, never silently ignored (a guest filtering out
 * nuts must never be shown a nut dish because of a typo'd code).
 */
export function parsePublicMenuFilters(query: PublicMenuQueryDto): PublicMenuFilters {
  let signature: boolean | null = null;
  if (query.signature !== undefined && query.signature !== '') {
    const raw = String(query.signature).trim().toLowerCase();
    if (['true', '1'].includes(raw)) signature = true;
    else if (['false', '0'].includes(raw)) signature = false;
    else {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'signature must be true or false.',
        HttpStatus.BAD_REQUEST,
        { field: 'signature' },
      );
    }
  }
  const search = query.search?.trim() ? query.search.trim() : null;
  return {
    search,
    dietary: parseCodeList(query.dietary, DIETARY_FILTER_CODES, 'dietary'),
    excludeAllergens: parseCodeList(
      query.excludeAllergens, ALLERGEN_FILTER_CODES, 'excludeAllergens',
    ),
    signature,
  };
}

/**
 * Prisma where for the public menu item query. Dietary/allergen checks
 * consult BOTH the denormalised enum arrays and the normalised link
 * tables, so a dish is never hidden/shown by drift between the two:
 *  - dietary: item must carry EVERY requested tag (array OR link);
 *  - allergen-exclude: item must carry NONE of the allergens in
 *    either representation, at any severity (CONTAINS/MAY_CONTAIN/
 *    TRACES all exclude — the safe direction for an allergy filter);
 *  - signature: isSignature flag OR SIGNATURE badge (false = neither).
 */
export function buildPublicMenuItemWhere(
  filters: PublicMenuFilters,
): Prisma.MenuItemWhereInput {
  const and: Prisma.MenuItemWhereInput[] = [];
  for (const tag of filters.dietary) {
    and.push({
      OR: [
        { dietaryTags: { has: tag } },
        { itemDietaryTags: { some: { dietaryTag: { code: tag } } } },
      ],
    });
  }
  if (filters.excludeAllergens.length > 0) {
    and.push(
      { NOT: { allergens: { hasSome: filters.excludeAllergens } } },
      {
        itemAllergens: {
          none: { allergen: { code: { in: filters.excludeAllergens } } },
        },
      },
    );
  }
  if (filters.signature === true) {
    and.push({ OR: [{ isSignature: true }, { badges: { has: 'SIGNATURE' } }] });
  } else if (filters.signature === false) {
    and.push({ isSignature: false }, { NOT: { badges: { has: 'SIGNATURE' } } });
  }
  if (filters.search) {
    and.push({
      OR: [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { description: { contains: filters.search, mode: 'insensitive' } },
        { ingredients: { contains: filters.search, mode: 'insensitive' } },
        { slug: { contains: filters.search, mode: 'insensitive' } },
      ],
    });
  }
  return {
    deletedAt: null,
    status: { in: ['LIVE', 'SOLD_OUT'] },
    ...(and.length ? { AND: and } : {}),
  };
}

/** Public (guest) menu queries (see MenuService facade). */
export class MenuPublicQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly presenter: MenuPresenter,
  ) {}

  async getPublicMenu(query: PublicMenuQueryDto, now = new Date()) {
    // Validate filters before any query: a bad dietary/allergen code
    // is a 400, never a silently unfiltered menu.
    const filters = parsePublicMenuFilters(query);
    // Location (timezone) and menus are independent: fetch in parallel.
    // Categories/items wait for the menu-slug 404 check so a bad slug
    // does not pay for the heaviest query. No take() cap on items: the
    // endpoint contract is the whole live menu, and silently truncating
    // a menu would be worse than a large payload; cost is bounded by
    // the restaurant's own menu size and narrowed by publicItemSelect.
    const [location, menus] = await Promise.all([
      this.prisma.location.findFirst({
        where: { isActive: true, deletedAt: null },
        orderBy: [{ isFlagship: 'desc' }, { sortOrder: 'asc' }],
        select: { timezone: true },
      }),
      this.prisma.menu.findMany({
        where: {
          isActive: true,
          deletedAt: null,
          ...(query.menu ? { slug: query.menu } : {}),
          ...(query.kind ? { kind: query.kind } : {}),
        },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true, slug: true, name: true, kind: true,
          description: true, sortOrder: true,
          sections: {
            where: { isActive: true, deletedAt: null },
            orderBy: { sortOrder: 'asc' },
            select: {
              id: true, slug: true, name: true, description: true,
              sortOrder: true, schedules: true,
            },
          },
        },
      }),
    ]);
    const timezone = location?.timezone ?? restaurantTimezone();
    const local = zonedParts(now, timezone);
    if (query.menu && menus.length === 0) {
      throw AppError.notFound(`Menu "${query.menu}"`);
    }

    const [categories, items] = await Promise.all([
      this.prisma.menuCategory.findMany({
        where: { isActive: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true, slug: true, name: true, description: true,
          sortOrder: true, menuSectionId: true,
        },
      }),
      this.prisma.menuItem.findMany({
        where: buildPublicMenuItemWhere(filters),
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: publicItemSelect,
      }),
    ]);

    const sectionSchedules = new Map(
      menus.flatMap((m) => m.sections.map((s) => [s.id, s.schedules] as const)),
    );
    const shapePublicItem = (item: PublicItemRow) =>
      this.presenter.shapePublicItem(
        item, local,
        item.menuSectionId ? (sectionSchedules.get(item.menuSectionId) ?? []) : [],
      );

    // An item can surface twice (via its category and as a section's
    // direct item); shape + availability-evaluate it only once.
    const shapedById = new Map<string, ReturnType<typeof shapePublicItem>>();
    const publicItem = (item: PublicItemRow) => {
      let shaped = shapedById.get(item.id);
      if (!shaped) {
        shaped = shapePublicItem(item);
        shapedById.set(item.id, shaped);
      }
      return shaped;
    };
    const itemsByCategory = new Map<string, ReturnType<typeof publicItem>[]>();
    const itemsBySection = new Map<string, PublicItemRow[]>();
    for (const item of items) {
      const list = itemsByCategory.get(item.categoryId) ?? [];
      list.push(publicItem(item));
      itemsByCategory.set(item.categoryId, list);
      if (item.menuSectionId) {
        const sectionList = itemsBySection.get(item.menuSectionId) ?? [];
        sectionList.push(item);
        itemsBySection.set(item.menuSectionId, sectionList);
      }
    }
    const categoriesBySection = new Map<string, typeof categories>();
    for (const category of categories) {
      if (!category.menuSectionId) continue;
      const list = categoriesBySection.get(category.menuSectionId) ?? [];
      list.push(category);
      categoriesBySection.set(category.menuSectionId, list);
    }
    const publicCategory = (category: (typeof categories)[number]) => ({
      id: category.id,
      slug: category.slug,
      name: category.name,
      description: category.description,
      sortOrder: category.sortOrder,
      menuSectionId: category.menuSectionId,
      items: itemsByCategory.get(category.id) ?? [],
    });

    const categorisedSectionIds = new Set<string>();
    const publicMenus = menus.map((menu) => ({
      id: menu.id,
      slug: menu.slug,
      name: menu.name,
      kind: menu.kind,
      description: menu.description,
      sortOrder: menu.sortOrder,
      sections: menu.sections
        .map((section) => {
          categorisedSectionIds.add(section.id);
          const sectionCategories = (categoriesBySection.get(section.id) ?? [])
            .map(publicCategory)
            .filter((c) => c.items.length > 0);
          const categoryIdsInSection = new Set(sectionCategories.map((c) => c.id));
          const directItems = (itemsBySection.get(section.id) ?? [])
            .filter((i) => !categoryIdsInSection.has(i.categoryId))
            .map(publicItem);
          return {
            id: section.id,
            slug: section.slug,
            name: section.name,
            description: section.description,
            sortOrder: section.sortOrder,
            schedules: section.schedules,
            categories: sectionCategories,
            items: directItems,
          };
        })
        .filter((s) => s.categories.length > 0 || s.items.length > 0),
    }));

    const standaloneCategories = categories
      .filter((c) => !c.menuSectionId || !categorisedSectionIds.has(c.menuSectionId))
      .map(publicCategory)
      .filter((c) => c.items.length > 0);

    return {
      timezone,
      localDate: local.date,
      localTime: local.time,
      dayOfWeek: local.dayOfWeek,
      filters,
      totalItems: items.length,
      menus: publicMenus,
      standaloneCategories,
    };
  }

  /**
   * Dish quick-view: one public item by slug (or id) with the same
   * projection as the menu tree — variants, modifier groups,
   * allergen/dietary details, live availability — plus its category
   * and section. Hidden/archived/deleted items, and items whose
   * category and section are both inactive, are 404s.
   */
  async getPublicMenuItem(slugOrId: string, now = new Date()) {
    const key = slugOrId.trim();
    if (!key) throw AppError.notFound('Menu item');
    const [location, item] = await Promise.all([
      this.prisma.location.findFirst({
        where: { isActive: true, deletedAt: null },
        orderBy: [{ isFlagship: 'desc' }, { sortOrder: 'asc' }],
        select: { timezone: true },
      }),
      this.prisma.menuItem.findFirst({
        where: {
          deletedAt: null,
          status: { in: ['LIVE', 'SOLD_OUT'] },
          OR: [{ slug: key }, { id: key }],
        },
        select: {
          ...publicItemSelect,
          category: {
            select: {
              id: true, slug: true, name: true,
              isActive: true, deletedAt: true,
            },
          },
          menuSection: {
            select: {
              id: true, slug: true, name: true, isActive: true,
              deletedAt: true, schedules: true,
              menu: { select: { id: true, slug: true, name: true, kind: true } },
            },
          },
        },
      }),
    ]);
    if (!item) throw AppError.notFound('Menu item');
    const categoryVisible = item.category.isActive && !item.category.deletedAt;
    const sectionVisible = Boolean(
      item.menuSection && item.menuSection.isActive && !item.menuSection.deletedAt,
    );
    if (!categoryVisible && !sectionVisible) throw AppError.notFound('Menu item');
    const timezone = location?.timezone ?? restaurantTimezone();
    const local = zonedParts(now, timezone);
    const { category, menuSection, ...row } = item;
    return {
      timezone,
      localDate: local.date,
      localTime: local.time,
      item: {
        ...this.presenter.shapePublicItem(
          row, local, sectionVisible ? (menuSection?.schedules ?? []) : [],
        ),
        category: categoryVisible
          ? { id: category.id, slug: category.slug, name: category.name }
          : null,
        menuSection: sectionVisible && menuSection
          ? {
              id: menuSection.id, slug: menuSection.slug,
              name: menuSection.name, menu: menuSection.menu,
            }
          : null,
      },
    };
  }
}
