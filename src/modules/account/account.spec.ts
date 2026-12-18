/**
 * My Account ownership isolation (round-4 S1): user A must never see,
 * modify, cancel or reorder user B's reservations/orders; lists are
 * scoped by userId with upcoming/past (reservations) and active/past
 * (orders) filters + pagination; order payloads carry reorder data.
 */
import { AccountService } from './account.service';
import {
  AccountOrdersQueryDto,
  AccountReservationsQueryDto,
} from './account.dto';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const future = new Date('2026-12-20T00:30:00.000Z');
const past = new Date('2026-12-10T00:30:00.000Z');

function reservation(over: Record<string, unknown>) {
  return {
    id: 'res-a',
    code: 'EO-RES-1001-AAAAAA',
    locationId: 'loc-1',
    areaId: 'area-1',
    tableId: null,
    userId: 'user-a',
    guestName: 'Alex Morgan',
    guestPhone: '+12125550123',
    guestEmail: 'alex@example.com',
    partySize: 2,
    date: new Date('2026-12-19T00:00:00.000Z'),
    time: '19:30',
    startsAt: future,
    endsAt: new Date(future.getTime() + 105 * 60_000),
    durationMinutes: 105,
    occasion: null,
    allergyNote: null,
    guestNote: null,
    status: 'CONFIRMED',
    source: 'DIRECT_WEB',
    depositRequiredCents: 0,
    depositStatus: 'UNPAID',
    policyAcceptedAt: null,
    reminderSentAt: null,
    holdExpiresAt: null,
    seatedAt: null,
    completedAt: null,
    cancelledAt: null,
    cancelReason: null,
    noShowAt: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    area: { slug: 'dining-room', name: 'Dining Room' },
    location: { slug: 'flagship', name: 'Ember & Oak', timezone: 'America/New_York' },
    reservationTables: [],
    ...over,
  };
}

function order(over: Record<string, unknown>) {
  return {
    id: 'ord-a',
    code: 'EO-ORD-1001',
    locationId: 'loc-1',
    userId: 'user-a',
    guestName: 'Alex Morgan',
    guestPhone: '+12125550123',
    guestEmail: 'alex@example.com',
    type: 'PICKUP',
    status: 'DELIVERED',
    scheduledFor: null,
    promisedAt: null,
    prepMinutes: 20,
    subtotalCents: 2400,
    discountCents: 0,
    taxRateMilliPercent: 8875,
    taxCents: 213,
    deliveryFeeCents: 0,
    tipCents: 0,
    giftCardAppliedCents: 0,
    pointsRedeemed: 0,
    pointsValueCents: 0,
    totalCents: 2613,
    commissionableBaseCents: 2400,
    promoCodeId: null,
    giftCardId: null,
    paymentStatus: 'PAID',
    deliveryAddress: null,
    driverName: null,
    pickupCode: '1234',
    allergyNote: null,
    customerNote: null,
    cancelReason: null,
    refundStatus: null,
    loyaltyPointsEarned: 24,
    placedAt: past,
    acceptedAt: null,
    readyAt: null,
    completedAt: past,
    cancelledAt: null,
    createdAt: past,
    updatedAt: past,
    version: 1,
    items: [
      {
        id: 'item-1',
        menuItemId: 'menu-1',
        nameSnapshot: 'Ember Salmon',
        unitPriceCents: 2400,
        quantity: 1,
        lineTotalCents: 2400,
        note: 'medium',
        itemModifiers: [
          {
            modifierOptionId: 'mod-1',
            groupNameSnapshot: 'Sauce',
            optionNameSnapshot: 'Brown butter',
            priceDeltaCents: 0,
          },
        ],
      },
    ],
    ...over,
  };
}

/** Minimal Prisma fake honouring the where shapes AccountService builds. */
function makeService() {
  const reservations = [
    reservation({}),
    reservation({
      id: 'res-a-past',
      code: 'EO-RES-1002-BBBBBB',
      startsAt: past,
      date: new Date('2026-12-09T00:00:00.000Z'),
      status: 'COMPLETED',
      depositRequiredCents: 15000,
      depositStatus: 'PAID',
      // Post-include shape: captured deposit payments with their
      // succeeded refunds (round 36C depositPaidCents nets these).
      payments: [{ amountCents: 15000, refunds: [{ amountCents: 3000 }] }],
    }),
    reservation({
      id: 'res-a-cancelled-future',
      code: 'EO-RES-1003-CCCCCC',
      status: 'CANCELLED',
      cancelledAt: NOW,
      // Fully refunded deposit: the include's status filter drops
      // the REFUNDED payment, so nothing reaches the serializer.
      payments: [],
    }),
    reservation({ id: 'res-b', code: 'EO-RES-2001-DDDDDD', userId: 'user-b' }),
  ];
  const orders = [
    order({}),
    order({ id: 'ord-a-new', code: 'EO-ORD-1002', status: 'NEW', placedAt: NOW }),
    order({ id: 'ord-b', code: 'EO-ORD-2001', userId: 'user-b' }),
  ];

  interface ReservationWhere {
    userId?: string; id?: string;
    status?: string | { in: string[] };
    startsAt?: { gte?: Date; lt?: Date };
    OR?: ReservationWhere[];
  }
  interface OrderWhere {
    userId?: string; id?: string;
    status?: string | { in: string[] };
  }
  const matchReservation = (r: (typeof reservations)[number], where: ReservationWhere): boolean => {
    if (where.userId && r.userId !== where.userId) return false;
    if (where.id && r.id !== where.id) return false;
    if (typeof where.status === 'object' && !where.status.in.includes(r.status)) return false;
    if (typeof where.status === 'string' && r.status !== where.status) return false;
    if (where.startsAt?.gte && r.startsAt < where.startsAt.gte) return false;
    if (where.startsAt?.lt && r.startsAt >= where.startsAt.lt) return false;
    if (where.OR) return where.OR.some((w) => matchReservation(r, { ...w }));
    return true;
  };
  const matchOrder = (o: (typeof orders)[number], where: OrderWhere): boolean => {
    if (where.userId && o.userId !== where.userId) return false;
    if (where.id && o.id !== where.id) return false;
    if (typeof where.status === 'object' && !where.status.in.includes(o.status)) return false;
    if (typeof where.status === 'string' && o.status !== where.status) return false;
    return true;
  };

  const prisma = {
    reservation: {
      findMany: jest.fn(async ({ where, skip = 0, take = 20 }: { where: ReservationWhere; skip?: number; take?: number }) =>
        reservations.filter((r) => matchReservation(r, where)).slice(skip, skip + take),
      ),
      count: jest.fn(async ({ where }: { where: ReservationWhere }) =>
        reservations.filter((r) => matchReservation(r, where)).length,
      ),
      findFirst: jest.fn(async ({ where }: { where: ReservationWhere }) =>
        reservations.find((r) => matchReservation(r, where)) ?? null,
      ),
    },
    order: {
      findMany: jest.fn(async ({ where, skip = 0, take = 20 }: { where: OrderWhere; skip?: number; take?: number }) =>
        orders.filter((o) => matchOrder(o, where)).slice(skip, skip + take),
      ),
      count: jest.fn(async ({ where }: { where: OrderWhere }) =>
        orders.filter((o) => matchOrder(o, where)).length,
      ),
      findFirst: jest.fn(async ({ where }: { where: OrderWhere }) =>
        orders.find((o) => matchOrder(o, where)) ?? null,
      ),
    },
    loyaltyTransaction: {
      // Honours the groupBy where AccountService builds: reservation
      // ids + EARN_RESERVATION only + caller's loyalty account.
      groupBy: jest.fn(
        async ({
          where,
        }: {
          where: {
            reservationId: { in: string[] };
            type: string;
            account: { userId: string };
          };
        }) => {
          const ledger = [
            { reservationId: 'res-a-past', userId: 'user-a', type: 'EARN_RESERVATION', points: 120 },
            { reservationId: 'res-a-past', userId: 'user-a', type: 'ADMIN_ADJUST', points: 999 },
            { reservationId: 'res-b', userId: 'user-b', type: 'EARN_RESERVATION', points: 500 },
          ];
          const sums = new Map<string, number>();
          for (const row of ledger) {
            if (!where.reservationId.in.includes(row.reservationId)) continue;
            if (row.type !== where.type) continue;
            if (row.userId !== where.account.userId) continue;
            sums.set(row.reservationId, (sums.get(row.reservationId) ?? 0) + row.points);
          }
          return [...sums].map(([reservationId, points]) => ({
            reservationId,
            _sum: { points },
          }));
        },
      ),
    },
    $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops as Promise<unknown>[])),
  };
  const reservationsSvc = {
    modifyByCode: jest.fn(async (code: string) => ({ code, modified: true })),
    cancelByCode: jest.fn(async (code: string) => ({ code, cancelled: true })),
  };
  const ordersSvc = {
    reorder: jest.fn(async (code: string) => ({ originalCode: code, items: [] })),
    cancelByCode: jest.fn(async (code: string) => ({ code, cancelled: true })),
  };
  const service = new AccountService(
    prisma as never,
    reservationsSvc as never,
    ordersSvc as never,
  );
  return { service, prisma, reservationsSvc, ordersSvc };
}

function resQuery(over: Partial<AccountReservationsQueryDto> = {}) {
  return Object.assign(new AccountReservationsQueryDto(), over);
}
function ordQuery(over: Partial<AccountOrdersQueryDto> = {}) {
  return Object.assign(new AccountOrdersQueryDto(), over);
}

describe('account reservations', () => {
  it('upcoming scope returns only own future active bookings, paginated', async () => {
    const { service, prisma } = makeService();
    const out = await service.listReservations('user-a', resQuery(), NOW);
    expect(prisma.reservation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-a' }),
      }),
    );
    expect(out.items.map((i) => i.id)).toEqual(['res-a']);
    expect(out.meta).toEqual({
      page: 1, limit: 20, total: 1, totalPages: 1,
      hasNextPage: false, hasPreviousPage: false,
    });
    expect(out.items[0]?.canModify).toBe(true);
    expect(out.items[0]?.guestPhone).toBe('•••0123');
  });

  it('past scope includes completed and cancelled-future, never another user', async () => {
    const { service } = makeService();
    const out = await service.listReservations(
      'user-a',
      resQuery({ scope: 'past' }),
      NOW,
    );
    expect(out.items.map((i) => i.id).sort()).toEqual([
      'res-a-cancelled-future',
      'res-a-past',
    ]);
  });

  it('past bookings carry net depositPaidCents + loyaltyPointsEarned (round 36C)', async () => {
    const { service, prisma } = makeService();
    const out = await service.listReservations(
      'user-a',
      resQuery({ scope: 'past' }),
      NOW,
    );
    const completed = out.items.find((i) => i.id === 'res-a-past');
    // 15000 captured − 3000 succeeded refund; ADMIN_ADJUST ledger
    // row must not inflate points earned.
    expect(completed?.depositPaidCents).toBe(12000);
    expect(completed?.loyaltyPointsEarned).toBe(120);
    const cancelled = out.items.find((i) => i.id === 'res-a-cancelled-future');
    expect(cancelled?.depositPaidCents).toBe(0);
    expect(cancelled?.loyaltyPointsEarned).toBe(0);
    expect(prisma.loyaltyTransaction.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['reservationId'],
        where: expect.objectContaining({
          type: 'EARN_RESERVATION',
          account: { userId: 'user-a' },
        }),
      }),
    );
    // Detail view carries the same fields; upcoming/no-deposit is 0/0.
    const detail = await service.getReservation('user-a', 'res-a-past');
    expect(detail.depositPaidCents).toBe(12000);
    expect(detail.loyaltyPointsEarned).toBe(120);
    const upcoming = await service.getReservation('user-a', 'res-a');
    expect(upcoming.depositPaidCents).toBe(0);
    expect(upcoming.loyaltyPointsEarned).toBe(0);
  });

  it('all scope + pagination meta', async () => {
    const { service } = makeService();
    const out = await service.listReservations(
      'user-a',
      resQuery({ scope: 'all', page: 2, limit: 2 }),
      NOW,
    );
    expect(out.meta.total).toBe(3);
    expect(out.meta.totalPages).toBe(2);
    expect(out.items).toHaveLength(1);
  });

  it("user A cannot read/modify/cancel user B's reservation (404, no delegation)", async () => {
    const { service, reservationsSvc } = makeService();
    await expect(service.getReservation('user-a', 'res-b')).rejects.toThrow(/not found/);
    await expect(
      service.modifyReservation('user-a', 'res-b', { partySize: 4 }),
    ).rejects.toThrow(/not found/);
    await expect(
      service.cancelReservation('user-a', 'res-b', {}),
    ).rejects.toThrow(/not found/);
    expect(reservationsSvc.modifyByCode).not.toHaveBeenCalled();
    expect(reservationsSvc.cancelByCode).not.toHaveBeenCalled();
  });

  it('own modify/cancel delegate to the shared guest path with the stored phone', async () => {
    const { service, reservationsSvc } = makeService();
    await service.modifyReservation('user-a', 'res-a', { partySize: 3 });
    expect(reservationsSvc.modifyByCode).toHaveBeenCalledWith(
      'EO-RES-1001-AAAAAA',
      { partySize: 3, phone: '+12125550123' },
    );
    await service.cancelReservation('user-a', 'res-a', { reason: 'Change of plans' });
    expect(reservationsSvc.cancelByCode).toHaveBeenCalledWith(
      'EO-RES-1001-AAAAAA',
      { phone: '+12125550123', reason: 'Change of plans' },
    );
  });
});

describe('account orders', () => {
  it('lists only own orders with items + reorder support data', async () => {
    const { service } = makeService();
    const out = await service.listOrders('user-a', ordQuery());
    expect(out.items.map((i) => i.id).sort()).toEqual(['ord-a', 'ord-a-new']);
    const delivered = out.items.find((i) => i.id === 'ord-a');
    expect(delivered?.canReorder).toBe(true);
    expect(delivered?.canCancel).toBe(false);
    expect(delivered?.reorderItems).toEqual([
      {
        menuItemId: 'menu-1',
        name: 'Ember Salmon',
        quantity: 1,
        modifierOptionIds: ['mod-1'],
        note: 'medium',
      },
    ]);
    const fresh = out.items.find((i) => i.id === 'ord-a-new');
    expect(fresh?.canCancel).toBe(true);
  });

  it('active/past scopes filter by status set', async () => {
    const { service } = makeService();
    const active = await service.listOrders('user-a', ordQuery({ scope: 'active' }));
    expect(active.items.map((i) => i.id)).toEqual(['ord-a-new']);
    const pastOut = await service.listOrders('user-a', ordQuery({ scope: 'past' }));
    expect(pastOut.items.map((i) => i.id)).toEqual(['ord-a']);
  });

  it("user A cannot read/reorder/cancel user B's order (404, no delegation)", async () => {
    const { service, ordersSvc } = makeService();
    await expect(service.getOrder('user-a', 'ord-b')).rejects.toThrow(/not found/);
    await expect(service.reorderOrder('user-a', 'ord-b')).rejects.toThrow(/not found/);
    await expect(service.cancelOrder('user-a', 'ord-b', {})).rejects.toThrow(/not found/);
    expect(ordersSvc.reorder).not.toHaveBeenCalled();
    expect(ordersSvc.cancelByCode).not.toHaveBeenCalled();
  });

  it('own reorder/cancel delegate with the stored phone', async () => {
    const { service, ordersSvc } = makeService();
    await service.reorderOrder('user-a', 'ord-a');
    expect(ordersSvc.reorder).toHaveBeenCalledWith('EO-ORD-1001', '+12125550123');
    await service.cancelOrder('user-a', 'ord-a-new', { reason: 'Ordered twice' });
    expect(ordersSvc.cancelByCode).toHaveBeenCalledWith(
      'EO-ORD-1002',
      '+12125550123',
      'Ordered twice',
    );
  });
});
