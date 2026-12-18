import { ReportsService } from './reports.service';

/**
 * Round-3 perf: revenue totals, reservation totals and gift-card
 * liability are derived from groupBy rows already fetched; the separate
 * aggregates are gone (mocks throw if they are called again).
 */
interface RevenueReport {
  totals: { orders: number; totalChargedCents: number; merchandiseSubtotalCents: number; netAfterRefundsCents: number; commissionableBaseCents: number };
  commissionSavedEstimate: { amountCents: number };
  byChannel: unknown[];
  empty: boolean;
}
interface ReservationsReport {
  totalReservations: number;
  totalCovers: number;
  noShowRatePercent: number;
}
interface GiftCardsReport {
  outstandingLiabilityCents: number;
  activeCards: number;
  soldCents: number;
  redeemedCents: number;
}

describe('ReportsService derived totals (round-3 perf)', () => {
  it('revenue totals come from the by-type groupBy', async () => {
    const prisma = {
      $queryRaw: jest.fn(async () => [
        {
          day: new Date('2026-12-17T00:00:00Z'), orders: 4n, subtotal: 13000n,
          tax: 1120n, tips: 500n, total: 13820n, commissionable: 12600n,
        },
      ]),
      order: {
        groupBy: jest.fn(async () => [
          {
            type: 'PICKUP', _count: { _all: 3 },
            _sum: {
              subtotalCents: 9000, discountCents: 0, taxCents: 800,
              deliveryFeeCents: 0, tipCents: 500, giftCardAppliedCents: 0,
              pointsValueCents: 0, totalCents: 10300, commissionableBaseCents: 9000,
            },
          },
          {
            type: 'DELIVERY', _count: { _all: 1 },
            _sum: {
              subtotalCents: 4000, discountCents: 400, taxCents: 320,
              deliveryFeeCents: 600, tipCents: 0, giftCardAppliedCents: 1000,
              pointsValueCents: 0, totalCents: 3520, commissionableBaseCents: 3600,
            },
          },
        ]),
        aggregate: jest.fn(async () => {
          throw new Error('order.aggregate must not be called');
        }),
      },
      refund: {
        aggregate: jest.fn(async (args: { where: Record<string, unknown> }) =>
          args.where.order
            ? { _count: { _all: 1 }, _sum: { amountCents: 1000 } }
            : { _count: { _all: 1 }, _sum: { amountCents: 1000 } },
        ),
      },
      siteSetting: {
        findUnique: jest.fn(async () => ({ value: { commissionRatePercent: 25 } })),
      },
    };
    const service = new ReportsService(prisma as never);
    const result = await service.revenue({ range: '7d' }) as unknown as RevenueReport;
    expect(result.totals.orders).toBe(4);
    expect(result.totals.totalChargedCents).toBe(13820);
    expect(result.totals.merchandiseSubtotalCents).toBe(13000);
    expect(result.totals.netAfterRefundsCents).toBe(12820);
    expect(result.totals.commissionableBaseCents).toBe(12600);
    expect(result.commissionSavedEstimate.amountCents).toBe(3150);
    expect(result.byChannel).toHaveLength(2);
    expect(result.empty).toBe(false);
  });

  it('reservation totals come from byStatus', async () => {
    const prisma = {
      $queryRaw: jest.fn(async () => []),
      reservation: {
        groupBy: jest.fn(async (args: { by: string[] }) =>
          args.by[0] === 'status'
            ? [
                { status: 'COMPLETED', _count: { _all: 8 }, _sum: { partySize: 20 } },
                { status: 'NO_SHOW', _count: { _all: 2 }, _sum: { partySize: 4 } },
                { status: 'CANCELLED', _count: { _all: 1 }, _sum: { partySize: 2 } },
              ]
            : [{ source: 'DIRECT_WEB', _count: { _all: 11 }, _sum: { partySize: 26 } }],
        ),
        aggregate: jest.fn(async () => {
          throw new Error('reservation.aggregate must not be called');
        }),
      },
    };
    const service = new ReportsService(prisma as never);
    const result = await service.reservations({ range: '7d' }) as unknown as ReservationsReport;
    expect(result.totalReservations).toBe(11);
    expect(result.totalCovers).toBe(26);
    expect(result.noShowRatePercent).toBe(20);
  });

  it('gift-card liability comes from byStatus', async () => {
    const prisma = {
      giftCardTransaction: {
        groupBy: jest.fn(async () => [
          { type: 'ISSUE', _count: { _all: 3 }, _sum: { amountCents: 15000 } },
          { type: 'REDEEM', _count: { _all: 1 }, _sum: { amountCents: -2000 } },
        ]),
      },
      giftCard: {
        groupBy: jest.fn(async () => [
          { status: 'ACTIVE', _count: { _all: 4 }, _sum: { balanceCents: 30000, initialAmountCents: 30000 } },
          { status: 'PARTIALLY_REDEEMED', _count: { _all: 1 }, _sum: { balanceCents: 3000, initialAmountCents: 5000 } },
          { status: 'FULLY_REDEEMED', _count: { _all: 2 }, _sum: { balanceCents: 0, initialAmountCents: 10000 } },
        ]),
        aggregate: jest.fn(async () => {
          throw new Error('giftCard.aggregate must not be called');
        }),
      },
    };
    const service = new ReportsService(prisma as never);
    const result = await service.giftCards({ range: '7d' }) as unknown as GiftCardsReport;
    expect(result.outstandingLiabilityCents).toBe(33000);
    expect(result.activeCards).toBe(5);
    expect(result.soldCents).toBe(15000);
    expect(result.redeemedCents).toBe(2000);
  });
});
