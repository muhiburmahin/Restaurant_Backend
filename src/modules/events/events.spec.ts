/**
 * PENDING_PAYMENT as a real DB state (migration 0003): paid create and
 * waitlist promotion set status + holdExpiresAt atomically, expiry is a
 * CAS to CANCELLED that promotes the waitlist, and payment confirmation
 * is a CAS to CONFIRMED that clears the hold. Prisma/payments are faked;
 * the assertions pin the exact where/data of each transition.
 */
import { EventsService } from './events.service';

type Rec = Record<string, unknown>;

function makeService(prisma: Rec, payments: Rec = {}): EventsService {
  return new EventsService(prisma as never, payments as never);
}

function expectHoldAbout15Min(hold: unknown): void {
  expect(hold).toBeInstanceOf(Date);
  const delta = (hold as Date).getTime() - Date.now();
  expect(delta).toBeGreaterThan(14 * 60_000);
  expect(delta).toBeLessThanOrEqual(15 * 60_000 + 5_000);
}

const future = () => new Date(Date.now() + 7 * 24 * 3600_000);
const guest = {
  guestName: 'Jane Doe',
  guestEmail: 'jane@example.com',
  guestPhone: '+12125550123',
  quantity: 2,
};

function bookFakes(event: Rec, bookedQuantity = 0) {
  const create = jest.fn(async ({ data }: { data: Rec }) => ({
    id: 'b1', createdAt: new Date(), updatedAt: new Date(), ...data,
  }));
  const tx = {
    $queryRaw: jest.fn(async () => []),
    event: { findFirst: jest.fn(async () => event) },
    eventBooking: {
      aggregate: jest.fn(async () => ({ _sum: { quantity: bookedQuantity } })),
      findFirst: jest.fn(async () => null),
      count: jest.fn(async () => 0),
      create,
    },
    outboxEvent: { create: jest.fn(async () => ({})) },
  };
  const prisma = {
    eventBooking: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
  };
  const payments = {
    createIntent: jest.fn(async () => ({
      paymentId: 'p1', clientSecret: 'cs', providerRef: 'pi_1', stub: true,
    })),
  };
  return { create, tx, prisma, payments };
}

const paidEvent = (): Rec => ({
  id: 'evt1', title: 'Tasting', status: 'PUBLISHED', startsAt: future(),
  capacity: 10, isFree: false,
  tiers: [{ id: 't1', priceCents: 5000, capacity: null, isActive: true, sortOrder: 0 }],
});

describe('book(): status + hold set atomically', () => {
  it('paid booking is PENDING_PAYMENT with a 15-minute hold', async () => {
    const { create, prisma, payments } = bookFakes(paidEvent());
    const service = makeService(prisma, payments);
    const result = await service.book('evt1', { ...guest });
    const data = create.mock.calls[0]![0].data;
    expect(data.status).toBe('PENDING_PAYMENT');
    expect(data.paymentStatus).toBe('PENDING');
    expectHoldAbout15Min(data.holdExpiresAt);
    expect(result.status).toBe('PENDING_PAYMENT');
    expect(result.holdExpiresAt).toBe((data.holdExpiresAt as Date).toISOString());
    expect(payments.createIntent).toHaveBeenCalledTimes(1);
  });

  it('free booking is CONFIRMED with no hold and no payment', async () => {
    const event = { ...paidEvent(), isFree: true, tiers: [] };
    const { create, prisma, payments } = bookFakes(event);
    const service = makeService(prisma, payments);
    const result = await service.book('evt1', { ...guest });
    const data = create.mock.calls[0]![0].data;
    expect(data.status).toBe('CONFIRMED');
    expect(data.holdExpiresAt).toBeNull();
    expect(result.status).toBe('CONFIRMED');
    expect(result.holdExpiresAt).toBeNull();
    expect(result.payment).toBeNull();
    expect(payments.createIntent).not.toHaveBeenCalled();
  });

  it('waitlisted paid booking has no hold until promoted', async () => {
    const { create, prisma, payments } = bookFakes(paidEvent(), 10);
    const service = makeService(prisma, payments);
    const result = await service.book('evt1', { ...guest, joinWaitlist: true });
    const data = create.mock.calls[0]![0].data;
    expect(data.status).toBe('WAITLISTED');
    expect(data.holdExpiresAt).toBeNull();
    expect(result.status).toBe('WAITLISTED');
    expect(payments.createIntent).not.toHaveBeenCalled();
  });
});

describe('expireStaleHolds(): CAS cancel + waitlist promotion', () => {
  function expireFakes(expiryCount: number) {
    const candidate = {
      id: 'b2', code: 'EO-EVT-0002', eventId: 'evt1', tierId: null,
      quantity: 2, totalCents: 10000, guestName: 'Wait Listed',
      guestEmail: 'wait@example.com', guestPhone: '+12125550124',
      waitlistPosition: 1,
    };
    const updateMany = jest.fn(async ({ where }: { where: Rec }) => ({
      count: where.status === 'PENDING_PAYMENT' ? expiryCount : 1,
    }));
    const tx = {
      $queryRaw: jest.fn(async () => []),
      event: {
        findUnique: jest.fn(async () => ({
          id: 'evt1', status: 'PUBLISHED', capacity: 10, startsAt: future(), tiers: [],
        })),
      },
      eventBooking: {
        updateMany,
        findMany: jest.fn(async () => [candidate]),
        aggregate: jest.fn(async () => ({ _sum: { quantity: 0 } })),
        groupBy: jest.fn(async () => ([])),
        findUniqueOrThrow: jest.fn(async () => ({
          ...candidate, status: 'PENDING_PAYMENT', paymentStatus: 'PENDING',
          holdExpiresAt: new Date(Date.now() + 15 * 60_000), waitlistPosition: null,
        })),
      },
    };
    const prisma = {
      eventBooking: {
        findMany: jest.fn(async () => [{ id: 'b1', eventId: 'evt1' }]),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const payments = {
      createIntent: jest.fn(async () => ({ paymentId: 'p2', stub: true })),
    };
    return { candidate, updateMany, tx, prisma, payments };
  }

  it('cancels expired holds and promotes paid waitlist with a fresh hold', async () => {
    const { updateMany, prisma, payments } = expireFakes(1);
    const service = makeService(prisma, payments);
    await expect(service.expireStaleHolds()).resolves.toBe(1);

    const expiry = updateMany.mock.calls[0]![0] as { where: Rec; data: Rec };
    expect(expiry.where.status).toBe('PENDING_PAYMENT');
    expect(JSON.stringify(expiry.where)).toContain('holdExpiresAt');
    expect(expiry.data).toMatchObject({ status: 'CANCELLED', holdExpiresAt: null });

    const promotion = updateMany.mock.calls[1]![0] as { where: Rec; data: Rec };
    expect(promotion.where).toMatchObject({ id: 'b2', status: 'WAITLISTED' });
    expect(promotion.data.status).toBe('PENDING_PAYMENT');
    expect(promotion.data.paymentStatus).toBe('PENDING');
    expectHoldAbout15Min(promotion.data.holdExpiresAt);
    expect(payments.createIntent).toHaveBeenCalledTimes(1);
  });

  it('payment winning the race means nothing is cancelled or promoted', async () => {
    const { tx, prisma, payments } = expireFakes(0);
    const service = makeService(prisma, payments);
    await expect(service.expireStaleHolds()).resolves.toBe(0);
    expect(tx.event.findUnique).not.toHaveBeenCalled();
    expect(payments.createIntent).not.toHaveBeenCalled();
  });
});

describe('payment confirmation transitions', () => {
  it('stub confirmation CASes PENDING_PAYMENT -> CONFIRMED, clearing hold', async () => {
    const updateMany = jest.fn(
      async (_args: { where: Rec; data: Rec }) => ({ count: 1 }),
    );
    const prisma = {
      eventBooking: {
        findUnique: jest.fn(async () => ({
          id: 'b1', code: 'EO-EVT-0001', eventId: 'evt1',
          status: 'PENDING_PAYMENT', paymentStatus: 'PENDING',
          holdExpiresAt: new Date(Date.now() + 10 * 60_000),
        })),
        findMany: jest.fn(async () => []),
        updateMany,
      },
      payment: {
        findFirst: jest.fn(async () => ({ id: 'p1', provider: 'STUB_DEMO' })),
      },
    };
    const payments = { confirmStatus: jest.fn(async () => true) };
    const service = makeService(prisma, payments);
    const result = await service.confirmStubBooking('b1');
    const call = updateMany.mock.calls[0]![0] as { where: Rec; data: Rec };
    expect(call.where.status).toBe('PENDING_PAYMENT');
    expect(call.data).toEqual({
      status: 'CONFIRMED', paymentStatus: 'PAID', holdExpiresAt: null,
    });
    expect(result).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PAID' });
  });

  it('guest payment intent is refused once CONFIRMED', async () => {
    const prisma = {
      eventBooking: {
        findMany: jest.fn(async () => []),
        findUnique: jest.fn(async () => ({
          id: 'b1', guestEmail: 'jane@example.com', status: 'CONFIRMED',
          holdExpiresAt: null,
        })),
      },
    };
    const service = makeService(prisma, { createIntent: jest.fn() });
    await expect(service.guestPaymentIntent('b1', 'jane@example.com'))
      .rejects.toThrow(/no payment is due/);
  });
});

describe('adminBookings status filter', () => {
  it('filters PENDING_PAYMENT directly on the status column', async () => {
    const findMany = jest.fn(async (args: Rec) => (
      args.select
        ? []
        : [{
          id: 'b1', code: 'EO-EVT-0001', status: 'PENDING_PAYMENT',
          holdExpiresAt: new Date('2026-12-18T00:15:00Z'),
          event: { id: 'evt1', title: 'Tasting', startsAt: future() },
          tier: null,
        }]
    ));
    const prisma = {
      eventBooking: { findMany, count: jest.fn(async () => 1) },
    };
    const service = makeService(prisma);
    const q = { status: 'PENDING_PAYMENT', skip: 0, take: 20, page: 1, limit: 20 };
    const result = await service.adminBookings(q as never);
    const listCall = findMany.mock.calls.find((c) => !(c[0] as Rec).select)![0] as Rec;
    expect((listCall.where as Rec).status).toBe('PENDING_PAYMENT');
    expect(listCall.where as Rec).not.toHaveProperty('paymentStatus');
    const items = (result as { items: Rec[] }).items;
    expect(items[0]).toMatchObject({
      status: 'PENDING_PAYMENT',
      dbStatus: 'PENDING_PAYMENT',
      holdExpiresAt: '2026-12-18T00:15:00.000Z',
    });
  });
});
