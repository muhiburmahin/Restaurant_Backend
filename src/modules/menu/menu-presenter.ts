import type { Prisma } from '@prisma/client';
import { zonedParts } from '../restaurant-config/shared';
import { evaluateMenuAvailability } from './menu-availability';

/**
 * Public-menu projection (round-3 perf): only the columns publicItem()
 * actually emits, instead of the full MenuItem row (costPriceCents,
 * version, timestamps, ...) plus full link rows. Relation payloads that
 * are returned verbatim (variants, options, schedules) keep all fields,
 * so the public JSON shape is unchanged.
 */
export const publicItemSelect = {
  id: true, slug: true, name: true, description: true, ingredients: true,
  priceCents: true, imageUrl: true, imageAlt: true, imageCredit: true,
  status: true, dietaryTags: true, allergens: true, badges: true,
  isSignature: true, orderableFor: true, dineInOnly: true,
  prepMinutes: true, spiceLevels: true, availableDays: true,
  availableFrom: true, availableTo: true, sortOrder: true,
  categoryId: true, menuSectionId: true,
  variants: { where: { isActive: true }, orderBy: { sortOrder: 'asc' as const } },
  modifierGroups: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      id: true, name: true, isRequired: true, minSelect: true,
      maxSelect: true, sortOrder: true,
      options: { orderBy: { sortOrder: 'asc' as const } },
    },
  },
  itemModifierGroups: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      modifierGroup: {
        select: {
          id: true, name: true, isRequired: true, minSelect: true,
          maxSelect: true, sortOrder: true,
          options: { orderBy: { sortOrder: 'asc' as const } },
        },
      },
    },
  },
  itemAllergens: {
    select: {
      severity: true, notes: true,
      allergen: { select: { code: true, name: true } },
    },
  },
  itemDietaryTags: {
    select: { dietaryTag: { select: { code: true, name: true } } },
  },
  availabilitySchedules: {
    orderBy: [{ dayOfWeek: 'asc' as const }, { startTime: 'asc' as const }],
  },
} satisfies Prisma.MenuItemSelect;

export type PublicItemRow = Prisma.MenuItemGetPayload<{ select: typeof publicItemSelect }>;

/** Public-menu item projection (see MenuService facade). */
export class MenuPresenter {
  /** Public projection of one item (menu tree + quick-view share it). */
  shapePublicItem(
    item: PublicItemRow,
    local: ReturnType<typeof zonedParts>,
    sectionSchedules: PublicItemRow['availabilitySchedules'] = [],
  ) {
    const schedules = [...item.availabilitySchedules, ...sectionSchedules];
    const availability = evaluateMenuAvailability(
      {
        status: item.status,
        availableDays: item.availableDays,
        availableFrom: item.availableFrom,
        availableTo: item.availableTo,
        schedules,
      },
      local,
    );
    const ownedGroups = item.modifierGroups;
    const linkedGroups = item.itemModifierGroups.map((link) => link.modifierGroup);
    const seen = new Set<string>();
    const modifierGroups = [...ownedGroups, ...linkedGroups]
      .filter((g) => (seen.has(g.id) ? false : (seen.add(g.id), true)))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((g) => ({
        id: g.id,
        name: g.name,
        isRequired: g.isRequired,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        sortOrder: g.sortOrder,
        options: g.options,
      }));
    return {
      id: item.id,
      slug: item.slug,
      name: item.name,
      description: item.description,
      ingredients: item.ingredients,
      priceCents: item.priceCents,
      imageUrl: item.imageUrl,
      imageAlt: item.imageAlt,
      imageCredit: item.imageCredit,
      status: item.status,
      soldOut: availability.soldOut,
      availableNow: availability.availableNow,
      availabilityReason: availability.reason,
      dietaryTags: item.dietaryTags,
      allergens: item.allergens,
      allergenDetails: item.itemAllergens.map((link) => ({
        code: link.allergen.code,
        name: link.allergen.name,
        severity: link.severity,
        notes: link.notes,
      })),
      dietaryDetails: item.itemDietaryTags.map((link) => ({
        code: link.dietaryTag.code,
        name: link.dietaryTag.name,
      })),
      badges: item.badges,
      isSignature: item.isSignature,
      orderableFor: item.orderableFor,
      dineInOnly: item.dineInOnly,
      prepMinutes: item.prepMinutes,
      spiceLevels: item.spiceLevels,
      availableDays: item.availableDays,
      availableFrom: item.availableFrom,
      availableTo: item.availableTo,
      schedules: item.availabilitySchedules,
      sortOrder: item.sortOrder,
      categoryId: item.categoryId,
      menuSectionId: item.menuSectionId,
      variants: item.variants,
      modifierGroups,
    };
  }
}
