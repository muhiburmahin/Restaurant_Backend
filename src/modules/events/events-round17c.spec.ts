/** Round 17C adversarial: promotion guards, capacity growth, event cancel. */
import { EventsService } from './events.service';
import { bookEventSchema } from './events.validation';

type Rec = Record<string, unknown>;
const future = () => new Date(Date.now() + 7 * 24 * 3600_000);
const guest = {
  guestName: 'Jane Doe', guestEmail: 'jane@example.com',
  guestPhone: '+12125550123', quantity: 2,
};

describe('event booking validation', () => {
  it('blank guest name and blank tierId are rejected, not silently defaulted', () => {
    expect(bookEventSchema.safeParse({ ...guest, guestName: '   ' }).success).toBe(false);
    expect(bookEventSchema.safeParse({ ...guest, guestName: '' }).success).toBe(false);
    expect(bookEventSchema.safeParse({ ...guest, tierId: '' }).success).toBe(false);
  });
});

describe('waitlist promotion never promotes into a cancelled event', () => {
  it('cancelBooking on a CANCELLED event promotes nobody', async () => {
    const booking = {
      id: 'b1', code: 'EO-EVT-0001', eventId: 'evt1', status: 'CONFIRMED',
      paymentStatus: 'UNPAID', totalCents: 0, guestEmail: 'jane@example.com',
      guestPhone: '+12125550123', guestName: 'Jane',
    };
    const candidate = {
      id: 'b2', code: 'EO-EVT-0002', eventId: 'evt1', tierId: null, quantity: 2,
      totalCents: 0, guestEmail: 'wait@example.com', guestPhone: '+12125550124',
      guestName: 'Wait', waitlistPosition: 1,
    };
    const updateMany = jest.fn(async (_args: Rec) => ({ count: 1 }));
    const tx = {
      $queryRaw: jest.fn(async () => []),
      eventBooking: {
        findUnique: jest.fn(async () => booking),
        findUniqueOrThrow: jest.fn(async () => ({ ...booking, status: 'CANCELLED' })),
        findMany: jest.fn(async () => [candidate]),
        aggregate: jest.fn(async () => ({ _sum: { quantity: 0 } })),
        groupBy: jest.fn(async () => ([])),
        updateMany,
      },
      event: {
        findUnique: jest.fn(async () => ({
          id: 'evt1', status: 'CANCELLED', capacity: 10, startsAt: future(), tiers: [],
        })),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      eventBooking: { findMany: jest.fn(async () => []) },
      outboxEvent: { create: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const service = new EventsService(prisma as never, {} as never);
    const out = await service.adminCancelBooking('b1', 'admin1');
    expect(out.promotedFromWaitlist).toEqual([]);
    // only the cancel updateMany, no promotion updateMany for b2
    const promotedWrites = updateMany.mock.calls.filter(
      (c) => ((c[0] as Rec).where as Rec)?.id === 'b2',
    );
    expect(promotedWrites).toHaveLength(0);
  });
});

describe('adminUpdate capacity increase promotes the waitlist', () => {
  it('growing capacity seats waitlisted guests without waiting for a cancel', async () => {
    const event = {
      id: 'evt1', slug: 'tasting', title: 'Tasting', status: 'PUBLISHED',
      startsAt: future(), endsAt: null, capacity: 2, isFree: true, deletedAt: null,
    };
    const candidate = {
      id: 'b2', code: 'EO-RSVP-0002', eventId: 'evt1', tierId: null, quantity: 2,
      totalCents: 0, guestEmail: 'wait@example.com', guestPhone: '+12125550124',
      guestName: 'Wait', waitlistPosition: 1,
    };
    const updateMany = jest.fn(async (_args: Rec) => ({ count: 1 }));
    const tx = {
      $queryRaw: jest.fn(async () => []),
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: 2 } })),
        groupBy: jest.fn(async () => ([{ eventId: 'evt1', tierId: 't1', _sum: { quantity: 2 } }])),
        findMany: jest.fn(async () => [candidate]),
        updateMany,
        findUniqueOrThrow: jest.fn(async () => ({ ...candidate, status: 'CONFIRMED', waitlistPosition: null })),
      },
      event: {
        update: jest.fn(async ({ data }: { data: Rec }) => ({ ...event, ...data, tiers: [] })),
        findUnique: jest.fn(async () => ({ ...event, capacity: 10, tiers: [] })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
      outboxEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      event: { findFirst: jest.fn(async () => event), findUnique: jest.fn(async () => null) },
      eventBooking: {
        findMany: jest.fn(async () => []),
        aggregate: jest.fn(async () => ({ _sum: { quantity: 2 } })),
        groupBy: jest.fn(async () => ([{ eventId: 'evt1', tierId: 't1', _sum: { quantity: 2 } }])),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const service = new EventsService(prisma as never, {} as never);
    await service.adminUpdate('evt1', { capacity: 10 } as never, 'admin1');
    const promotedWrites = updateMany.mock.calls.filter(
      (c) => ((c[0] as Rec).where as Rec)?.id === 'b2',
    );
    expect(promotedWrites).toHaveLength(1);
    expect(((promotedWrites[0]![0] as Rec).data as Rec).status).toBe('CONFIRMED');
  });
});

describe('adminUpdate to CANCELLED cascades to bookings', () => {
  it('active bookings are cancelled and notified, waitlist cleared', async () => {
    const event = {
      id: 'evt1', slug: 'tasting', title: 'Tasting', status: 'PUBLISHED',
      startsAt: future(), endsAt: null, capacity: 10, isFree: true, deletedAt: null,
    };
    const active = [
      { id: 'b1', code: 'EO-RSVP-0001', status: 'CONFIRMED', paymentStatus: 'UNPAID', totalCents: 0, guestEmail: 'a@example.com', guestPhone: '+12125550123', guestName: 'A' },
      { id: 'b2', code: 'EO-RSVP-0002', status: 'WAITLISTED', paymentStatus: 'UNPAID', totalCents: 0, guestEmail: 'b@example.com', guestPhone: '+12125550124', guestName: 'B' },
    ];
    const updateMany = jest.fn(async (_args: Rec) => ({ count: 2 }));
    const outboxCreate = jest.fn(async (_args: Rec) => ({}));
    const tx = {
      $queryRaw: jest.fn(async () => []),
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: 2 } })),
        groupBy: jest.fn(async () => ([{ eventId: 'evt1', tierId: 't1', _sum: { quantity: 2 } }])),
        findMany: jest.fn(async () => active),
        updateMany,
        findUniqueOrThrow: jest.fn(async () => active[0]),
      },
      event: {
        update: jest.fn(async ({ data }: { data: Rec }) => ({ ...event, ...data, tiers: [] })),
        findUnique: jest.fn(async () => ({ ...event, status: 'CANCELLED', tiers: [] })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
      outboxEvent: { create: outboxCreate },
    };
    const prisma = {
      event: { findFirst: jest.fn(async () => event), findUnique: jest.fn(async () => null) },
      eventBooking: {
        findMany: jest.fn(async () => []),
        aggregate: jest.fn(async () => ({ _sum: { quantity: 2 } })),
        groupBy: jest.fn(async () => ([{ eventId: 'evt1', tierId: 't1', _sum: { quantity: 2 } }])),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      payment: { findFirst: jest.fn(async () => null) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const service = new EventsService(prisma as never, {} as never);
    await service.adminUpdate('evt1', { status: 'CANCELLED' } as never, 'admin1');
    expect(updateMany).toHaveBeenCalled();
    const cancelWrite = updateMany.mock.calls.find(
      (c) => ((c[0] as Rec).data as Rec)?.status === 'CANCELLED',
    );
    expect(cancelWrite).toBeDefined();
    const notified = outboxCreate.mock.calls.filter(
      (c) => ((c[0] as Rec).data as Rec)?.eventType === 'event.booking.cancelled',
    );
    expect(notified).toHaveLength(2);
  });

  it('adminDelete is refused while active bookings exist', async () => {
    const event = { id: 'evt1', title: 'Tasting', status: 'PUBLISHED', deletedAt: null };
    const eventUpdate = jest.fn(async () => ({}));
    const tx = {
      $queryRaw: jest.fn(async () => []),
      eventBooking: { count: jest.fn(async () => 3) },
      event: { update: eventUpdate },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      event: { findFirst: jest.fn(async () => event) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const service = new EventsService(prisma as never, {} as never);
    await expect(service.adminDelete('evt1', 'admin1')).rejects.toThrow(/booking/i);
    expect(eventUpdate).not.toHaveBeenCalled();
  });
});

describe('adminUpdateTier capacity growth promotes the waitlist', () => {
  it('growing a tier seats its waitlisted guests', async () => {
    const candidate = {
      id: 'b2', code: 'EO-EVT-0002', eventId: 'evt1', tierId: 't1', quantity: 2,
      totalCents: 0, guestEmail: 'wait@example.com', guestPhone: '+12125550124',
      guestName: 'Wait', waitlistPosition: 1,
    };
    const updateMany = jest.fn(async (_args: Rec) => ({ count: 1 }));
    const tx = {
      $queryRaw: jest.fn(async () => []),
      eventTier: {
        update: jest.fn(async ({ data }: { data: Rec }) => ({
          id: 't1', eventId: 'evt1', priceCents: 0, capacity: 2, ...data,
        })),
      },
      event: {
        findUnique: jest.fn(async () => ({
          id: 'evt1', status: 'PUBLISHED', capacity: 10, startsAt: future(),
          tiers: [{ id: 't1', capacity: 10 }],
        })),
      },
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: 2 } })),
        groupBy: jest.fn(async () => ([{ eventId: 'evt1', tierId: 't1', _sum: { quantity: 2 } }])),
        findMany: jest.fn(async () => [candidate]),
        updateMany,
        findUniqueOrThrow: jest.fn(async () => ({ ...candidate, status: 'CONFIRMED', waitlistPosition: null })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
      outboxEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      eventTier: {
        findUnique: jest.fn(async () => ({
          id: 't1', eventId: 'evt1', capacity: 2, priceCents: 0, isActive: true,
        })),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const service = new EventsService(prisma as never, {} as never);
    await service.adminUpdateTier('t1', { capacity: 10 } as never, 'admin1');
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(((updateMany.mock.calls[0]![0] as Rec).data as Rec).status).toBe('CONFIRMED');
  });
});
