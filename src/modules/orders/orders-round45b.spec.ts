/**
 * Round 45B: dedicated order-refund outbox event (proper backstop).
 *
 * Round 44C left order-cancel refunds inline-complete and
 * unbounded because order.cancelled is notification-only. Now
 * the cancel transaction enqueues order.refund_requested when
 * captured siblings exist, HTTP/job inline attempts are
 * budget-capped (first slice always starts), the handler
 * time-boxes its slice loop and defers a remainder to a fresh
 * event copy without burning an attempt, slice failures throw
 * for backoff redelivery, REFUND_FAILED is set on failure and
 * reconciled on eventual success, and a bounded sweep
 * re-enqueues pre-event REFUND_FAILED/PENDING cancels that
 * payments.reconcile-stale cannot see.
 */
import { Logger } from '@nestjs/common';
import { JOB_TIMEOUT_MS, TICK_BUDGET_MS } from '../../common/jobs/jobs.service';
import { EVENT_NOTIFICATIONS, OUTBOX_EVENT_ACKS } from '../notifications/notifications.types';
import {
  HTTP_INLINE_REFUND_BUDGET_MS,
  STRIPE_CALL_WORST_CASE_MS,
} from '../payments/payments-shared';
import {
  ORDER_REFUND_BACKFILL_CANDIDATE_CAP,
  ORDER_REFUND_BACKFILL_ENQUEUE_CAP,
  ORDER_REFUND_BACKFILL_MIN_AGE_MS,
  ORDER_REFUND_EVENT,
  ORDER_REFUND_HANDLER_TIMEOUT_MS,
  ORDER_REFUND_INLINE_BUDGET_MS,
  OrderRefundService,
} from './order-refund.service';
import { OrdersCheckoutCommands } from './orders-checkout.commands';
import { OrdersLifecycleCommands } from './orders-lifecycle.commands';
import { OrdersService } from './orders.service';

type Rec = Record<string, unknown>;

describe('round45B handler timeout arithmetic', () => {
  it('derives the timeout from slice budget + Stripe worst case + DB margin', () => {
    expect(ORDER_REFUND_INLINE_BUDGET_MS).toBe(60_000);
    expect(STRIPE_CALL_WORST_CASE_MS).toBe(61_000);
    expect(ORDER_REFUND_HANDLER_TIMEOUT_MS).toBe(60_000 + 61_000 + 30_000);
    // Outbox stage cap + one handler overshoot stays in the tick.
    expect(JOB_TIMEOUT_MS + ORDER_REFUND_HANDLER_TIMEOUT_MS).toBeLessThanOrEqual(TICK_BUDGET_MS);
    expect(TICK_BUDGET_MS).toBe(480_000);
  });

  it('pins the HTTP inline budget and backfill bounds', () => {
    expect(HTTP_INLINE_REFUND_BUDGET_MS).toBe(10_000);
    expect(ORDER_REFUND_BACKFILL_MIN_AGE_MS).toBe(15 * 60_000);
    expect(ORDER_REFUND_BACKFILL_CANDIDATE_CAP).toBe(50);
    expect(ORDER_REFUND_BACKFILL_ENQUEUE_CAP).toBe(10);
    expect(ORDER_REFUND_BACKFILL_ENQUEUE_CAP).toBeLessThan(ORDER_REFUND_BACKFILL_CANDIDATE_CAP);
  });
});

describe('round45B ack registration', () => {
  it('is ack-registered, not notification-mapped (no double guest mail)', () => {
    expect(ORDER_REFUND_EVENT).toBe('order.refund_requested');
    expect(OUTBOX_EVENT_ACKS[ORDER_REFUND_EVENT]).toBeDefined();
    expect(OUTBOX_EVENT_ACKS[ORDER_REFUND_EVENT]!.length).toBeGreaterThan(20);
    expect(EVENT_NOTIFICATIONS[ORDER_REFUND_EVENT]).toBeUndefined();
  });

  it('OrdersService registers the handler with the explicit timeout', () => {
    const registerHandler = jest.fn();
    const service = new OrdersService(
      {} as never,
      {} as never,
      { get: jest.fn() } as never,
      { registerHandler } as never,
      { register: jest.fn() } as never,
    );
    service.onModuleInit();
    expect(registerHandler).toHaveBeenCalledWith(ORDER_REFUND_EVENT, expect.any(Function), {
      timeoutMs: ORDER_REFUND_HANDLER_TIMEOUT_MS,
    });
  });
});

// ------------------------------------------------------- handler rig
function capturedPayment(id: string, over: Rec = {}): Rec {
  return { id, status: 'PAID', amountCents: 3000, refunds: [], ...over };
}

function refundRig(captured: Rec[], refundImpl: (paymentId: string) => Promise<Rec>) {
  const orderUpdate = jest.fn(async (_arg: Rec) => ({}));
  const orderUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const outboxCreate = jest.fn(async (_arg: Rec) => ({}));
  const prisma: Rec = {
    payment: { findMany: jest.fn(async () => captured) },
    order: {
      // Round 47C: handler re-reads status/reason from the row.
      findUnique: jest.fn(async () => ({
        status: 'CANCELLED',
        cancelReason: 'guest cancelled',
      })),
      update: orderUpdate,
      updateMany: orderUpdateMany,
    },
    outboxEvent: { create: outboxCreate },
  };
  const refund = jest.fn(async (paymentId: string, _dto: Rec, _actorId?: string) =>
    refundImpl(paymentId),
  );
  const service = new OrderRefundService(
    prisma as never,
    { refund } as never,
    new Logger('round45b'),
  );
  return { service, refund, orderUpdate, orderUpdateMany, outboxCreate };
}

const payload = { orderId: 'o1', code: 'EO-ORD-1000', reason: 'guest cancelled' };
const succeeded = (paymentId: string) => ({
  refundId: `re-${paymentId}`,
  paymentId,
  amountCents: 3000,
  status: 'SUCCEEDED',
  providerRef: 're_x',
  stub: false,
});

describe('round45B handler deferral and dedupe', () => {
  afterEach(() => jest.restoreAllMocks());

  it('defers slices past the budget to a fresh event copy, no throw', async () => {
    let clock = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const rig = refundRig(
      [capturedPayment('pay-1'), capturedPayment('pay-2'), capturedPayment('pay-3')],
      async (paymentId) => {
        clock += 70_000; // one slow provider slice eats the budget
        return succeeded(paymentId);
      },
    );
    const result = await rig.service.processOrderRefund(payload);
    // First slice always starts; the rest defer, not burn attempts.
    expect(rig.refund).toHaveBeenCalledTimes(1);
    expect(result.deferred).toBe(true);
    expect(result.refundPending).toBe(true);
    expect(rig.outboxCreate).toHaveBeenCalledTimes(1);
    expect(rig.outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        aggregateType: 'Order',
        aggregateId: 'o1',
        eventType: ORDER_REFUND_EVENT,
        // Round 47C: deferral copy is stripped to the minimal
        // payload (no code / free-text reason).
        payload: { orderId: 'o1' },
      }),
    });
    // Flag left for the delivery that finishes the slices.
    expect(rig.orderUpdateMany).not.toHaveBeenCalled();
  });

  it('redelivery after success is a no-op (same per-payment key)', async () => {
    const captured = [capturedPayment('pay-1')];
    const rig = refundRig(captured, async (paymentId) => {
      // Simulate the payments module recording the refund.
      captured[0] = capturedPayment('pay-1', {
        status: 'REFUNDED',
        refunds: [{ amountCents: 3000, status: 'SUCCEEDED' }],
      });
      return succeeded(paymentId);
    });
    const first = await rig.service.processOrderRefund(payload);
    const second = await rig.service.processOrderRefund(payload);
    expect(rig.refund).toHaveBeenCalledTimes(1);
    expect((rig.refund.mock.calls[0]![1] as Rec).idempotencyKey).toBe('order-cancel:o1');
    expect(first.refundPending).toBe(false);
    expect(second.refunds).toEqual([]);
    expect(second.refundPending).toBe(false);
  });

  it('slice failure throws for backoff and sets REFUND_FAILED', async () => {
    const rig = refundRig(
      [capturedPayment('pay-1'), capturedPayment('pay-2')],
      async (paymentId) => {
        if (paymentId === 'pay-1') throw new Error('provider down');
        return succeeded(paymentId);
      },
    );
    await expect(rig.service.processOrderRefund(payload)).rejects.toThrow(/will retry/);
    // Remaining slices still attempted inside the budget.
    expect(rig.refund).toHaveBeenCalledTimes(2);
    expect(rig.orderUpdate).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { refundStatus: 'REFUND_FAILED' },
    });
    expect(rig.outboxCreate).not.toHaveBeenCalled();
  });

  it('eventual success clears REFUND_FAILED to REFUNDED (guarded)', async () => {
    const rig = refundRig([capturedPayment('pay-1')], async (paymentId) => succeeded(paymentId));
    const result = await rig.service.processOrderRefund(payload);
    expect(result.refundPending).toBe(false);
    expect(rig.orderUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'o1',
        OR: [
          { refundStatus: null },
          {
            refundStatus: {
              in: ['REFUND_FAILED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED'],
            },
          },
        ],
      },
      data: { refundStatus: 'REFUNDED' },
    });
  });

  it('provider-PENDING slice reconciles to REFUND_PENDING, not REFUNDED', async () => {
    const rig = refundRig([capturedPayment('pay-1')], async (paymentId) => ({
      ...succeeded(paymentId),
      status: 'PENDING',
    }));
    const result = await rig.service.processOrderRefund(payload);
    expect(result.refundPending).toBe(true);
    expect(rig.orderUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { refundStatus: 'REFUND_PENDING' } }),
    );
  });

  it('flag-stuck redelivery with only REFUNDED siblings clears the flag', async () => {
    const rig = refundRig(
      [
        capturedPayment('pay-1', {
          status: 'REFUNDED',
          refunds: [{ amountCents: 3000, status: 'SUCCEEDED' }],
        }),
      ],
      async (paymentId) => succeeded(paymentId),
    );
    const result = await rig.service.processOrderRefund(payload);
    expect(rig.refund).not.toHaveBeenCalled();
    expect(result.refundPending).toBe(false);
    expect(rig.orderUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { refundStatus: 'REFUNDED' } }),
    );
  });
});

// ------------------------------------------------------- HTTP cancel rig
describe('round45B HTTP cancel budget deferral', () => {
  afterEach(() => jest.restoreAllMocks());

  it('enqueues the backstop in the tx and defers past the HTTP budget', async () => {
    let clock = 2_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const captured = [capturedPayment('pay-1'), capturedPayment('pay-2'), capturedPayment('pay-3')];
    const order: Rec = {
      id: 'o1',
      code: 'EO-ORD-1000',
      status: 'NEW',
      version: 1,
      paymentStatus: 'PAID',
      refundStatus: null,
      giftCardId: null,
      giftCardAppliedCents: 0,
      userId: null,
      pointsRedeemed: 0,
      promoCodeId: null,
      guestName: 'Jane',
      guestPhone: '+12125550123',
      guestEmail: null,
      totalCents: 3000,
      items: [],
      payments: captured.map((c) => ({ id: c.id })),
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'o1' }]),
      order: {
        findUnique: jest.fn(async () => order),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: jest.fn(async () => ({ ...order, status: 'CANCELLED' })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const outboxCreate = jest.fn(async (_arg: Rec) => ({}));
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
      payment: { findMany: jest.fn(async () => captured) },
      order: {
        findUnique: jest.fn(async () => ({ ...order, status: 'CANCELLED' })),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      outboxEvent: { create: outboxCreate },
    };
    const enqueue = jest.fn(async (_tx: Rec, _event: Rec) => undefined);
    const refund = jest.fn(async (paymentId: string, _dto: Rec) => {
      clock += HTTP_INLINE_REFUND_BUDGET_MS + 1_000;
      return succeeded(paymentId);
    });
    const lifecycle = new OrdersLifecycleCommands(
      prisma as never,
      { refund } as never,
      { enqueue } as never,
      new Logger('round45b-http'),
      {} as never,
      { serialize: (o: Rec) => ({ id: o.id, status: o.status }) } as never,
    );
    const result = await lifecycle.cancelOrder('o1', 'guest cancelled');
    // Backstop enqueued in the cancel transaction, alongside the
    // notification event.
    const eventTypes = enqueue.mock.calls.map((c) => (c[1] as Rec).eventType);
    expect(eventTypes).toEqual(['order.cancelled', ORDER_REFUND_EVENT]);
    // First slice starts, remainder defers to that event (no
    // fresh copy needed inline) and the response says so.
    expect(refund).toHaveBeenCalledTimes(1);
    expect(result.refunds).toHaveLength(1);
    expect(result.refundPending).toBe(true);
    expect(outboxCreate).not.toHaveBeenCalled();
  });

  it('expire-unpaid passes the inline budget explicitly (gate kept)', async () => {
    const now = new Date('2026-12-18T10:00:00.000Z');
    const cancelOrder = jest.fn(async (..._args: unknown[]) => ({}));
    const commands = new OrdersCheckoutCommands(
      {
        order: {
          findMany: jest.fn(async () => [
            {
              id: 'o1',
              status: 'NEW',
              paymentStatus: 'PENDING',
              totalCents: 3000,
              placedAt: new Date(now.getTime() - 90 * 60_000),
            },
          ]),
        },
      } as never,
      {} as never,
      {} as never,
      new Logger('round45b-expire'),
      {} as never,
      {} as never,
      { cancelOrder } as never,
    );
    await commands.expireUnpaidOrders(now);
    expect(cancelOrder).toHaveBeenCalledWith(
      'o1',
      'Payment not completed in time; order expired',
      undefined,
      { inlineRefundBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
    );
  });
});

// ------------------------------------------------------- backfill sweep
describe('round45B backfill sweep', () => {
  const NOW = new Date('2026-12-18T10:00:00.000Z');

  function backfillRig(candidates: Rec[], existingEvents: Rec[]) {
    const orderFindMany = jest.fn(async (_arg: Rec) => candidates);
    const outboxCreate = jest.fn(async (_arg: Rec) => ({}));
    const prisma: Rec = {
      order: { findMany: orderFindMany },
      outboxEvent: {
        findMany: jest.fn(async () => existingEvents),
        create: outboxCreate,
      },
    };
    const service = new OrderRefundService(
      prisma as never,
      { refund: jest.fn() } as never,
      new Logger('round45b-backfill'),
    );
    return { service, orderFindMany, outboxCreate };
  }

  const candidate = (id: string, payments: Rec[]): Rec => ({
    id,
    code: `EO-${id}`,
    cancelReason: 'guest cancelled',
    payments,
  });
  const paid = (id: string, refunds: Rec[] = []): Rec => ({
    id,
    status: 'PAID',
    amountCents: 3000,
    refunds,
  });

  it('re-enqueues only orders with no live/dead-letter backstop', async () => {
    const rig = backfillRig(
      [
        candidate('pre-event', [paid('p1')]),
        candidate('live-event', [paid('p2')]),
        candidate('dead-letter', [paid('p3')]),
        candidate('sent-flag-stuck', [
          {
            id: 'p4',
            status: 'REFUNDED',
            amountCents: 3000,
            refunds: [{ amountCents: 3000, status: 'SUCCEEDED' }],
          },
        ]),
        candidate('provider-pending', [paid('p5', [{ amountCents: 3000, status: 'PENDING' }])]),
        candidate('no-captured', []),
      ],
      [{ aggregateId: 'live-event' }, { aggregateId: 'dead-letter' }],
    );
    const result = await rig.service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(2);
    const enqueuedIds = rig.outboxCreate.mock.calls.map(
      (c) => ((c[0] as Rec).data as Rec).aggregateId,
    );
    expect(enqueuedIds).toEqual(['pre-event', 'sent-flag-stuck']);
    // Selection is bounded and age-gated.
    const arg = rig.orderFindMany.mock.calls[0]![0] as Rec;
    expect(arg.take).toBe(ORDER_REFUND_BACKFILL_CANDIDATE_CAP);
    expect((arg.where as Rec).refundStatus).toEqual({
      in: ['REFUND_FAILED', 'REFUND_PENDING'],
    });
    expect(((arg.where as Rec).cancelledAt as Rec).lt).toEqual(
      new Date(NOW.getTime() - ORDER_REFUND_BACKFILL_MIN_AGE_MS),
    );
  });

  it('caps enqueues per run', async () => {
    const candidates = Array.from({ length: 15 }, (_, i) => candidate(`o${i}`, [paid(`p${i}`)]));
    const rig = backfillRig(candidates, []);
    const result = await rig.service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(ORDER_REFUND_BACKFILL_ENQUEUE_CAP);
    expect(rig.outboxCreate).toHaveBeenCalledTimes(ORDER_REFUND_BACKFILL_ENQUEUE_CAP);
  });
});
