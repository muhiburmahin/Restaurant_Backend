import { DashboardService } from './dashboard.service';

/**
 * Round-3 perf: periodMetrics derives covers/order totals/deposits/
 * gift-card totals from groupBy rows instead of separate aggregates,
 * reviewsPending is fetched once, and non-financial roles skip the
 * money queries entirely instead of computing then stripping them.
 */
interface DashboardSummary {
  financialsVisible: boolean;
  reservations: { total: number; coversBooked: number };
  orders: {
    total: number;
    recognizedTotal: number;
    byType: Record<string, { count: number }>;
  };
  revenue: {
    totalChargedCents: number;
    grossSalesCents: number;
    refundsCents: number;
    refundsIssuedInPeriodCents: number;
    netAfterRefundsCents: number;
  };
  payments?: unknown;
  deposits: Record<string, { count: number; amountCents: number }>;
  giftCards: { soldCount: number; soldCents: number; redeemedCount: number; redeemedCents: number };
  giftCardLiability: { outstandingBalanceCents: number };
  commissionSavedEstimate: { amountCents: number };
  reviewsPending: number;
  needsAttention: {
    waitlistWaiting: number; overdueEnquiries: number; reviewsPending: number;
    largeParties: number; allergyFlags: number;
  };
  timeSeries: Array<{ date: string; totalChargedCents?: number }>;
  alerts: unknown[];
  comparison: { totalChargedCents?: number };
}

function makePrisma() {
  return {
    reservation: {
      findMany: jest.fn(async () => []),
      groupBy: jest.fn(async () => [
        { status: 'CONFIRMED', _count: { _all: 2 }, _sum: { partySize: 5 } },
        { status: 'CANCELLED', _count: { _all: 1 }, _sum: { partySize: 2 } },
        { status: 'COMPLETED', _count: { _all: 3 }, _sum: { partySize: 7 } },
      ]),
      aggregate: jest.fn(async () => {
        throw new Error('reservation.aggregate must not be called');
      }),
    },
    order: {
      findMany: jest.fn(async () => []),
      groupBy: jest.fn(async (args: { by: string[]; _sum?: unknown }) =>
        args.by[0] === 'status'
          ? [
              { status: 'DELIVERED', _count: { _all: 4 } },
              { status: 'CANCELLED', _count: { _all: 1 } },
              { status: 'NEW', _count: { _all: 2 } },
            ]
          : [
              {
                type: 'PICKUP', _count: { _all: 3 },
                _sum: {
                  subtotalCents: 9000, discountCents: 0, taxCents: 800,
                  deliveryFeeCents: 0, tipCents: 500, giftCardAppliedCents: 0,
                  pointsValueCents: 0, totalCents: 10300,
                  commissionableBaseCents: 9000,
                },
              },
              {
                type: 'DELIVERY', _count: { _all: 1 },
                _sum: {
                  subtotalCents: 4000, discountCents: 400, taxCents: 320,
                  deliveryFeeCents: 600, tipCents: 0, giftCardAppliedCents: 1000,
                  pointsValueCents: 0, totalCents: 3520,
                  commissionableBaseCents: 3600,
                },
              },
            ],
      ),
      aggregate: jest.fn(async () => {
        throw new Error('order.aggregate must not be called');
      }),
      count: jest.fn(async () => {
        throw new Error('order.count must not be called');
      }),
    },
    payment: {
      groupBy: jest.fn(async () => [
        { purpose: 'ORDER', status: 'PAID', _count: { _all: 4 }, _sum: { amountCents: 13820 } },
        { purpose: 'RESERVATION_DEPOSIT', status: 'PAID', _count: { _all: 2 }, _sum: { amountCents: 5000 } },
        { purpose: 'RESERVATION_DEPOSIT', status: 'PENDING', _count: { _all: 1 }, _sum: { amountCents: 2500 } },
      ]),
    },
    refund: {
      aggregate: jest.fn(async (args: { where: Record<string, unknown> }) =>
        args.where.order
          ? { _count: { _all: 1 }, _sum: { amountCents: 1000 } }
          : { _count: { _all: 2 }, _sum: { amountCents: 1500 } },
      ),
    },
    giftCardTransaction: {
      groupBy: jest.fn(async () => [
        { type: 'ISSUE', _count: { _all: 2 }, _sum: { amountCents: 10000 } },
        { type: 'REDEEM', _count: { _all: 1 }, _sum: { amountCents: -1000 } },
      ]),
      aggregate: jest.fn(async () => {
        throw new Error('giftCardTransaction.aggregate must not be called');
      }),
    },
    giftCard: {
      aggregate: jest.fn(async () => ({
        _count: { _all: 5 }, _sum: { balanceCents: 42000 },
      })),
    },
    enquiry: {
      count: jest.fn(async (args: { where: Record<string, unknown> }) =>
        args.where.firstReplyAt === null ? 3 : 9,
      ),
    },
    review: { count: jest.fn(async () => 7) },
    waitlistEntry: { count: jest.fn(async () => 2) },
    siteSetting: {
      findUnique: jest.fn(async () => ({ value: { commissionRatePercent: 20 } })),
    },
    // Round-5 time-series + alerts queries.
    reservationPolicy: {
      findFirst: jest.fn(async () => ({ depositPartyThreshold: 6 })),
    },
    $queryRaw: jest.fn(async () => []),
  };
}

describe('DashboardService.summary (round-3 perf)', () => {
  it('derives totals from groupBy rows with financials visible', async () => {
    const prisma = makePrisma();
    const service = new DashboardService(prisma as never);
    const result = await service.summary(
      { range: '7d' },
      { permissions: ['dashboard.read', 'reports.read'] },
    ) as unknown as DashboardSummary;

    expect(result.reservations.total).toBe(6);
    expect(result.reservations.coversBooked).toBe(12); // CONFIRMED+COMPLETED only
    expect(result.orders.total).toBe(6); // non-cancelled, from byStatus
    expect(result.orders.recognizedTotal).toBe(4); // from byType counts
    expect(result.revenue.totalChargedCents).toBe(13820); // summed over types
    expect(result.revenue.grossSalesCents).toBe(13600); // subtotal + delivery fees
    expect(result.revenue.refundsCents).toBe(1000);
    expect(result.revenue.refundsIssuedInPeriodCents).toBe(1500);
    expect(result.revenue.netAfterRefundsCents).toBe(12820);
    expect(result.deposits).toEqual({
      PAID: { count: 2, amountCents: 5000 },
      PENDING: { count: 1, amountCents: 2500 },
    });
    expect(result.giftCards).toEqual({
      soldCount: 2, soldCents: 10000, redeemedCount: 1, redeemedCents: 1000,
    });
    expect(result.giftCardLiability.outstandingBalanceCents).toBe(42000);
    expect(result.commissionSavedEstimate.amountCents).toBe(2520); // 12600 x 20%
    expect(result.reviewsPending).toBe(7);
    expect(result.needsAttention).toEqual({
      waitlistWaiting: 2, overdueEnquiries: 3, reviewsPending: 7,
      largeParties: 0, allergyFlags: 0,
    });
    // Round-5: zero-filled daily series for the 7d range + alerts list.
    expect(result.timeSeries).toHaveLength(7);
    expect(result.timeSeries[0]?.totalChargedCents).toBe(0);
    expect(result.alerts).toEqual([]);
    // reviewsPending is not range-scoped: fetched once, not per period.
    expect(prisma.review.count).toHaveBeenCalledTimes(1);
    // Two periods x (reservations, ordersByStatus, ordersByType, enquiries,
    // payments, refunds, refundsIssued, giftTx) = 16 groupBy/aggregate/count
    // calls in periodMetrics, down from 28.
    expect(prisma.payment.groupBy).toHaveBeenCalledTimes(2);
    expect(prisma.giftCardTransaction.groupBy).toHaveBeenCalledTimes(2);
  });

  it('skips money queries entirely without reports.read', async () => {
    const prisma = makePrisma();
    const service = new DashboardService(prisma as never);
    const result = await service.summary(
      { range: '7d' },
      { permissions: ['dashboard.read'] },
    ) as unknown as DashboardSummary;

    expect(result.financialsVisible).toBe(false);
    expect(result.revenue).toBeUndefined();
    expect(result.payments).toBeUndefined();
    expect(result.deposits).toBeUndefined();
    expect(result.giftCards).toBeUndefined();
    expect(result.giftCardLiability).toBeUndefined();
    expect(result.comparison.totalChargedCents).toBeUndefined();
    expect(result.orders.byType.PICKUP).toEqual({ count: 3 });
    expect(result.orders.total).toBe(6);
    expect(result.reservations.coversBooked).toBe(12);
    expect(result.timeSeries).toHaveLength(7);
    expect(result.timeSeries[0]?.totalChargedCents).toBeUndefined();
    // The money queries never ran.
    expect(prisma.payment.groupBy).not.toHaveBeenCalled();
    expect(prisma.refund.aggregate).not.toHaveBeenCalled();
    expect(prisma.giftCardTransaction.groupBy).not.toHaveBeenCalled();
    expect(prisma.giftCard.aggregate).not.toHaveBeenCalled();
    expect(prisma.siteSetting.findUnique).not.toHaveBeenCalled();
    // And the by-type groupBy did not request money sums.
    const typeCall = prisma.order.groupBy.mock.calls.find(
      (c) => c[0].by[0] === 'type',
    );
    expect(typeCall).toBeDefined();
    expect(typeCall?.[0]._sum).toBeUndefined();
  });
});
