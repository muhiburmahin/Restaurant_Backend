/**
 * Round-5 API-contract fixes (former test.todo gaps in
 * api-contract-round3.spec.ts): public loyalty rules, review helpful
 * votes with dedupe, public-menu server-side filters + quick-view,
 * dashboard time-series + alerts, and status-count facets on the
 * admin orders/reservations/menu-items lists. No DB, no HTTP server:
 * services run against in-memory Prisma fakes.
 */
import { createHmac } from 'crypto';
import { LoyaltyService } from '../loyalty/loyalty.service';
import {
  ReviewsService, hashVoterIp, helpfulVoterKey,
} from '../reviews/reviews.service';
import {
  MenuService, buildPublicMenuItemWhere, parsePublicMenuFilters,
} from '../menu/menu.service';
import {
  buildDashboardAlerts, buildDashboardTimeSeries,
  sanitizeLargePartyThreshold,
} from '../dashboard/dashboard.service';
import { OrdersService } from '../orders/orders.service';
import { ReservationsService } from '../reservations/reservations.service';
import { statusCountFacet } from '../../common/dto/pagination.dto';
import { PublicMenuQueryDto } from '../menu/dto';
import { createAppValidationPipe } from '../../common/pipes/validation.pipe';

// ------------------------------------------------------------- loyalty
describe('GET public/loyalty/rules (guest rules)', () => {
  it('returns sanitized defaults with the tier ladder, no member data', async () => {
    const prisma = {
      siteSetting: { findUnique: jest.fn(async () => null) },
    };
    const service = new LoyaltyService(prisma as never);
    await expect(service.publicRules()).resolves.toEqual({
      earnPointsPerDollar: 1,
      redeemPoints: 500,
      redeemValueCents: 2500,
      welcomePoints: 100,
      birthdayPoints: 100,
      tiers: [
        { name: 'MEMBER', minLifetimePoints: 0 },
        { name: 'REGULAR', minLifetimePoints: 1000 },
        { name: 'VIP', minLifetimePoints: 5000 },
      ],
    });
  });

  it('reflects admin config, sorts tiers, and drops invalid values', async () => {
    const prisma = {
      siteSetting: {
        findUnique: jest.fn(async () => ({
          value: {
            earnPointsPerDollar: 2,
            redeemPoints: -5, // invalid: falls back to the default
            tiers: [
              { name: 'VIP', minLifetimePoints: 4000 },
              { name: 'MEMBER', minLifetimePoints: 0 },
            ],
          },
        })),
      },
    };
    const service = new LoyaltyService(prisma as never);
    const rules = await service.publicRules();
    expect(rules.earnPointsPerDollar).toBe(2);
    expect(rules.redeemPoints).toBe(500);
    expect(rules.tiers.map((t) => t.name)).toEqual(['MEMBER', 'VIP']);
  });
});

// -------------------------------------------------------------- reviews
const TEST_SECRET = 'round5-test-secret-at-least-32-chars-long';

function accessToken(userId: string): string {
  const b64 = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const payload = b64({
    sub: userId, type: 'access',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const signature = createHmac('sha256', TEST_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `Bearer ${header}.${payload}.${signature}`;
}

function makeReviewsPrisma() {
  const review = {
    id: 'rev1', userId: 'author1', status: 'PUBLISHED',
    deletedAt: null as Date | null, helpfulCount: 3,
  };
  const votes = new Map<string, { reviewId: string; voterKey: string }>();
  const tx = {
    $queryRaw: jest.fn(async () => []),
    review: {
      findFirst: jest.fn(async () =>
        review.status === 'PUBLISHED' && !review.deletedAt ? { ...review } : null,
      ),
      update: jest.fn(async () => {
        review.helpfulCount += 1;
        return { helpfulCount: review.helpfulCount };
      }),
    },
    reviewHelpfulVote: {
      findUnique: jest.fn(
        async ({ where }: { where: { reviewId_voterKey: { reviewId: string; voterKey: string } } }) =>
          votes.get(
            `${where.reviewId_voterKey.reviewId}:${where.reviewId_voterKey.voterKey}`,
          ) ?? null,
      ),
      create: jest.fn(
        async ({ data }: { data: { reviewId: string; voterKey: string } }) => {
          votes.set(`${data.reviewId}:${data.voterKey}`, data);
          return data;
        },
      ),
    },
  };
  const prisma = {
    $transaction: jest.fn(
      async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    ),
    review: tx.review,
    user: {
      findFirst: jest.fn(async () => ({
        status: 'ACTIVE', suspendedAt: null,
        deletedAt: null, passwordChangedAt: null,
      })),
    },
  };
  const config = { get: jest.fn(() => TEST_SECRET) };
  return {
    review, votes, tx,
    service: new ReviewsService(prisma as never, config as never),
  };
}

describe('POST public/reviews/:id/helpful (dedupe per user/IP-hash)', () => {
  it('guest vote increments once; same IP repeats idempotently', async () => {
    const { service, votes } = makeReviewsPrisma();
    await expect(
      service.markHelpful('rev1', { ipAddress: '203.0.113.9' }),
    ).resolves.toEqual({ id: 'rev1', helpfulCount: 4, alreadyVoted: false });
    await expect(
      service.markHelpful('rev1', { ipAddress: '203.0.113.9' }),
    ).resolves.toEqual({ id: 'rev1', helpfulCount: 4, alreadyVoted: true });
    // A different guest IP is a different voter.
    await expect(
      service.markHelpful('rev1', { ipAddress: '203.0.113.10' }),
    ).resolves.toEqual({ id: 'rev1', helpfulCount: 5, alreadyVoted: false });
    expect(votes.size).toBe(2);
    // Raw IPs are never stored in the voter key.
    for (const key of votes.keys()) expect(key).not.toContain('203.0.113');
  });

  it('signed-in voter dedupes by account across IPs; distinct accounts share an IP', async () => {
    const { service } = makeReviewsPrisma();
    const auth = accessToken('user-a');
    await expect(
      service.markHelpful('rev1', { authorization: auth, ipAddress: '198.51.100.1' }),
    ).resolves.toMatchObject({ helpfulCount: 4, alreadyVoted: false });
    await expect(
      service.markHelpful('rev1', { authorization: auth, ipAddress: '198.51.100.2' }),
    ).resolves.toMatchObject({ helpfulCount: 4, alreadyVoted: true });
    await expect(
      service.markHelpful('rev1', {
        authorization: accessToken('user-b'), ipAddress: '198.51.100.1',
      }),
    ).resolves.toMatchObject({ helpfulCount: 5, alreadyVoted: false });
  });

  it('unpublished reviews 404 and authors cannot vote for themselves', async () => {
    const { service, review } = makeReviewsPrisma();
    await expect(
      service.markHelpful('rev1', { authorization: accessToken('author1') }),
    ).rejects.toThrow(/own review/);
    review.status = 'PENDING';
    await expect(
      service.markHelpful('rev1', { ipAddress: '203.0.113.9' }),
    ).rejects.toThrow(/not found/i);
  });

  it('IP hashing is deterministic, keyed and opaque', () => {
    const a = hashVoterIp('203.0.113.9', TEST_SECRET);
    expect(a).toBe(hashVoterIp('203.0.113.9', TEST_SECRET));
    expect(a).not.toContain('203.0.113.9');
    expect(a).not.toBe(hashVoterIp('203.0.113.9', 'another-secret'));
    expect(helpfulVoterKey('u1', a)).toBe('user:u1');
    expect(helpfulVoterKey(null, a)).toBe(`ip:${a}`);
  });
});

// ----------------------------------------------------------------- menu
describe('public menu server-side filters', () => {
  it('parses comma/repeated codes and normalises gluten-free', () => {
    expect(
      parsePublicMenuFilters({
        search: '  salmon ',
        dietary: ['vegan,gluten-free', 'SPICY'],
        excludeAllergens: 'nuts, shellfish',
        signature: 'true',
      }),
    ).toEqual({
      search: 'salmon',
      dietary: ['VEGAN', 'GLUTEN_FREE', 'SPICY'],
      excludeAllergens: ['NUTS', 'SHELLFISH'],
      signature: true,
    });
    expect(parsePublicMenuFilters({}).signature).toBeNull();
    expect(parsePublicMenuFilters({ signature: 'false' }).signature).toBe(false);
  });

  it('query DTO survives the global validation pipe (whitelist)', async () => {
    const pipe = createAppValidationPipe();
    const out = await pipe.transform(
      {
        search: 'salmon', dietary: ['VEGAN', 'GLUTEN_FREE'],
        excludeAllergens: 'NUTS', signature: 'true',
      },
      { type: 'query', metatype: PublicMenuQueryDto, data: '' },
    ) as PublicMenuQueryDto;
    expect(out.search).toBe('salmon');
    expect(out.dietary).toEqual(['VEGAN', 'GLUTEN_FREE']);
    expect(out.excludeAllergens).toBe('NUTS');
    expect(out.signature).toBe('true');
    await expect(pipe.transform(
      { bogus: 'x' },
      { type: 'query', metatype: PublicMenuQueryDto, data: '' },
    )).rejects.toThrow(/Validation failed/);
  });

  it('invalid codes are exact-field 400s, never silently ignored', () => {
    expect(() => parsePublicMenuFilters({ dietary: 'KETO' }))
      .toThrow(/dietary "KETO" is not valid/);
    expect(() => parsePublicMenuFilters({ excludeAllergens: 'PEANUTS' }))
      .toThrow(/excludeAllergens "PEANUTS" is not valid/);
    expect(() => parsePublicMenuFilters({ signature: 'yes' }))
      .toThrow(/signature must be true or false/);
  });

  it('where checks dietary/allergen in BOTH array and link tables', () => {
    const where = buildPublicMenuItemWhere({
      search: 'oak',
      dietary: ['VEGAN'],
      excludeAllergens: ['NUTS'],
      signature: true,
    }) as { AND: Array<Record<string, unknown>> };
    const and = JSON.stringify(where.AND);
    expect(and).toContain('"dietaryTags":{"has":"VEGAN"}');
    expect(and).toContain('"itemDietaryTags"');
    expect(and).toContain('"NOT":{"allergens":{"hasSome":["NUTS"]}}');
    expect(and).toContain('"itemAllergens":{"none"');
    expect(and).toContain('"isSignature":true');
    expect(and).toContain('"badges":{"has":"SIGNATURE"}');
    expect(and).toContain('"ingredients"');
    // Unfiltered menu keeps the plain live/sold-out scope.
    expect(
      buildPublicMenuItemWhere({
        search: null, dietary: [], excludeAllergens: [], signature: null,
      }),
    ).toEqual({ deletedAt: null, status: { in: ['LIVE', 'SOLD_OUT'] } });
  });

  const itemRow = {
    id: 'item1', slug: 'oak-fired-steak', name: 'Oak-fired steak',
    description: null, ingredients: 'beef', priceCents: 4200,
    imageUrl: null, imageAlt: null, imageCredit: null, status: 'LIVE',
    dietaryTags: [], allergens: [], badges: ['SIGNATURE'], isSignature: true,
    orderableFor: ['PICKUP'], dineInOnly: false, prepMinutes: 20,
    spiceLevels: [], availableDays: [], availableFrom: null,
    availableTo: null, sortOrder: 1, categoryId: 'cat1', menuSectionId: null,
    variants: [], modifierGroups: [], itemModifierGroups: [],
    itemAllergens: [], itemDietaryTags: [], availabilitySchedules: [],
  };

  it('getPublicMenu applies filters server-side and echoes them', async () => {
    const prisma = {
      location: { findFirst: jest.fn(async () => ({ timezone: 'America/New_York' })) },
      menu: { findMany: jest.fn(async () => []) },
      menuCategory: {
        findMany: jest.fn(async () => [{
          id: 'cat1', slug: 'steaks', name: 'Steaks', description: null,
          sortOrder: 1, menuSectionId: null,
        }]),
      },
      menuItem: { findMany: jest.fn(async () => [itemRow]) },
    };
    const service = new MenuService(prisma as never);
    const result = await service.getPublicMenu(
      { signature: 'true', excludeAllergens: 'NUTS' },
      new Date('2026-12-17T23:00:00Z'),
    );
    expect(result.filters).toEqual({
      search: null, dietary: [], excludeAllergens: ['NUTS'], signature: true,
    });
    expect(result.totalItems).toBe(1);
    const where = (prisma.menuItem.findMany.mock.calls[0] as unknown[])[0] as {
      where: { AND: unknown[] };
    };
    expect(JSON.stringify(where.where.AND)).toContain('NUTS');
  });

  it('quick-view returns the public projection + category; hidden category 404s', async () => {
    const category = {
      id: 'cat1', slug: 'steaks', name: 'Steaks', isActive: true, deletedAt: null,
    };
    const prisma = {
      location: { findFirst: jest.fn(async () => ({ timezone: 'America/New_York' })) },
      menuItem: {
        findFirst: jest.fn(async () => ({ ...itemRow, category, menuSection: null })),
      },
    };
    const service = new MenuService(prisma as never);
    const result = await service.getPublicMenuItem(
      'oak-fired-steak', new Date('2026-12-17T23:00:00Z'),
    );
    expect(result.item.slug).toBe('oak-fired-steak');
    expect(result.item.category).toEqual({ id: 'cat1', slug: 'steaks', name: 'Steaks' });
    expect(result.item.menuSection).toBeNull();
    expect(result.item.availableNow).toBe(true);
    // Slug-or-id lookup, live/sold-out only.
    const args = (prisma.menuItem.findFirst.mock.calls[0] as unknown[])[0] as {
      where: Record<string, unknown>;
    };
    expect(JSON.stringify(args.where)).toContain('oak-fired-steak');

    category.isActive = false;
    await expect(service.getPublicMenuItem('oak-fired-steak'))
      .rejects.toThrow(/not found/i);
  });

  it('admin menu-items list carries zero-filled statusCounts facet', async () => {
    const prisma = {
      menuItem: {
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
        groupBy: jest.fn(async () => [
          { status: 'LIVE', _count: { _all: 3 } },
          { status: 'SOLD_OUT', _count: { _all: 1 } },
        ]),
      },
    };
    const service = new MenuService(prisma as never);
    const result = await service.listItems({
      page: 1, limit: 20, skip: 0, take: 20,
      categoryId: 'cat1', status: 'LIVE',
    } as never);
    expect(result.statusCounts).toEqual({
      LIVE: 3, SOLD_OUT: 1, HIDDEN: 0, ARCHIVED: 0,
    });
    // Facet scope keeps category, drops the status filter itself.
    const facetArgs = (prisma.menuItem.groupBy.mock.calls[0] as unknown[])[0] as {
      where: Record<string, unknown>;
    };
    expect(facetArgs.where.categoryId).toBe('cat1');
    expect(facetArgs.where.status).toBeUndefined();
  });
});

// ------------------------------------------------------------- dashboard
describe('dashboard time-series + alerts', () => {
  it('zero-fills every local date and omits money without financials', () => {
    const range = { localFrom: '2026-12-15', localToExclusive: '2026-12-18' };
    const series = buildDashboardTimeSeries(
      range,
      [{
        day: new Date('2026-12-16T00:00:00Z'),
        orders: 5n, recognized: 4n, total: 12345n,
      }],
      [{
        day: new Date('2026-12-16T00:00:00Z'),
        reservations: 3n, covers: 9n,
      }],
      false,
    );
    expect(series.map((d) => d.date)).toEqual([
      '2026-12-15', '2026-12-16', '2026-12-17',
    ]);
    expect(series[0]).toEqual({
      date: '2026-12-15', orders: 0, recognizedOrders: 0,
      reservations: 0, coversBooked: 0,
    });
    expect(series[1]).toMatchObject({
      orders: 5, recognizedOrders: 4, reservations: 3, coversBooked: 9,
    });
    expect(series[1]?.totalChargedCents).toBeUndefined();

    const withMoney = buildDashboardTimeSeries(range, [{
      day: new Date('2026-12-16T00:00:00Z'),
      orders: 5n, recognized: 4n, total: 12345n,
    }], [], true);
    expect(withMoney[1]?.totalChargedCents).toBe(12345);
    expect(withMoney[0]?.totalChargedCents).toBe(0);
  });

  it('alerts flag large parties and allergy notes, one entry per booking/order', () => {
    const alerts = buildDashboardAlerts(
      [
        {
          id: 'r1', code: 'EO-RES-1', guestName: 'Alex', partySize: 8,
          startsAt: new Date('2026-12-18T23:00:00Z'), status: 'CONFIRMED',
          allergyNote: 'Peanut allergy',
        },
        {
          id: 'r2', code: 'EO-RES-2', guestName: 'Sam', partySize: 2,
          startsAt: new Date('2026-12-18T22:00:00Z'), status: 'CONFIRMED',
          allergyNote: null,
        },
        {
          id: 'r3', code: 'EO-RES-3', guestName: 'Jo', partySize: 6,
          startsAt: new Date('2026-12-19T00:00:00Z'), status: 'PENDING',
          allergyNote: '   ',
        },
      ],
      [{
        id: 'o1', code: 'EO-ORD-1', guestName: 'Kim',
        placedAt: new Date('2026-12-18T21:00:00Z'), status: 'PREPARING',
        allergyNote: 'No shellfish',
      }],
      6,
    );
    expect(alerts).toHaveLength(3); // r2 (small, no note) excluded
    expect(alerts[0]).toMatchObject({ type: 'ORDER', flags: ['ALLERGY'], severity: 'high' });
    expect(alerts[1]).toMatchObject({
      type: 'RESERVATION', flags: ['LARGE_PARTY', 'ALLERGY'], partySize: 8,
    });
    expect(alerts[2]).toMatchObject({ flags: ['LARGE_PARTY'], severity: 'medium' });
    expect(JSON.stringify(alerts)).not.toContain('guestPhone');
  });

  it('large-party threshold sanitizes to the policy default', () => {
    expect(sanitizeLargePartyThreshold(8)).toBe(8);
    expect(sanitizeLargePartyThreshold(0)).toBe(6);
    expect(sanitizeLargePartyThreshold(undefined)).toBe(6);
    expect(sanitizeLargePartyThreshold('8')).toBe(6);
  });
});

// ---------------------------------------------------------------- facets
describe('status-count facets (admin orders/reservations)', () => {
  it('statusCountFacet zero-fills the whole catalogue', () => {
    expect(statusCountFacet(['NEW', 'READY'] as const, [
      { status: 'NEW', _count: { _all: 2 } },
    ])).toEqual({ NEW: 2, READY: 0 });
  });

  it('admin orders list facet ignores status, keeps type/search', async () => {
    const prisma = {
      $transaction: jest.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
      order: {
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
        groupBy: jest.fn(async () => [
          { status: 'NEW', _count: { _all: 4 } },
          { status: 'READY', _count: { _all: 1 } },
        ]),
      },
    };
    const service = new OrdersService(
      prisma as never, {} as never, { get: () => undefined } as never,
    );
    const result = await service.list({
      page: 1, limit: 20, skip: 0, take: 20,
      status: 'NEW', type: 'PICKUP', search: 'alex',
    } as never);
    expect(result.statusCounts).toEqual({
      NEW: 4, ACCEPTED: 0, PREPARING: 0, READY: 1,
      OUT_FOR_DELIVERY: 0, DELIVERED: 0, COLLECTED: 0, CANCELLED: 0,
    });
    const facetArgs = (prisma.order.groupBy.mock.calls[0] as unknown[])[0] as {
      where: Record<string, unknown>;
    };
    expect(facetArgs.where.status).toBeUndefined();
    expect(facetArgs.where.type).toBe('PICKUP');
    expect(facetArgs.where.OR).toBeDefined();
  });

  it('admin reservations list facet includes coversByStatus', async () => {
    const prisma = {
      $transaction: jest.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
      reservation: {
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
        groupBy: jest.fn(async () => [
          { status: 'CONFIRMED', _count: { _all: 3 }, _sum: { partySize: 11 } },
          { status: 'SEATED', _count: { _all: 1 }, _sum: { partySize: 2 } },
        ]),
      },
    };
    const service = new ReservationsService(prisma as never, {} as never);
    (service as unknown as { loadContext: () => Promise<unknown> }).loadContext =
      async () => ({ location: { id: 'loc1' }, areas: [] });
    const result = await service.list({
      page: 1, limit: 20, skip: 0, take: 20,
      status: 'CONFIRMED', date: '2026-12-19',
    } as never);
    expect(result.statusCounts).toEqual({
      PENDING: 0, CONFIRMED: 3, SEATED: 1,
      COMPLETED: 0, CANCELLED: 0, NO_SHOW: 0,
    });
    expect(result.coversByStatus.CONFIRMED).toBe(11);
    expect(result.coversByStatus.PENDING).toBe(0);
    const facetArgs = (prisma.reservation.groupBy.mock.calls[0] as unknown[])[0] as {
      where: Record<string, unknown>;
    };
    expect(facetArgs.where.status).toBeUndefined();
    expect(facetArgs.where.date).toBeDefined();
  });
});
