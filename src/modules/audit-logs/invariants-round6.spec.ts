/**
 * Round-6 data-integrity invariants: regression tests for the writer
 * paths scripts/verify-invariants.mjs audits.
 *  - gift balance never exceeds face value (admin adjust rejects,
 *    restores clamp instead of tripping the DB check)
 *  - promo usageLimit never drops below usedCount
 *  - admin mutations (order cancel, payment refund, waitlist remove)
 *    write an AuditLog row in the same transaction; guest/system
 *    paths without an actor write none
 */
import { clampRestoreCents } from '../gift-cards/gift-card-money';
import {
  GiftCardsService,
  applyAdjustment,
} from '../gift-cards/gift-cards.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import { PromotionsService } from '../promotions/promotions.service';
import { WaitlistService } from '../waitlist/waitlist.service';

const txPrisma = (tx: Record<string, unknown>) => ({
  $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
});

describe('round6 gift face-value invariant', () => {
  it('clampRestoreCents clamps to headroom, never negative', () => {
    expect(clampRestoreCents({
      balanceCents: 4000, initialAmountCents: 5000, requestedCents: 5000,
    })).toBe(1000);
    expect(clampRestoreCents({
      balanceCents: 0, initialAmountCents: 5000, requestedCents: 5000,
    })).toBe(5000);
    expect(clampRestoreCents({
      balanceCents: 5000, initialAmountCents: 5000, requestedCents: 5000,
    })).toBe(0);
    expect(clampRestoreCents({
      balanceCents: 100, initialAmountCents: 5000, requestedCents: -5,
    })).toBe(0);
  });

  it('applyAdjustment rejects a top-up above face value with exact error', () => {
    expect(applyAdjustment(4000, 1000, 5000)).toBe(5000);
    expect(() => applyAdjustment(4000, 1001, 5000)).toThrow(
      /above the card's face value of \$50\.00/,
    );
    // Without the cap argument the pure maths is unchanged.
    expect(applyAdjustment(1000, 500)).toBe(1500);
  });

  it('refundRedemption ledgers only the clamped restore', async () => {
    const ledger: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: 'gc1' }]),
      giftCard: {
        findUnique: jest.fn(async () => ({
          id: 'gc1', balanceCents: 4500, initialAmountCents: 5000,
          status: 'PARTIALLY_REDEEMED',
        })),
        update: jest.fn(async () => ({})),
      },
      giftCardTransaction: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          ledger.push(data);
          return data;
        }),
      },
    };
    const service = new GiftCardsService(
      txPrisma(tx) as never, {} as never, {} as never, {} as never,
    );
    const out = await service.refundRedemption({
      giftCardId: 'gc1', amountCents: 5000, orderId: 'o1', reason: 'cancel',
    });
    expect(out).toEqual({
      giftCardId: 'gc1', balanceAfterCents: 5000, restoredCents: 500,
    });
    expect(ledger).toEqual([expect.objectContaining({
      type: 'REFUND', amountCents: 500, balanceAfterCents: 5000,
    })]);
  });
});

describe('round6 promo usage invariant', () => {
  it('updatePromo rejects usageLimit below usedCount', async () => {
    const prisma = {
      promoCode: {
        findFirst: jest.fn(async () => ({
          id: 'p1', code: 'EMBER10', type: 'PERCENT', percentOff: 10,
          amountOffCents: null, startsAt: null, endsAt: null,
          usedCount: 7, usageLimit: 10,
        })),
        update: jest.fn(async () => ({})),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const service = new PromotionsService(prisma as never);
    await expect(
      service.updatePromo('p1', { usageLimit: 5 } as never, 'admin1'),
    ).rejects.toThrow(/usageLimit cannot be below the 7 redemption/);
    expect(prisma.promoCode.update).not.toHaveBeenCalled();
  });
});

describe('round6 audit rows for admin mutations', () => {
  const orderRow = {
    id: 'o1', code: 'EO-ORD-1000-AB12', type: 'PICKUP', status: 'NEW',
    paymentStatus: 'UNPAID', refundStatus: null, guestName: 'Guest',
    guestPhone: '+15551234567', guestEmail: null, items: [],
    subtotalCents: 1000, discountCents: 0, taxRateMilliPercent: 0,
    taxCents: 0, deliveryFeeCents: 0, tipCents: 0,
    giftCardAppliedCents: 0, giftCardId: null, pointsRedeemed: 0,
    pointsValueCents: 0, totalCents: 1000, loyaltyPointsEarned: 0,
    userId: null, promoCodeId: null, scheduledFor: null, promisedAt: null,
    prepMinutes: 15, pickupCode: null, driverName: null,
    deliveryAddress: null, allergyNote: null, customerNote: null,
    cancelReason: null, placedAt: new Date(), acceptedAt: null,
    readyAt: null, completedAt: null, cancelledAt: null, version: 1,
  };

  function ordersService(auditCreate: jest.Mock) {
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: 'o1' }]),
      order: {
        findUnique: jest.fn(async () => ({ ...orderRow })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: jest.fn(async () => ({
          ...orderRow, status: 'CANCELLED',
        })),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      auditLog: { create: auditCreate },
    };
    const prisma = {
      ...txPrisma(tx),
      payment: { findMany: jest.fn(async () => []) },
      order: {
        findUnique: jest.fn(async () => ({ ...orderRow, status: 'CANCELLED' })),
      },
    };
    return new OrdersService(
      prisma as never, {} as never, { get: jest.fn() } as never,
    );
  }

  it('admin order cancel writes order.cancel audit in the tx', async () => {
    const auditCreate = jest.fn(async () => ({}));
    await ordersService(auditCreate).cancelOrder('o1', 'admin cancel', 'admin1');
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'admin1', action: 'order.cancel',
        entityType: 'Order', entityId: 'o1',
      }),
    });
  });

  it('guest order cancel (no actor) writes no audit row', async () => {
    const auditCreate = jest.fn(async () => ({}));
    await ordersService(auditCreate).cancelOrder('o1', 'guest cancel');
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it('admin payment refund writes payment.refund audit in the final tx', async () => {
    const auditCreate = jest.fn(async () => ({}));
    const payment = {
      id: 'pay1', purpose: 'ORDER', provider: 'STUB_DEMO', status: 'PAID',
      amountCents: 1000, currency: 'usd', orderId: 'o1',
      reservationId: null, giftCardId: null, refunds: [],
    };
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: 'pay1' }]),
      payment: {
        findUnique: jest.fn(async () => ({ ...payment })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      refund: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'r1', ...data,
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [{ amountCents: 1000 }]),
      },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      outboxEvent: { create: jest.fn(async () => ({})) },
      auditLog: { create: auditCreate },
    };
    const prisma = txPrisma(tx);
    const service = new PaymentsService(
      prisma as never,
      { isConfigured: false, currency: 'usd' } as never,
      { get: jest.fn(() => 'test') } as never,
    );
    const out = await service.refund(
      'pay1', { reason: 'admin refund' } as never, 'admin1',
    );
    expect(out.status).toBe('SUCCEEDED');
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'admin1', action: 'payment.refund',
        entityType: 'Payment', entityId: 'pay1',
      }),
    });
  });

  it('admin waitlist remove writes waitlist.remove audit; no actor, none', async () => {
    const entry = {
      id: 'w1', status: 'WAITING', guestName: 'Guest',
      guestPhone: '+15551234567', partySize: 2, areaId: null, area: null,
      locationId: null, joinedAt: new Date(), notifiedAt: null,
      claimedAt: null, seatedAt: null, holdExpiresAt: null,
    };
    const make = (auditCreate: jest.Mock) => {
      const tx = {
        $queryRaw: jest.fn(async () => [{ id: 'w1' }]),
        waitlistEntry: {
          findUniqueOrThrow: jest.fn(async () => ({ ...entry })),
          updateMany: jest.fn(async () => ({ count: 1 })),
        },
        auditLog: { create: auditCreate },
      };
      // transitionTx re-reads via findUniqueOrThrow after the CAS.
      tx.waitlistEntry.findUniqueOrThrow = jest
        .fn()
        .mockResolvedValueOnce({ ...entry })
        .mockResolvedValue({ ...entry, status: 'REMOVED' });
      const prisma = {
        ...txPrisma(tx),
        waitlistEntry: { count: jest.fn(async () => 0) },
      };
      return new WaitlistService(prisma as never);
    };
    const withActor = jest.fn(async () => ({}));
    await make(withActor).remove('w1', 'no-show', 'host1');
    expect(withActor).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'host1', action: 'waitlist.remove',
        entityType: 'WaitlistEntry', entityId: 'w1',
      }),
    });
    const withoutActor = jest.fn(async () => ({}));
    await make(withoutActor).remove('w1', 'no-show');
    expect(withoutActor).not.toHaveBeenCalled();
  });
});
