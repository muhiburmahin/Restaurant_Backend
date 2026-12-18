import { MenuService } from './menu.service';

/**
 * Round-3 perf: the public menu query selects only emitted columns
 * (never costPriceCents/version/timestamps) and an item that surfaces
 * twice (category + section-direct) is shaped once — same reference.
 */
interface PublicMenuItemShape {
  availableNow: boolean;
  priceCents: number;
}
interface PublicMenuShape {
  menus: Array<{ sections: Array<{ items: PublicMenuItemShape[] }> }>;
  standaloneCategories: Array<{ items: PublicMenuItemShape[] }>;
}
interface MenuItemFindManyArgs {
  select: Record<string, unknown>;
  include?: unknown;
}

describe('MenuService.getPublicMenu (round-3 perf)', () => {
  it('narrows the item select and memoises shaping', async () => {
    const itemRow = {
      id: 'item1', slug: 'oak-fired-steak', name: 'Oak-fired steak',
      description: null, ingredients: null, priceCents: 4200,
      imageUrl: null, imageAlt: null, imageCredit: null, status: 'LIVE',
      dietaryTags: [], allergens: [], badges: [], isSignature: true,
      orderableFor: ['PICKUP'], dineInOnly: false, prepMinutes: 20,
      spiceLevels: [], availableDays: [], availableFrom: null,
      availableTo: null, sortOrder: 1, categoryId: 'cat1',
      menuSectionId: 'sec1',
      variants: [], modifierGroups: [], itemModifierGroups: [],
      itemAllergens: [], itemDietaryTags: [], availabilitySchedules: [],
    };
    const prisma = {
      location: {
        findFirst: jest.fn(async () => ({ timezone: 'America/New_York' })),
      },
      menu: {
        findMany: jest.fn(async () => [
          {
            id: 'menu1', slug: 'dinner', name: 'Dinner', kind: 'DINE_IN',
            description: null, sortOrder: 1,
            sections: [
              {
                id: 'sec1', slug: 'mains', name: 'Mains', description: null,
                sortOrder: 1, schedules: [],
              },
            ],
          },
        ]),
      },
      menuCategory: {
        findMany: jest.fn(async () => [
          {
            id: 'cat1', slug: 'steaks', name: 'Steaks', description: null,
            sortOrder: 1, menuSectionId: null,
          },
        ]),
      },
      menuItem: { findMany: jest.fn(async (_args: MenuItemFindManyArgs) => [itemRow]) },
    };
    const service = new MenuService(prisma as never);
    const result = await service.getPublicMenu(
      {} as never,
      new Date('2026-12-17T23:00:00Z'),
    ) as unknown as PublicMenuShape;

    const itemArgs = prisma.menuItem.findMany.mock.calls[0]![0];
    expect(itemArgs.select).toBeDefined();
    expect(itemArgs.select.costPriceCents).toBeUndefined();
    expect(itemArgs.select.version).toBeUndefined();
    expect(itemArgs.select.createdAt).toBeUndefined();
    expect(itemArgs.include).toBeUndefined();

    // Item is in a standalone category AND direct in the section:
    // both surfaces share the one shaped object.
    const direct = result.menus[0]!.sections[0]!.items[0];
    const categorised = result.standaloneCategories[0]!.items[0];
    expect(direct).toBeDefined();
    expect(direct).toBe(categorised);
    expect(direct?.availableNow).toBe(true);
    expect(direct?.priceCents).toBe(4200);
  });
});
