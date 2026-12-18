import { OrdersService } from './orders.service';
import { AccountService } from '../account/account.service';

/**
 * Round-8: OrderItemModifier wiring. Order creation snapshots chosen
 * modifiers into normalised OrderItemModifier rows (group/option name
 * + price delta) inside the order transaction, pricing unchanged;
 * guest detail, admin detail and account detail render from those
 * snapshot rows, so a later menu rename/reprice never rewrites an
 * existing order.
 */

type Rec = Record<string, unknown>;

const menuItem: Rec = {
  id: 'menu-1',
  name: 'Ember Salmon',
  priceCents: 2400,
  status: 'LIVE',
  deletedAt: null,
  dineInOnly: false,
  orderableFor: ['PICKUP', 'DELIVERY'],
  prepMinutes: 20,
  variants: [],
  modifierGroups: [
    {
      id: 'group-sauce',
      name: 'Sauce',
      isRequired: false,
      minSelect: 0,
      maxSelect: 2,
      options: [
        { id: 'mod-1', name: 'Brown butter', priceDeltaCents: 150, isAvailable: true },
        { id: 'mod-2', name: 'Herb oil', priceDeltaCents: 0, isAvailable: true },
      ],
    },
  ],
  itemModifierGroups: [],
  category: { isActive: true, deletedAt: null, menuSection: null },
  menuSection: null,
  availabilitySchedules: [],
  availableDays: [],
  availableFrom: null,
  availableTo: null,
};

/** Stored order whose snapshot names/prices differ from today's menu. */
function storedOrder(): Rec {
  const now = new Date('2026-12-18T12:00:00.000Z');
  return {
    id: 'ord-1',
    code: 'EO-ORD-1000-ABCDEF',
    userId: 'user-1',
    type: 'PICKUP',
    status: 'NEW',
    paymentStatus: 'PAY_AT_PICKUP',
    refundStatus: null,
    guestName: 'Alex',
    guestPhone: '+12125550123',
    guestEmail: null,
    subtotalCents: 5100,
    discountCents: 0,
    taxRateMilliPercent: 8875,
    taxCents: 453,
    deliveryFeeCents: 0,
    tipCents: 0,
    giftCardAppliedCents: 0,
    pointsRedeemed: 0,
    pointsValueCents: 0,
    totalCents: 5553,
    loyaltyPointsEarned: 0,
    scheduledFor: null,
    promisedAt: now,
    prepMinutes: 25,
    pickupCode: null,
    driverName: null,
    deliveryAddress: null,
    allergyNote: null,
    customerNote: null,
    cancelReason: null,
    placedAt: now,
    acceptedAt: null,
    readyAt: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
    payments: [],
    items: [
      {
        id: 'item-1',
        menuItemId: 'menu-1',
        nameSnapshot: 'Ember Salmon',
        unitPriceCents: 2550,
        quantity: 2,
        lineTotalCents: 5100,
        note: null,
        // JSON legacy column deliberately stale/empty: reads must use
        // the normalised snapshot rows below, not this.
        modifiers: [],
        itemModifiers: [
          {
            id: 'oim-1',
            orderItemId: 'item-1',
            modifierOptionId: 'mod-1',
            groupNameSnapshot: 'Sauce',
            optionNameSnapshot: 'Brown butter',
            priceDeltaCents: 150,
            quantity: 1,
            createdAt: now,
          },
        ],
      },
    ],
  };
}

describe('order creation snapshots OrderItemModifier rows', () => {
  it('writes name/price snapshots inside the tx with identical pricing', async () => {
    const orderCreate = jest.fn(async ({ data }: { data: Rec }) => {
      const items = (data.items as Rec).create as Rec[];
      return {
        ...storedOrder(),
        code: data.code,
        subtotalCents: data.subtotalCents,
        taxCents: data.taxCents,
        totalCents: data.totalCents,
        items: items.map((item, i) => ({
          id: `item-${i + 1}`,
          menuItemId: item.menuItemId,
          nameSnapshot: item.nameSnapshot,
          unitPriceCents: item.unitPriceCents,
          quantity: item.quantity,
          lineTotalCents: item.lineTotalCents,
          note: item.note ?? null,
          itemModifiers: ((item.itemModifiers as Rec).create as Rec[]).map(
            (m, j) => ({ id: `oim-${j + 1}`, orderItemId: `item-${i + 1}`, ...m }),
          ),
        })),
      };
    });
    const tx: Rec = {
      location: {
        findFirst: jest.fn(async () => ({
          id: 'loc-1',
          slug: 'flagship',
          name: 'Flagship',
          timezone: 'America/New_York',
          settings: null,
        })),
      },
      taxConfiguration: { findFirst: jest.fn(async () => null) },
      siteSetting: { findUnique: jest.fn(async () => null) },
      menuItem: { findMany: jest.fn(async () => [menuItem]) },
      openingHour: { findMany: jest.fn(async () => []) },
      specialDate: { findMany: jest.fn(async () => []) },
      user: { findFirst: jest.fn(async () => null) },
      order: { create: orderCreate },
      outboxEvent: { create: jest.fn(async () => ({})) },
      $executeRaw: jest.fn(async () => 1),
      $queryRaw: jest.fn(async () => [{ next: 1000 }]),
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { get: () => 'test-secret' } as never,
    );

    const out = await service.create({
      type: 'PICKUP',
      guestName: 'Alex',
      guestPhone: '+12125550123',
      paymentMethod: 'PAY_AT_PICKUP',
      items: [{ menuItemId: 'menu-1', quantity: 2, modifierOptionIds: ['mod-1', 'mod-2'] }],
    } as never);

    expect(orderCreate).toHaveBeenCalledTimes(1);
    const arg = (orderCreate.mock.calls[0] as unknown as [{ data: Rec; include: Rec }])[0];
    expect(arg.include).toEqual({ items: { include: { itemModifiers: true } } });
    const line = ((arg.data.items as Rec).create as Rec[])[0]!;
    expect(line.itemModifiers).toEqual({
      create: [
        {
          modifierOptionId: 'mod-1',
          groupNameSnapshot: 'Sauce',
          optionNameSnapshot: 'Brown butter',
          priceDeltaCents: 150,
          quantity: 1,
        },
        {
          modifierOptionId: 'mod-2',
          groupNameSnapshot: 'Sauce',
          optionNameSnapshot: 'Herb oil',
          priceDeltaCents: 0,
          quantity: 1,
        },
      ],
    });
    // Pricing identical to the pre-snapshot maths: (2400 + 150) x 2.
    expect(line.unitPriceCents).toBe(2550);
    expect(line.lineTotalCents).toBe(5100);
    expect(arg.data.subtotalCents).toBe(5100);
    expect(arg.data.taxCents).toBe(453);
    expect(arg.data.totalCents).toBe(5553);
    // The created response renders modifiers from the snapshot rows.
    expect(out.items[0]?.modifiers).toEqual([
      { modifierOptionId: 'mod-1', group: 'Sauce', option: 'Brown butter', priceDeltaCents: 150 },
      { modifierOptionId: 'mod-2', group: 'Sauce', option: 'Herb oil', priceDeltaCents: 0 },
    ]);
  });
});

describe('order reads render modifiers from the snapshot rows', () => {
  const expected = [
    { modifierOptionId: 'mod-1', group: 'Sauce', option: 'Brown butter', priceDeltaCents: 150 },
  ];

  it('guest detail (getByCode) and admin detail (getAdmin)', async () => {
    const order = storedOrder();
    const findUnique = jest.fn(async () => order);
    const prisma: Rec = {
      order: { findUnique },
      codeVerificationAttempt: {
        findUnique: jest.fn(async () => null),
        deleteMany: jest.fn(async () => ({ count: 0 })),
      },
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      { get: () => 'test-secret' } as never,
    );

    const guest = await service.getByCode('EO-ORD-1000-ABCDEF', '+12125550123');
    expect(guest.items[0]?.modifiers).toEqual(expected);
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        include: { items: { include: { itemModifiers: true } } },
      }),
    );

    const admin = await service.getAdmin('ord-1');
    expect(admin.items[0]?.modifiers).toEqual(expected);
    expect(findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          items: { include: { itemModifiers: true } },
        }),
      }),
    );
  });

  it('account order detail', async () => {
    const order = storedOrder();
    const findFirst = jest.fn(async () => order);
    const prisma: Rec = { order: { findFirst } };
    const account = new AccountService(prisma as never, {} as never, {} as never);
    const out = await account.getOrder('user-1', 'ord-1');
    expect(out.items[0]?.modifiers).toEqual(expected);
    expect(out.reorderItems[0]?.modifierOptionIds).toEqual(['mod-1']);
    // Round-31C: account include is select-narrowed to the fields
    // the serializer reads (itemModifiers still loaded, not the
    // legacy modifiers JSON blob).
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ord-1', userId: 'user-1' },
        include: {
          items: {
            select: expect.objectContaining({
              itemModifiers: {
                select: expect.objectContaining({ modifierOptionId: true }),
              },
            }),
          },
        },
      }),
    );
  });
});
