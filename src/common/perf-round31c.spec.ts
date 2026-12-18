/**
 * Round-31C performance second pass (N+1 + cache invalidation):
 *  - events list presentation is ONE booked-seats groupBy for the
 *    page (was an aggregate per event plus one per tier);
 *  - waitlist promotion reuses running booked totals under the
 *    event lock (was 1-2 aggregates per candidate);
 *  - waitlist admin serialization batches positions/locations/
 *    bound tables (was 2-3 sequential queries per row);
 *  - enquiry add-on reference counts are one unnest aggregate
 *    (was a count per add-on);
 *  - review lists select only emitted fields (reservationCode is
 *    never fetched) and admin stats derive the published count;
 *  - public/restaurant is cached (30s) and every write path that
 *    changes it (restaurant-config, theme) invalidates it, with
 *    config writes also busting the menu (location timezone).
 */
import {
  PUBLIC_CACHE_INVALIDATE_KEY,
  PUBLIC_CACHE_KEY,
} from './cache/public-cache.decorator';
import { EventsCapacityService } from '../modules/events/events-capacity.service';
import { WaitlistContext } from '../modules/waitlist/waitlist-context';
import { EnquiriesCatalogueService } from '../modules/enquiries/enquiries-catalogue.service';
import { ReviewsService } from '../modules/reviews/reviews.service';
import {
  AdminRestaurantConfigController,
  PublicRestaurantController,
} from '../modules/restaurant-config/restaurant-config.controller';
import { AdminThemeController } from '../modules/theme/theme.controller';

type Rec = Record<string, unknown>;

describe('round31C events presentMany', () => {
  it('one groupBy for a page of events with tiers', async () => {
    const groupBy = jest.fn(async (_args: Rec) => [
      { eventId: 'e1', tierId: 't1', _sum: { quantity: 4 } },
      { eventId: 'e1', tierId: null, _sum: { quantity: 2 } },
      { eventId: 'e2', tierId: 't2', _sum: { quantity: 10 } },
    ]);
    const aggregate = jest.fn(async () => ({ _sum: { quantity: 0 } }));
    const service = new EventsCapacityService(
      { eventBooking: { groupBy, aggregate } } as never,
      {} as never,
      { error: jest.fn() } as never,
    );
    const events = [
      {
        id: 'e1', capacity: 10, status: 'PUBLISHED',
        tiers: [
          { id: 't1', capacity: 5 },
          { id: 't9', capacity: null },
        ],
      },
      {
        id: 'e2', capacity: 10, status: 'PUBLISHED',
        tiers: [{ id: 't2', capacity: 20 }],
      },
      { id: 'e3', capacity: 3, status: 'DRAFT', tiers: [] },
    ] as never[];
    const out = await service.presentMany(events) as unknown as Array<Rec & { tiers: Rec[] }>;
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(aggregate).not.toHaveBeenCalled();
    expect(out[0]).toMatchObject({ bookedQuantity: 6, seatsLeft: 4, isSoldOut: false });
    expect(out[0]!.tiers[0]).toMatchObject({ seatsLeft: 1 });
    // Null-capacity tier mirrors event seats left.
    expect(out[0]!.tiers[1]).toMatchObject({ seatsLeft: 4 });
    // Tier capacity above event capacity is capped by event left.
    expect(out[1]).toMatchObject({
      bookedQuantity: 10, seatsLeft: 0, isSoldOut: true, displayStatus: 'SOLD_OUT',
    });
    expect(out[1]!.tiers[0]).toMatchObject({ seatsLeft: 0 });
    expect(out[2]).toMatchObject({ bookedQuantity: 0, seatsLeft: 3 });
    const where = (groupBy.mock.calls[0]![0] as Rec).where as Rec;
    expect(where.eventId).toEqual({ in: ['e1', 'e2', 'e3'] });
  });
});

describe('round31C waitlist promotion running totals', () => {
  it('aggregates once, promotes in order until seats run out', async () => {
    const waiting = [1, 2, 3].map((n) => ({
      id: `b${n}`, code: `EO-EVT-${n}`, eventId: 'e1', tierId: 't1',
      quantity: 2, totalCents: 0, guestName: 'G', guestEmail: 'g@x.io',
      guestPhone: '+1', waitlistPosition: n, status: 'WAITLISTED',
    }));
    const groupBy = jest.fn(async (_args: Rec) => [
      { eventId: 'e1', tierId: 't1', _sum: { quantity: 1 } },
    ]);
    const aggregate = jest.fn(async () => ({ _sum: { quantity: 0 } }));
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const tx = {
      eventBooking: {
        findMany: jest.fn(async () => waiting),
        groupBy,
        aggregate,
        updateMany,
        findUniqueOrThrow: jest.fn(async ({ where }: { where: Rec }) => ({
          ...waiting.find((w) => w.id === where.id),
          status: 'CONFIRMED', waitlistPosition: null,
        })),
      },
    };
    const service = new EventsCapacityService(
      {} as never, {} as never, { error: jest.fn() } as never,
    );
    const event = {
      id: 'e1', status: 'PUBLISHED', capacity: 5,
      startsAt: new Date(Date.now() + 86_400_000),
      tiers: [{ id: 't1', capacity: 5 }],
    } as never;
    const promoted = await service.promoteWaitlist(tx as never, event);
    // 1 already booked + 2 + 2 = 5 (full); third party of 2 cannot fit.
    expect(promoted.map((b) => b.id)).toEqual(['b1', 'b2']);
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(aggregate).not.toHaveBeenCalled();
  });
});

describe('round31C waitlist serializeMany', () => {
  it('three batched queries for a page, positions/tables preserved', async () => {
    const now = new Date();
    const entry = (id: string, status: string, extra: Rec = {}) => ({
      id, status, guestName: 'G', guestPhone: '+1', partySize: 2,
      area: null, preferredWindow: null, occasion: null,
      allergyNote: null, smsConsent: false, locationId: 'loc1',
      joinedAt: now, notifiedAt: null, holdExpiresAt: null,
      claimedAt: null, seatedAt: null, ...extra,
    });
    const queryRaw = jest.fn(async () => [
      { id: 'w1', ahead: 0 },
      { id: 'w2', ahead: 1 },
    ]);
    const locationFindMany = jest.fn(async () => [
      { id: 'loc1', walkInWaitMinutes: 25 },
    ]);
    const outboxFindMany = jest.fn(async () => [
      // Latest event for w2 has no tableId: bound table is null even
      // though an older event named one (boundTable semantics).
      { aggregateId: 'w2', payload: { note: 'x' } },
      { aggregateId: 'w2', payload: { tableId: 'tb1', tableLabel: 'T1' } },
    ]);
    const context = new WaitlistContext({
      $queryRaw: queryRaw,
      location: { findMany: locationFindMany, findUnique: jest.fn() },
      outboxEvent: { findMany: outboxFindMany, findFirst: jest.fn() },
      waitlistEntry: { count: jest.fn() },
    } as never);
    const out = await context.serializeMany([
      entry('w1', 'WAITING'),
      entry('w2', 'NOTIFIED'),
      entry('w3', 'SEATED', { locationId: null }),
    ] as never[]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(locationFindMany).toHaveBeenCalledTimes(1);
    expect(outboxFindMany).toHaveBeenCalledTimes(1);
    expect(out[0]).toMatchObject({
      position: 1, estimatedWaitMinutes: { min: 20, max: 30 }, table: null,
    });
    expect(out[1]).toMatchObject({ position: 2, table: null });
    // Seated entries hold no queue position.
    expect(out[2]).toMatchObject({ position: null, estimatedWaitMinutes: null });
  });
});

describe('round31C enquiry add-on reference counts', () => {
  it('one unnest aggregate for the page', async () => {
    const queryRaw = jest.fn(async () => [{ slug: 'flowers', count: 3 }]);
    const count = jest.fn(async () => 99);
    const service = new EnquiriesCatalogueService({
      enquiryAddOn: {
        findMany: jest.fn(async () => [
          { id: 'a1', slug: 'flowers' },
          { id: 'a2', slug: 'cake' },
        ]),
        count: jest.fn(async () => 2),
      },
      enquiry: { count },
      $queryRaw: queryRaw,
    } as never);
    const out = await service.adminListEnquiryAddOns(
      { page: 1, limit: 20, skip: 0, take: 20 } as never,
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(count).not.toHaveBeenCalled();
    expect(out.items).toEqual([
      { id: 'a1', slug: 'flowers', referenceCount: 3 },
      { id: 'a2', slug: 'cake', referenceCount: 0 },
    ]);
  });
});

describe('round31C reviews projections + stats', () => {
  it('public/admin lists never fetch reservationCode; stats derive published', async () => {
    const findMany = jest.fn(async (_args: Rec) => []);
    const count = jest.fn(async () => 7);
    const service = new ReviewsService({
      review: {
        findMany,
        count,
        groupBy: jest.fn(async (args: Rec) => (
          (args.by as string[]).includes('status')
            ? [
                { status: 'PUBLISHED', _count: { _all: 7 } },
                { status: 'PENDING', _count: { _all: 2 } },
              ]
            : [{ rating: 5, _count: { _all: 7 } }]
        )),
      },
    } as never);
    const q = { page: 1, limit: 20, skip: 0, take: 20 };
    await service.publicList(q as never);
    await service.adminList(q as never);
    for (const call of findMany.mock.calls) {
      const select = (call[0] as Rec).select as Rec;
      expect(select).toBeDefined();
      expect(select.reservationCode).toBeUndefined();
    }
    const stats = await service.adminStats();
    expect(stats.totalPublished).toBe(7);
    expect(stats.byStatus).toEqual({ PUBLISHED: 7, PENDING: 2 });
    // replied + pinned only: no separate published recount.
    expect(count).toHaveBeenCalledTimes(2 + 2);
  });
});

describe('round31C public restaurant cache wiring', () => {
  it('cached 30s; config and theme writes invalidate it', () => {
    const cacheMeta = Reflect.getMetadata(
      PUBLIC_CACHE_KEY,
      PublicRestaurantController.prototype.getRestaurant,
    ) as Rec;
    expect(cacheMeta).toEqual({ namespace: 'restaurant', maxTtlSeconds: 30 });
    expect(
      Reflect.getMetadata(PUBLIC_CACHE_INVALIDATE_KEY, AdminRestaurantConfigController),
    ).toEqual(['restaurant', 'menu']);
    expect(
      Reflect.getMetadata(PUBLIC_CACHE_INVALIDATE_KEY, AdminThemeController),
    ).toEqual(['theme', 'restaurant']);
  });
});
