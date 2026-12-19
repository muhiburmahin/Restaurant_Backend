/**
 * Round-16 dashboard/reports correctness against a REAL PostgreSQL
 * database with known orders/reservations: revenue, covers, gift-card
 * liability and daily time-series sums must match manual calculation.
 *
 * Opt-in and explicit — it TRUNCATES the tables it seeds, so it only
 * runs on a scratch database when BOTH are set:
 *   TEST_DATABASE_URL=postgresql://…/scratch
 *   R16_SCRATCH_DB=1
 *   npx prisma migrate deploy   (against that scratch DB first)
 *   npx jest --config test/jest-e2e.json --runInBand dashboard-reports-round16
 *
 * Range under test: custom 2026-03-07..2026-03-09 America/New_York,
 * spanning the spring-forward DST jump, with rows on both range
 * boundaries, evening rows (the round-16 day-bucketing defect shifted
 * those into the next local day), cancelled/unpaid rows, refunds
 * issued inside/outside the period, and every gift-card status.
 */
import { PrismaClient } from '@prisma/client';
import { DashboardService } from '../src/modules/dashboard/dashboard.service';
import { ReportsService } from '../src/modules/reports/reports.service';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const enabled = Boolean(TEST_DATABASE_URL && process.env.R16_SCRATCH_DB === '1');
const describeE2e = enabled ? describe : describe.skip;
if (!enabled) {
  console.warn(
    '[e2e] dashboard-reports-round16 SKIPPED — set TEST_DATABASE_URL to a ' +
      'migrated SCRATCH database and R16_SCRATCH_DB=1 to run it (it truncates).',
  );
}

const Q = { range: 'custom', from: '2026-03-07', to: '2026-03-09' };
const ACTOR = { permissions: ['reports.read', 'customers.read'] };

// code, placedAt(UTC), type, status, paymentStatus,
// subtotal, discount, tax, delivery, tip, giftApplied, pointsValue, total, commissionable
const ORDERS = [
  ['A1', '2026-03-07T05:00:00Z', 'PICKUP', 'COLLECTED', 'PAY_AT_PICKUP', 10000, 1000, 800, 0, 1500, 2000, 500, 8800, 6500], // Mar7 00:00 EST, start incl.
  ['A2', '2026-03-08T04:30:00Z', 'DELIVERY', 'NEW', 'PAID', 20000, 0, 1775, 500, 2000, 0, 0, 24275, 20000], // Mar7 23:30 EST (evening)
  ['A3', '2026-03-08T06:30:00Z', 'PICKUP', 'READY', 'UNPAID', 5000, 0, 444, 0, 0, 0, 0, 5444, 5000], // unrecognized
  ['A4', '2026-03-08T07:30:00Z', 'DELIVERY', 'DELIVERED', 'PAID', 30000, 3000, 2396, 0, 0, 5000, 1000, 23396, 21000], // Mar8 03:30 EDT
  ['A5', '2026-03-09T03:59:00Z', 'PICKUP', 'COLLECTED', 'FAILED', 4000, 0, 355, 0, 400, 0, 0, 4755, 4000], // Mar8 23:59 EDT
  ['A6', '2026-03-09T16:00:00Z', 'DELIVERY', 'ACCEPTED', 'PARTIALLY_REFUNDED', 12000, 0, 1065, 500, 1000, 0, 0, 14565, 12000],
  ['A7', '2026-03-09T22:00:00Z', 'PICKUP', 'NEW', 'REFUNDED', 8000, 0, 710, 0, 0, 0, 0, 8710, 8000], // Mar9 18:00 EDT
  ['A8', '2026-03-09T23:00:00Z', 'DELIVERY', 'CANCELLED', 'PAID', 99999, 0, 0, 0, 0, 0, 0, 99999, 99999], // excluded
  ['A9', '2026-03-10T00:00:00Z', 'PICKUP', 'NEW', 'UNPAID', 7000, 0, 621, 0, 0, 0, 0, 7621, 7000], // Mar9 20:00 EDT, unrecognized
  ['A10', '2026-03-10T04:00:00Z', 'PICKUP', 'DELIVERED', 'PAID', 11111, 0, 0, 0, 0, 0, 0, 11111, 11111], // end excl.
  ['A11', '2026-03-07T04:59:59Z', 'PICKUP', 'DELIVERED', 'PAID', 22222, 0, 0, 0, 0, 0, 0, 22222, 22222], // previous period
] as const;

// Manual expectations over recognized in-range orders A1 A2 A4 A5 A6 A7.
const MANUAL = {
  recognized: 6,
  nonCancelled: 8,
  subtotal: 84000, discount: 4000, tax: 7101, delivery: 1000, tip: 4900,
  giftApplied: 7000, pointsValue: 1500, total: 84501, commissionable: 71500,
  refundsNetted: 500 + 2000 + 8710, refundsIssued: 500 + 1111 + 2222,
  coversBooked: 4 + 2 + 6 + 5, reservations: 7, coversAllStatuses: 38,
  liability: 7611 + 1234 + 2000, activeCards: 3,
};

describeE2e('dashboard/reports vs manual calc (round 16)', () => {
  // Constructed only when enabled: PrismaClient throws on a missing URL,
  // which would turn the visible skip into a failure.
  const prisma = (enabled
    ? new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } })
    : null) as PrismaClient;
  const dash = new DashboardService(prisma as never);
  const reports = new ReportsService(prisma as never);

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE "Refund","Payment","GiftCardTransaction","GiftCard","Order",' +
        '"Reservation","DiningArea","Location","Enquiry","WaitlistEntry",' +
        '"Review","SiteSetting","ReservationPolicy","CustomerProfile",' +
        '"LoyaltyAccount","User" CASCADE',
    );
    const loc = await prisma.location.create({
      data: { slug: 'main', name: 'Main', addressLine1: '1 St', city: 'NYC', postalCode: '10001', phone: '555' },
    });
    const area = await prisma.diningArea.create({
      data: { locationId: loc.id, slug: 'dining', name: 'Dining', capacity: 50 },
    });
    await prisma.siteSetting.create({
      data: { key: 'ordering.config', group: 'ordering', label: 'Ordering', value: { commissionRatePercent: 20 } },
    });
    const ids = new Map<string, string>();
    for (const o of ORDERS) {
      const row = await prisma.order.create({
        data: {
          code: `R16-${o[0]}`, guestName: 'G', guestPhone: '555',
          type: o[2] as never, status: o[3] as never, paymentStatus: o[4] as never,
          subtotalCents: o[5], discountCents: o[6], taxRateMilliPercent: 8875,
          taxCents: o[7], deliveryFeeCents: o[8], tipCents: o[9],
          giftCardAppliedCents: o[10], pointsValueCents: o[11],
          totalCents: o[12], commissionableBaseCents: o[13],
          placedAt: new Date(o[1]),
        },
      });
      ids.set(o[0], row.id);
    }
    // Refunds: netted (order in period) vs issued-in-period differ on purpose;
    // A9 is unrecognized, so its refund must not net against revenue.
    const refunds: Array<[string, number, string, string]> = [
      ['A6', 500, 'SUCCEEDED', '2026-03-09T18:00:00Z'],
      ['A6', 2000, 'SUCCEEDED', '2026-03-20T18:00:00Z'],
      ['A6', 999, 'PENDING', '2026-03-09T19:00:00Z'],
      ['A7', 8710, 'SUCCEEDED', '2026-04-01T18:00:00Z'],
      ['A8', 1111, 'SUCCEEDED', '2026-03-09T23:30:00Z'], // cancelled order
      ['A11', 2222, 'SUCCEEDED', '2026-03-08T12:00:00Z'], // previous-period order
      ['A9', 6000, 'SUCCEEDED', '2026-03-09T20:30:00Z'], // unrecognized order
    ];
    for (const [code, amt, st, at] of refunds) {
      const pay = await prisma.payment.create({
        data: { purpose: 'ORDER', provider: 'STRIPE', status: 'PAID', amountCents: amt, orderId: ids.get(code), createdAt: new Date(at) },
      });
      await prisma.refund.create({
        data: { paymentId: pay.id, orderId: ids.get(code), amountCents: amt, status: st as never, createdAt: new Date(at) },
      });
    }
    const res = [
      ['R1', '2026-03-07T23:00:00Z', 'CONFIRMED', 4, 'DIRECT_WEB'],
      ['R2', '2026-03-08T00:00:00Z', 'PENDING', 10, 'PHONE'], // Mar7 19:00 EST
      ['R3', '2026-03-08T06:30:00Z', 'SEATED', 2, 'WALK_IN'],
      ['R4', '2026-03-08T23:00:00Z', 'COMPLETED', 6, 'DIRECT_WEB'],
      ['R5', '2026-03-09T00:00:00Z', 'CANCELLED', 8, 'GOOGLE'], // Mar8 20:00 EDT
      ['R6', '2026-03-09T22:00:00Z', 'NO_SHOW', 3, 'PHONE'],
      ['R7', '2026-03-09T23:00:00Z', 'COMPLETED', 5, 'DIRECT_WEB'],
      ['R8', '2026-03-10T04:00:00Z', 'CONFIRMED', 7, 'DIRECT_WEB'], // end excl.
    ] as const;
    for (const r of res) {
      await prisma.reservation.create({
        data: {
          code: `R16-${r[0]}`, areaId: area.id, guestName: 'G', guestPhone: '555',
          partySize: r[3], date: new Date(r[1]), time: '19:00',
          startsAt: new Date(r[1]), status: r[2] as never, source: r[4] as never,
        },
      });
    }
    const cards: Array<[string, string, number, number]> = [
      ['G1', 'ACTIVE', 10000, 7611], ['G2', 'PARTIALLY_REDEEMED', 5000, 1234],
      ['G3', 'FULLY_REDEEMED', 3000, 0], ['G4', 'DISABLED', 8000, 8000],
      ['G5', 'ACTIVE', 2000, 2000],
    ];
    const cardIds = new Map<string, string>();
    for (const c of cards) {
      const row = await prisma.giftCard.create({
        data: { code: `R16-${c[0]}`, initialAmountCents: c[2], balanceCents: c[3], status: c[1] as never },
      });
      cardIds.set(c[0], row.id);
    }
    const txs: Array<[string, string, number, string]> = [
      ['G1', 'ISSUE', 10000, '2026-03-07T15:00:00Z'],
      ['G2', 'ISSUE', 5000, '2026-03-08T15:00:00Z'],
      ['G4', 'ISSUE', 8000, '2026-03-09T15:00:00Z'],
      ['G1', 'REDEEM', -2500, '2026-03-08T17:00:00Z'],
      ['G2', 'REDEEM', -3766, '2026-03-09T17:00:00Z'],
      ['G1', 'ADJUSTMENT', -111, '2026-03-09T18:00:00Z'],
      ['G1', 'REFUND', 222, '2026-03-09T18:30:00Z'],
    ];
    for (const t of txs) {
      await prisma.giftCardTransaction.create({
        data: { giftCardId: cardIds.get(t[0])!, type: t[1] as never, amountCents: t[2], balanceAfterCents: 0, createdAt: new Date(t[3]) },
      });
    }
    // Customers: anonymized (deletedAt, balance retained) + staff must not
    // inflate loyalty/topSpenders.
    const mkUser = async (email: string, role: string, deleted: boolean, visits: number, spend: number, pts: number) => {
      const u = await prisma.user.create({
        data: {
          email, passwordHash: 'x', firstName: email.split('@')[0]!, role: role as never,
          createdAt: new Date('2026-03-08T15:00:00Z'),
          deletedAt: deleted ? new Date('2026-03-09T15:00:00Z') : null,
        },
      });
      await prisma.customerProfile.create({ data: { userId: u.id, visitCount: visits, lifetimeSpendCents: spend } });
      await prisma.loyaltyAccount.create({ data: { userId: u.id, pointsBalance: pts, lifetimePoints: pts * 2 } });
    };
    await mkUser('rep@x.io', 'CUSTOMER', false, 5, 90000, 900);
    await mkUser('gone@x.io', 'CUSTOMER', true, 9, 999999, 9999);
    await mkUser('staff@x.io', 'MANAGER', false, 0, 0, 0);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('dashboard revenue/covers/liability match manual calc', async () => {
    const d = (await dash.summary(Q, ACTOR)) as {
      orders: { total: number; recognizedTotal: number };
      revenue: Record<string, number>;
      commissionSavedEstimate: { amountCents: number };
      reservations: { total: number; coversBooked: number };
      giftCards: Record<string, number>;
      giftCardLiability: { outstandingBalanceCents: number; activeCards: number };
    };
    expect(d.orders.total).toBe(MANUAL.nonCancelled);
    expect(d.orders.recognizedTotal).toBe(MANUAL.recognized);
    expect(d.revenue.totalChargedCents).toBe(MANUAL.total);
    expect(d.revenue.merchandiseSubtotalCents).toBe(MANUAL.subtotal);
    expect(d.revenue.discountsCents).toBe(MANUAL.discount);
    expect(d.revenue.taxCollectedCents).toBe(MANUAL.tax);
    expect(d.revenue.tipsCents).toBe(MANUAL.tip);
    expect(d.revenue.deliveryFeesCents).toBe(MANUAL.delivery);
    expect(d.revenue.giftCardRedeemedOnOrdersCents).toBe(MANUAL.giftApplied);
    expect(d.revenue.loyaltyPointsValueCents).toBe(MANUAL.pointsValue);
    expect(d.revenue.commissionableBaseCents).toBe(MANUAL.commissionable);
    expect(d.revenue.refundsCents).toBe(MANUAL.refundsNetted);
    expect(d.revenue.refundsIssuedInPeriodCents).toBe(MANUAL.refundsIssued + 6000);
    expect(d.revenue.netAfterRefundsCents).toBe(MANUAL.total - MANUAL.refundsNetted);
    expect(d.commissionSavedEstimate.amountCents).toBe(Math.round(MANUAL.commissionable * 0.2));
    expect(d.reservations.total).toBe(MANUAL.reservations);
    expect(d.reservations.coversBooked).toBe(MANUAL.coversBooked);
    expect(d.giftCards).toEqual({ soldCount: 3, soldCents: 23000, redeemedCount: 2, redeemedCents: 6266 });
    expect(d.giftCardLiability.outstandingBalanceCents).toBe(MANUAL.liability);
    expect(d.giftCardLiability.activeCards).toBe(MANUAL.activeCards);
  });

  it('dashboard time series buckets by restaurant-local day and sums to headline', async () => {
    const d = (await dash.summary(Q, ACTOR)) as {
      timeSeries: Array<{
        date: string;
        orders: number;
        recognizedOrders: number;
        totalChargedCents?: number;
        reservations: number;
        coversBooked?: number;
      }>;
    };
    const ts = d.timeSeries;
    expect(ts.map((b) => b.date)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
    expect(ts.map((b) => b.orders)).toEqual([2, 3, 3]);
    expect(ts.map((b) => b.recognizedOrders)).toEqual([2, 2, 2]);
    expect(ts.map((b) => b.totalChargedCents)).toEqual([33075, 28151, 23275]);
    expect(ts.reduce((n, b) => n + (b.totalChargedCents ?? 0), 0)).toBe(MANUAL.total);
    expect(ts.map((b) => b.reservations)).toEqual([2, 3, 2]);
    expect(ts.map((b) => b.coversBooked)).toEqual([4, 8, 5]);
    expect(ts.reduce((n, b) => n + (b.coversBooked ?? 0), 0)).toBe(MANUAL.coversBooked);
  });

  it('reports daily series stay inside the range and sum to totals', async () => {
    const rev = (await reports.revenue(Q)) as {
      totals: { orders: number; totalChargedCents: number; refundsCents: number };
      daily: Array<{
        day: string;
        orders: number;
        totalCents: number;
        subtotalCents: number;
        taxCents: number;
        tipsCents: number;
      }>;
      byChannel: Array<{ totalCents: number }>;
    };
    expect(rev.totals.orders).toBe(MANUAL.recognized);
    expect(rev.totals.totalChargedCents).toBe(MANUAL.total);
    expect(rev.totals.refundsCents).toBe(MANUAL.refundsNetted);
    expect(rev.daily.map((x) => x.day)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
    expect(rev.daily.map((x) => x.orders)).toEqual([2, 2, 2]);
    expect(rev.daily.reduce((n: number, x) => n + x.totalCents, 0)).toBe(MANUAL.total);
    expect(rev.daily.reduce((n: number, x) => n + x.subtotalCents, 0)).toBe(MANUAL.subtotal);
    expect(rev.daily.reduce((n: number, x) => n + x.taxCents, 0)).toBe(MANUAL.tax);
    expect(rev.daily.reduce((n: number, x) => n + x.tipsCents, 0)).toBe(MANUAL.tip);
    expect(rev.byChannel.reduce((n: number, x) => n + x.totalCents, 0)).toBe(MANUAL.total);

    const rr = (await reports.reservations(Q)) as {
      totalReservations: number;
      totalCovers: number;
      noShowRatePercent: number;
      daily: Array<{ day: string; covers: number }>;
    };
    expect(rr.totalReservations).toBe(MANUAL.reservations);
    expect(rr.totalCovers).toBe(MANUAL.coversAllStatuses);
    expect(rr.noShowRatePercent).toBe(33.3);
    expect(rr.daily.map((x) => x.day)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
    expect(rr.daily.map((x) => x.covers)).toEqual([14, 16, 8]);
    expect(rr.daily.reduce((n: number, x) => n + x.covers, 0)).toBe(MANUAL.coversAllStatuses);
  });

  it('gift-card and customers reports match manual calc', async () => {
    const gc = (await reports.giftCards(Q)) as {
      soldCount: number;
      soldCents: number;
      redeemedCount: number;
      redeemedCents: number;
      adjustmentsCents: number;
      refundsCents: number;
      outstandingLiabilityCents: number;
      activeCards: number;
    };
    expect([gc.soldCount, gc.soldCents]).toEqual([3, 23000]);
    expect([gc.redeemedCount, gc.redeemedCents]).toEqual([2, 6266]);
    expect(gc.adjustmentsCents).toBe(-111);
    expect(gc.refundsCents).toBe(222);
    expect(gc.outstandingLiabilityCents).toBe(MANUAL.liability);
    expect(gc.activeCards).toBe(MANUAL.activeCards);

    const cust = (await reports.customers(Q, ACTOR)) as {
      newCustomers: number;
      totalCustomers: number;
      repeatGuests: number;
      loyalty: { members: number; outstandingPoints: number; lifetimePoints: number };
      topSpenders: Array<{ email: string }>;
    };
    expect(cust.newCustomers).toBe(1);
    expect(cust.totalCustomers).toBe(1);
    expect(cust.repeatGuests).toBe(1);
    expect(cust.loyalty).toEqual({ members: 1, outstandingPoints: 900, lifetimePoints: 1800 });
    expect(cust.topSpenders.map((t) => t.email)).toEqual(['rep@x.io']);
  });

  it('fall-back repeated hour buckets both copies on the local day', async () => {
    await prisma.order.createMany({
      data: [
        { code: 'R16-F1', guestName: 'G', guestPhone: '5', type: 'PICKUP', status: 'DELIVERED', paymentStatus: 'PAID', subtotalCents: 1000, taxRateMilliPercent: 0, taxCents: 0, totalCents: 1000, commissionableBaseCents: 1000, placedAt: new Date('2026-11-01T05:30:00Z') },
        { code: 'R16-F2', guestName: 'G', guestPhone: '5', type: 'PICKUP', status: 'DELIVERED', paymentStatus: 'PAID', subtotalCents: 2000, taxRateMilliPercent: 0, taxCents: 0, totalCents: 2000, commissionableBaseCents: 2000, placedAt: new Date('2026-11-01T06:30:00Z') },
      ],
    });
    const fall = (await dash.summary(
      { range: 'custom', from: '2026-10-31', to: '2026-11-02' }, ACTOR,
    )) as {
      revenue: { totalChargedCents: number };
      timeSeries: Array<{ date: string; orders: number; totalChargedCents?: number }>;
    };
    expect(fall.revenue.totalChargedCents).toBe(3000);
    expect(fall.timeSeries.map((b) => [b.date, b.orders, b.totalChargedCents])).toEqual([
      ['2026-10-31', 0, 0], ['2026-11-01', 2, 3000], ['2026-11-02', 0, 0],
    ]);
  });
});
