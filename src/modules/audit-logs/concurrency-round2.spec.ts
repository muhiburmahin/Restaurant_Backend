/**
 * Round-2 concurrency audit (task C): mock-based invariant tests.
 *
 * Tests named `DEFECT (round2-Cn)` pin a REAL race/invariant break found
 * in the audit and FAIL against the current code by design — they assert
 * the correct invariant, so they turn green when the coordinator fixes
 * the defect. Do not weaken them to match current behaviour.
 * All other tests pin guards that already hold (row lock / CAS / unique
 * replay checks) so a refactor cannot silently drop them.
 *
 * No DB: Prisma/payments are faked, following events.spec.ts patterns.
 * Interleavings that need two real transactions (lock ordering, GiST
 * exclusion, advisory locks) cannot be proven here and are reported in
 * the audit instead of faked.
 */
import { Prisma } from '@prisma/client';
import { lastValueFrom, of } from 'rxjs';
import {
  actorScope, hashRequestBody, IdempotencyInterceptor,
} from '../../common/idempotency/idempotency';
import { OutboxService } from '../../common/outbox/outbox.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import {
  decidePaymentEvent, refundTargetTotalCents,
} from '../payments/webhook-logic';
import { evaluatePromo } from '../promotions/promo-validation';
import { ReservationsService } from '../reservations/reservations.service';
import { WaitlistService } from '../waitlist/waitlist.service';
import { EventsService, seatsLeft } from '../events/events.service';

type Rec = Record<string, unknown>;
const txOf = (tx: Rec) => jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx));
const configFake = {
  get: jest.fn((key: string) =>
    key === 'NODE_ENV' ? 'test' : 'test-secret-value-for-hmac'),
};

// ---------------------------------------------------------------- loyalty
describe('loyalty earn/redeem (row lock + prior-ledger replay)', () => {
  function loyaltyFakes(prior: Rec | null, balance = 1000) {
    const account = {
      id: 'la1', userId: 'u1', pointsBalance: balance,
      lifetimePoints: balance, tier: 'REGULAR',
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'la1' }]),
      loyaltyAccount: {
        findUniqueOrThrow: jest.fn(async () => account),
        update: jest.fn(async () => account),
      },
      loyaltyTransaction: {
        findFirst: jest.fn(async () => prior),
        create: jest.fn(async () => ({})),
      },
    };
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      loyaltyAccount: { findUnique: jest.fn(async () => account) },
      $transaction: txOf(tx),
    };
    return { tx, service: new LoyaltyService(prisma as never) };
  }

  it('earn replay for the same order does not double-credit', async () => {
    const { tx, service } = loyaltyFakes({ points: 42 });
    const out = await service.earn({ userId: 'u1', eligibleCents: 4200, orderId: 'o1' });
    expect(out.pointsEarned).toBe(42);
    expect((tx.loyaltyAccount as Rec).update).not.toHaveBeenCalled();
    expect((tx.loyaltyTransaction as Rec).create).not.toHaveBeenCalled();
  });

  it('redeem beyond the locked balance is refused, balance untouched', async () => {
    const { tx, service } = loyaltyFakes(null, 400);
    await expect(service.redeem({ userId: 'u1', points: 500, orderId: 'o1' }))
      .rejects.toThrow(/cannot redeem/);
    expect((tx.loyaltyAccount as Rec).update).not.toHaveBeenCalled();
  });

  it('DEFECT (round2-C1): redeem replay with a different points amount returns the ORIGINAL value, not the requested one', async () => {
    // Prior redeem was 500 pts = 2500c. A retry asking for 1000 pts must
    // not be told it redeemed 500 pts worth 5000c (money/points mismatch
    // a caller could apply to a total). loyalty.service.ts redeem prior
    // branch recomputes valueCents from the new request.
    const { service } = loyaltyFakes({ points: -500 });
    const out = await service.redeem({ userId: 'u1', points: 1000, orderId: 'o1' });
    expect(out.pointsRedeemed).toBe(500);
    expect(out.valueCents).toBe(2500);
  });
});

// ------------------------------------------------------------- gift cards
describe('gift cards (redeem / refund / issue)', () => {
  function giftService(prisma: Rec): GiftCardsService {
    return new GiftCardsService(
      prisma as never, configFake as never,
      { send: jest.fn(async () => ({ providerRef: 'em1', stubbed: false })) } as never,
      {} as never,
    );
  }

  it('refundRedemption replay for the same order does not restore twice', async () => {
    const update = jest.fn(async () => ({}));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'gc1' }]),
      giftCard: {
        findUnique: jest.fn(async () => ({
          id: 'gc1', balanceCents: 5000, initialAmountCents: 5000, status: 'ACTIVE',
        })),
        update,
      },
      giftCardTransaction: {
        findFirst: jest.fn(async () => ({ id: 'gt1', type: 'REFUND' })),
        create: jest.fn(async () => ({})),
      },
    };
    const service = giftService({ $transaction: txOf(tx) });
    const out = await service.refundRedemption({
      giftCardId: 'gc1', amountCents: 2000, orderId: 'o1', reason: 'cancel',
    });
    expect(out.balanceAfterCents).toBe(5000);
    expect(update).not.toHaveBeenCalled();
  });

  it('DEFECT (round2-C2): redeem idempotency key is bound to card+amount+order, not replayable across cards', async () => {
    // Prior redemption belongs to another card/amount/order. Reusing the
    // key with a different secret must conflict, not silently return the
    // other card's redemption as if this spend succeeded.
    const prisma: Rec = {
      giftCardRedemption: {
        findUnique: jest.fn(async () => ({
          giftCardId: 'gc-other', amountCents: 100, balanceAfterCents: 0,
          giftCard: { codeLast4: '9999' },
        })),
      },
    };
    const service = giftService(prisma);
    await expect(service.redeem({
      code: 'SOME-OTHER-SECRET', amountCents: 5000, orderId: 'o2',
      idempotencyKey: 'k1',
    })).rejects.toThrow(/different|conflict|already used/i);
  });

  it('DEFECT (round2-C3): a purchase refunded BEFORE issuance must not issue spendable cards afterwards', async () => {
    // Interleaving: issuance tx reads payment PAID; concurrently the
    // refund finalizes and handlePurchaseRefunded runs — it sees no
    // issued cards (issuance uncommitted) and records nothing; issuance
    // then commits ACTIVE cards for a fully refunded payment and no
    // clawback ever runs again. The two handlers take DIFFERENT
    // advisory locks (gift-refund:<id> vs gift-issue:<id>) and issuance
    // never re-checks refunded totals under its lock. Mock snapshot:
    // status PAID as read by the issuance tx, succeeded refund present.
    const meta = {
      amountCents: 5000, quantity: 1, deliveryMethod: 'EMAIL_NOW',
      senderName: 'Sam', buyerEmail: 'sam@example.com',
      recipientEmail: 'rue@example.com',
    };
    const payment = {
      id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', status: 'PAID',
      amountCents: 5000, giftCardId: null, providerMeta: meta,
      refunds: [{ amountCents: 5000, status: 'SUCCEEDED' }],
    };
    const cardCreate = jest.fn(async ({ data }: { data: Rec }) => ({
      id: 'gc1', code: 'EO-GIFT-1000', deliveryMethod: 'EMAIL_NOW',
      recipientName: null, recipientEmail: 'rue@example.com',
      buyerEmail: 'sam@example.com', senderName: 'Sam', message: null,
      initialAmountCents: 5000, expiresAt: null, ...data,
    }));
    const tx: Rec = {
      $executeRaw: jest.fn(async () => 1),
      $queryRaw: jest.fn(async () => [{ next: 1000 }]),
      payment: {
        findUnique: jest.fn(async () => payment),
        update: jest.fn(async () => payment),
      },
      giftCard: { findMany: jest.fn(async () => []), create: cardCreate },
      giftCardTransaction: { create: jest.fn(async () => ({})) },
      giftCardDelivery: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      giftCardDelivery: {
        findFirst: jest.fn(async () => ({ id: 'd1', recipientEmail: 'rue@example.com' })),
        update: jest.fn(async () => ({})),
      },
      $transaction: txOf(tx),
    };
    const service = giftService(prisma);
    await service.handlePurchaseRefunded('pay1');
    await service.issueFromPaidPayment('pay1').catch(() => undefined);
    expect(cardCreate).not.toHaveBeenCalled();
  });
});

// ----------------------------------------------------------------- orders
describe('orders cancel (exactly-once restore)', () => {
  it('DEFECT (round2-C4): cancel does not restore gift balance already restored by refundRedemption', async () => {
    // refundRedemption(orderId) writes a REFUND ledger row; cancelOrder
    // restores order.giftCardAppliedCents without checking for that row
    // (the loyalty branch does check). Result: double restore, or a
    // GiftCard_balance_lte_initial CHECK failure that makes the order
    // uncancellable.
    const now = new Date();
    const order: Rec = {
      id: 'o1', code: 'EO-ORD-1000', type: 'PICKUP', status: 'NEW',
      version: 1, giftCardId: 'gc1', giftCardAppliedCents: 2000,
      userId: null, promoCodeId: null, pointsRedeemed: 0,
      paymentStatus: 'PENDING', refundStatus: null, totalCents: 3000,
      guestName: 'Jane', guestPhone: '+12125550123', guestEmail: null,
      items: [], placedAt: now, promisedAt: null, scheduledFor: null,
      completedAt: null, cancelledAt: null, createdAt: now, updatedAt: now,
      subtotalCents: 3000, discountCents: 0, taxCents: 0,
      deliveryFeeCents: 0, tipCents: 0, pointsValueCents: 0,
      loyaltyPointsEarned: 0, pickupCode: null, driverName: null,
      deliveryAddress: null, allergyNote: null, customerNote: null,
      cancelReason: null,
    };
    const giftUpdate = jest.fn(async () => ({}));
    const tx: Rec = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) =>
        strings.join('').includes('GiftCard')
          ? [{ balanceCents: 5000, status: 'ACTIVE', initialAmountCents: 5000 }]
          : [{ id: 'o1' }]),
      order: {
        findUnique: jest.fn(async () => order),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: jest.fn(async () => ({ ...order, status: 'CANCELLED' })),
      },
      giftCard: { update: giftUpdate },
      giftCardTransaction: {
        findFirst: jest.fn(async () => ({ id: 'gt1', type: 'REFUND', orderId: 'o1' })),
        create: jest.fn(async () => ({})),
      },
      loyaltyAccount: { findUnique: jest.fn(async () => null) },
      promoCode: { updateMany: jest.fn(async () => ({ count: 0 })) },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      payment: { findMany: jest.fn(async () => []) },
      order: { findUnique: jest.fn(async () => ({ ...order, status: 'CANCELLED' })) },
    };
    const service = new OrdersService(
      prisma as never, {} as never, configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    await service.cancelOrder('o1', 'guest cancelled');
    expect(giftUpdate).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------- payments
describe('payments webhook decisions + refund sync maths', () => {
  it('failure after capture is ignored (out-of-order), success after failure applies', () => {
    expect(decidePaymentEvent('PAID', 'payment_intent.payment_failed', false))
      .toBe('IGNORE_OUT_OF_ORDER');
    expect(decidePaymentEvent('FAILED', 'payment_intent.succeeded', false))
      .toBe('APPLY_SUCCESS');
    expect(decidePaymentEvent('PAID', 'payment_intent.succeeded', true))
      .toBe('IGNORE_DUPLICATE');
  });

  it('charge.refunded cumulative total is monotonic', () => {
    expect(refundTargetTotalCents({
      eventType: 'charge.refunded', obj: { amount_refunded: 3000 },
      paymentAmountCents: 10000, alreadyRecordedCents: 5000,
      providerRefAlreadyRecorded: false,
    })).toBe(5000);
  });

  it('DEFECT (round2-C5): refund-before-success is not permanently discarded', () => {
    // Stripe does not guarantee delivery order: charge.refunded can
    // arrive before payment_intent.succeeded is applied. Returning
    // IGNORE_OUT_OF_ORDER marks the StripeEvent processed, so the
    // refund/chargeback is never reprocessed and e.g. a gift card bought
    // with disputed money stays spendable.
    expect(decidePaymentEvent('PENDING', 'charge.refunded', false))
      .not.toBe('IGNORE_OUT_OF_ORDER');
  });

  it('DEFECT (round2-C6): charge.refunded then refund.created for the SAME refund does not double-count', () => {
    // charge.refunded first records a 5000 delta under the charge id.
    // refund.created for the same money then arrives; its providerRef
    // (refund id) was never recorded, so the target adds amount again.
    expect(refundTargetTotalCents({
      eventType: 'refund.created', obj: { amount: 5000 },
      paymentAmountCents: 10000, alreadyRecordedCents: 5000,
      providerRefAlreadyRecorded: false,
    })).toBe(5000);
  });

  function paymentsService(prisma: Rec): PaymentsService {
    return new PaymentsService(
      prisma as never,
      { isConfigured: true, currency: 'usd' } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
  }

  it('DEFECT (round2-C7): refund idempotent replay of a FAILED refund retries instead of returning the failure forever', async () => {
    // Fixed keys (order-cancel:<id>, event-cancel:<id>) make this
    // permanent: first provider attempt fails, every retry replays the
    // FAILED row and no money ever moves.
    // Faithful fake of the retry path: FAILED row is claimed back to
    // PENDING under the payment lock, provider is called again with
    // the same scoped key, row lands SUCCEEDED.
    const refundRow: Rec = {
      id: 'r1', paymentId: 'pay1', amountCents: 5000,
      status: 'FAILED', providerRef: null,
      idempotencyKey: 'pay1:order-cancel:o1',
    };
    const payment: Rec = {
      id: 'pay1', status: 'PAID', provider: 'STRIPE',
      providerRef: 'pi_123', amountCents: 10000, currency: 'USD',
      orderId: 'o1', reservationId: null, refunds: [refundRow],
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'pay1' }]),
      payment: {
        findUnique: jest.fn(async () => payment),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      refund: {
        updateMany: jest.fn(async (args: Rec) => {
          const where = args.where as Rec;
          if (where.status !== refundRow.status) return { count: 0 };
          Object.assign(refundRow, args.data as Rec);
          return { count: 1 };
        }),
        findMany: jest.fn(async () =>
          refundRow.status === 'SUCCEEDED' ? [{ amountCents: 5000 }] : []),
      },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservation: { updateMany: jest.fn(async () => ({ count: 0 })) },
      giftCard: { updateMany: jest.fn(async () => ({ count: 0 })) },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      refund: {
        findUnique: jest.fn(async () => refundRow),
        updateMany: (tx.refund as Rec).updateMany,
      },
      $transaction: txOf(tx),
    };
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true, currency: 'usd',
        getClient: () => ({
          refunds: { create: jest.fn(async () => ({ id: 're_123' })) },
        }),
      } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const out = await service.refund('pay1', {
      amountCents: 5000, reason: 'cancel', idempotencyKey: 'order-cancel:o1',
    }).catch((err: unknown) => ({ status: `threw:${String(err)}` }));
    expect(out.status).toBe('SUCCEEDED');
  });

  it('DEFECT (round2-C8): applySucceeded serializes on the aggregate (order) row, not just the payment CAS', async () => {
    // Two different payments for one order succeeding concurrently:
    // each CASes its own payment row, then both read order
    // paymentStatus=PENDING / otherPaid=null (the other's PAID update is
    // uncommitted) and both keep the money — no auto-refund. Same shape
    // resurrects a just-cancelled order/reservation via the unconditional
    // tx.order.update / tx.reservation.update. Fix: SELECT ... FOR
    // UPDATE the aggregate row (or CAS its paymentStatus) before deciding.
    const orderUpdate = jest.fn(async () => ({}));
    const orderUpdateMany = jest.fn(async () => ({ count: 1 }));
    const queryRaw = jest.fn(async (_strings: TemplateStringsArray) => [] as Rec[]);
    const tx: Rec = {
      $queryRaw: queryRaw,
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'pay1', purpose: 'ORDER', orderId: 'o1', amountCents: 5000,
          provider: 'STRIPE', reservationId: null, giftCardId: null,
          eventBookingId: null, enquiryId: null, providerRef: 'pi_1',
          currency: 'usd',
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findFirst: jest.fn(async () => null),
      },
      paymentAttempt: { updateMany: jest.fn(async () => ({ count: 1 })) },
      order: {
        findUnique: jest.fn(async () => ({
          id: 'o1', code: 'EO-ORD-1000', status: 'NEW', paymentStatus: 'PENDING',
        })),
        update: orderUpdate,
        updateMany: orderUpdateMany,
      },
    };
    const service = paymentsService({ $transaction: txOf(tx) });
    await service.applySucceeded('pay1', 'webhook:payment_intent.succeeded');
    const lockedOrder = queryRaw.mock.calls.some((call) =>
      String((call[0] as TemplateStringsArray).join('')).includes('"Order"'));
    expect(lockedOrder || orderUpdateMany.mock.calls.length > 0).toBe(true);
    expect(orderUpdate).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------ reservations
describe('reservation deposit-hold expiry', () => {
  it('DEFECT (round2-C9): expiring a hold with partial deposit credit enqueues a refund of the paid part', async () => {
    // Modify can leave credit>0 with additionalDue>0 (status PENDING,
    // depositStatus PENDING). If the additional deposit is never paid,
    // expireHolds cancels and sets depositStatus=UNPAID with no refund
    // event — the already-paid portion is stranded.
    const enqueue = jest.fn(async () => undefined);
    const outboxCreate = jest.fn(async () => ({}));
    const tx: Rec = {
      reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservationTable: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservationStatusHistory: { create: jest.fn(async () => ({})) },
      outboxEvent: {
        deleteMany: jest.fn(async () => ({ count: 0 })),
        create: outboxCreate,
        findMany: jest.fn(async () => []),
      },
      payment: {
        findMany: jest.fn(async () => [{ amountCents: 2500, refunds: [] }]),
      },
    };
    const prisma: Rec = {
      reservation: {
        findMany: jest.fn(async () => [{ id: 'r1', code: 'EO-RES-1000-ABCD' }]),
      },
      payment: {
        findMany: jest.fn(async () => [{ amountCents: 2500, refunds: [] }]),
      },
      $transaction: txOf(tx),
    };
    const service = new ReservationsService(
      prisma as never, {} as never, { enqueue } as never,
    );
    await service.expireHolds(new Date());
    const emitted = JSON.stringify([
      ...enqueue.mock.calls, ...outboxCreate.mock.calls,
    ]);
    expect(emitted).toContain('reservation.deposit_refund_requested');
  });
});

// ---------------------------------------------------------------- waitlist
describe('waitlist claim / extend / seat', () => {
  const policyRows = [{
    locationId: 'loc1', isActive: true, waitlistHoldMinutes: 10,
    waitlistExtensionMinutes: 5, defaultDurationMinutes: 105,
    updatedAt: new Date(),
  }];
  function waitlistFakes(entry: Rec, updated: Rec) {
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: entry.id }]),
      $executeRaw: jest.fn(async () => 1),
      waitlistEntry: {
        findUnique: jest.fn(async () => entry),
        findUniqueOrThrow: jest.fn(async () => updated),
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 1 })),
        update: jest.fn(async () => updated),
      },
      reservationPolicy: { findMany: jest.fn(async () => policyRows) },
      restaurantTable: { findMany: jest.fn(async () => []) },
      reservationTable: { findMany: jest.fn(async () => []) },
      outboxEvent: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      waitlistEntry: { count: jest.fn(async () => 0) },
      location: { findUnique: jest.fn(async () => ({ walkInWaitMinutes: 25 })) },
      outboxEvent: { findFirst: jest.fn(async () => null) },
    };
    return { tx, service: new WaitlistService(prisma as never) };
  }
  const baseEntry: Rec = {
    id: 'w1', locationId: 'loc1', areaId: null, area: null, partySize: 2,
    guestName: 'Jane', guestPhone: '+12125550123', preferredWindow: 'ASAP',
    occasion: null, allergyNote: null, smsConsent: true,
    joinedAt: new Date(), notifiedAt: null, claimedAt: null,
    seatedAt: null, holdExpiresAt: null,
  };

  it('DEFECT (round2-C10): seat with no fitting free table does not mark the party SEATED unassigned', async () => {
    const entry = { ...baseEntry, status: 'WAITING' };
    const { service } = waitlistFakes(entry, {
      ...entry, status: 'SEATED', seatedAt: new Date(),
    });
    await expect(service.seat('w1')).rejects.toThrow(/table/i);
  });

  it('DEFECT (round2-C11): extend cannot resurrect an already-expired hold', async () => {
    // No holdExpiresAt > now check: after the deadline (before the
    // sweep runs, table possibly re-notified to the next party) the
    // guest extends and two parties believe they hold the table.
    const now = Date.now();
    const entry = {
      ...baseEntry, status: 'NOTIFIED',
      notifiedAt: new Date(now - 11 * 60_000),
      holdExpiresAt: new Date(now - 60_000),
    };
    const { service } = waitlistFakes(entry, {
      ...entry, holdExpiresAt: new Date(now + 4 * 60_000),
    });
    await expect(service.extend('w1', '+12125550123')).rejects.toThrow(/expired/i);
  });
});

// ------------------------------------------------------------------ events
describe('event seat capacity', () => {
  it('seatsLeft never goes negative; sold-out booking without waitlist is refused', async () => {
    expect(seatsLeft(10, 12)).toBe(0);
    const create = jest.fn(async () => ({}));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      event: {
        findFirst: jest.fn(async () => ({
          id: 'evt1', title: 'Tasting', status: 'PUBLISHED',
          startsAt: new Date(Date.now() + 7 * 24 * 3600_000),
          capacity: 10, isFree: false,
          tiers: [{ id: 't1', priceCents: 5000, capacity: null, isActive: true, sortOrder: 0 }],
        })),
      },
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: 10 } })),
        findFirst: jest.fn(async () => null),
        count: jest.fn(async () => 0),
        create,
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      eventBooking: { findMany: jest.fn(async () => []) },
      $transaction: txOf(tx),
    };
    const service = new EventsService(prisma as never, {} as never);
    await expect(service.book('evt1', {
      guestName: 'Jane', guestEmail: 'jane@example.com',
      guestPhone: '+12125550123', quantity: 2,
    })).rejects.toThrow(/sold out|seat/i);
    expect(create).not.toHaveBeenCalled();
  });

  it('DEFECT (round2-C12): tier capacity cannot be lowered below already-booked seats', async () => {
    // adminUpdate checks event capacity (outside the lock, still racy)
    // but adminUpdateTier checks nothing and takes no event row lock,
    // so booked > capacity is reachable sequentially, not just by race.
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      eventTier: {
        update: jest.fn(async ({ data }: { data: Rec }) => ({
          id: 't1', eventId: 'evt1', priceCents: 5000, ...data,
        })),
      },
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: 8 } })),
        count: jest.fn(async () => 8),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      eventTier: {
        findUnique: jest.fn(async () => ({
          id: 't1', eventId: 'evt1', capacity: 10, priceCents: 5000,
        })),
      },
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: 8 } })),
        count: jest.fn(async () => 8),
      },
      $transaction: txOf(tx),
    };
    const service = new EventsService(prisma as never, {} as never);
    await expect(service.adminUpdateTier('t1', { capacity: 5 }, 'admin1'))
      .rejects.toThrow(/capacity|booked/i);
  });
});

// ------------------------------------------------- idempotency + outbox
describe('idempotency-key handling', () => {
  it('scope is actor-bound', () => {
    expect(actorScope('orders.create', 'u1')).toBe('orders.create:user:u1');
    expect(actorScope('orders.create', undefined)).toBe('orders.create:guest');
  });

  it('DEFECT (round2-C13): same JSON body with different key order hashes identically', () => {
    // JSON.stringify is insertion-ordered, so a legitimate retry that
    // serializes keys in another order gets a false 409
    // IDEMPOTENCY_CONFLICT instead of the replayed response.
    expect(hashRequestBody({ a: 1, b: { c: 2, d: 3 } }))
      .toBe(hashRequestBody({ b: { d: 3, c: 2 }, a: 1 }));
  });

  function interceptor(existing: Rec, updateManyCount = 0) {
    const prisma: Rec = {
      idempotencyRecord: {
        create: jest.fn(async () => {
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002', clientVersion: 'test',
          });
        }),
        findUnique: jest.fn(async () => existing),
        updateMany: jest.fn(async () => ({ count: updateManyCount })),
        update: jest.fn(async () => ({})),
        delete: jest.fn(async () => ({})),
      },
    };
    const reflector = { get: jest.fn(() => 'orders.create') };
    return new IdempotencyInterceptor(reflector as never, prisma as never);
  }
  const ctx = {
    getHandler: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({
        headers: { 'idempotency-key': 'k1' }, body: { a: 1 }, user: { id: 'u1' },
      }),
      getResponse: () => ({ status: jest.fn(), statusCode: 201 }),
    }),
  } as never;
  const next = { handle: jest.fn(() => of({ ok: true })) };

  it('concurrent duplicate while the winner is in progress gets 409, handler not re-run', async () => {
    const service = interceptor({
      id: 'r1', requestHash: hashRequestBody({ a: 1 }),
      responseStatus: null, responseBody: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(lastValueFrom(service.intercept(ctx, next as never)))
      .rejects.toThrow(/in progress/);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('expired-record reuse is CAS-claimed: losing the claim gets 409', async () => {
    const service = interceptor({
      id: 'r1', requestHash: 'old', responseStatus: 201, responseBody: {},
      expiresAt: new Date(Date.now() - 60_000),
    }, 0);
    await expect(lastValueFrom(service.intercept(ctx, next as never)))
      .rejects.toThrow(/in progress/);
  });
});

describe('outbox claiming', () => {
  function outboxFakes() {
    const claimSql: string[] = [];
    const completion = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const tx: Rec = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        claimSql.push(strings.join(''));
        return [{ id: 'e1' }];
      }),
      outboxEvent: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [{
          id: 'e1', eventType: 'x.y', aggregateType: 'A', aggregateId: 'a1',
          payload: {}, attempts: 0,
        }]),
      },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      outboxEvent: { updateMany: completion },
    };
    const service = new OutboxService(prisma as never);
    service.registerHandler('x.y', jest.fn(async () => undefined));
    return { service, claimSql, completion };
  }

  it('claim uses FOR UPDATE SKIP LOCKED', async () => {
    const { service, claimSql } = outboxFakes();
    await service.drain(1);
    expect(claimSql.join(' ')).toContain('SKIP LOCKED');
  });

  it('DEFECT (round2-C14): completion is fenced to the claim, so a stale-reclaimed event cannot be double-delivered', async () => {
    // Claim sets PROCESSING with no claim token/heartbeat. A batch of
    // 50 sequential handlers (30s timeout each) keeps later events
    // PROCESSING past the 10-minute stale window, so a second drainer
    // reclaims and delivers them again; both finishers then CAS on
    // status=PROCESSING only. Completion must fence on the claim
    // (e.g. updatedAt/token captured at claim time) and/or the claim
    // must heartbeat.
    const { service, completion } = outboxFakes();
    await service.drain(1);
    const where = (completion.mock.calls[0]![0] as Rec).where as Rec;
    const fenced = Object.keys(where).some(
      (k) => k !== 'id' && k !== 'status',
    );
    expect(fenced).toBe(true);
  });
});

// ------------------------------------------------------------------- promo
describe('promo usage limits (pure evaluation)', () => {
  it('usageLimit reached is rejected before any increment', () => {
    const out = evaluatePromo({
      code: 'X', type: 'PERCENT', percentOff: 10, amountOffCents: null,
      minSubtotalCents: 0, maxDiscountCents: null, startsAt: null,
      endsAt: null, usageLimit: 5, usedCount: 5, isActive: true,
      deletedAt: null,
    } as never, { subtotalCents: 10000 });
    expect(out.valid).toBe(false);
  });
});
