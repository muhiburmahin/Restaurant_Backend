/**
 * Round 44C: orders.expire-unpaid time-box + order-cancel inline
 * refund honesty.
 *
 * The sweep took up to 100 candidates and cancelOrder refunds
 * captured sibling payments synchronously (one Stripe slice up
 * to 61s), so one tick could outlive the 5m job stage cap by
 * hours of provider time. Starts are now gated inside
 * ORDER_EXPIRE_UNPAID_BUDGET_MS (first eligible candidate always
 * starts; the rest stay untouched and eligible next tick,
 * oldest first, deferred count logged/returned).
 *
 * Round 45B superseded the cancel-loop half: orders now have
 * an outbox refund backstop (order.refund_requested), so the
 * inline attempt is budget-capped and a remainder defers to
 * the handler (see orders-round45b.spec). The rig below gives
 * the cancel transaction its captured siblings so the backstop
 * event is enqueued; instant mock slices still all finish
 * inside the inline budget.
 */
import { Logger } from '@nestjs/common';
import { JOB_TIMEOUT_MS, TICK_BUDGET_MS } from '../../common/jobs/jobs.service';
import {
  HTTP_INLINE_REFUND_BUDGET_MS,
  STRIPE_CALL_WORST_CASE_MS,
} from '../payments/payments-shared';
import {
  ORDER_EXPIRE_UNPAID_BUDGET_MS,
  ORDER_EXPIRE_UNPAID_DB_MARGIN_MS,
  OrdersCheckoutCommands,
} from './orders-checkout.commands';
import { OrdersLifecycleCommands } from './orders-lifecycle.commands';

type Rec = Record<string, unknown>;

/** REQUEST_TIMEOUT_MS default (src/config/env.schema.ts). */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

describe('round44C expire-unpaid budget arithmetic', () => {
  it('leaves room for one in-flight refund slice inside the job timeout', () => {
    expect(
      ORDER_EXPIRE_UNPAID_BUDGET_MS + STRIPE_CALL_WORST_CASE_MS + ORDER_EXPIRE_UNPAID_DB_MARGIN_MS,
    ).toBe(JOB_TIMEOUT_MS);
    expect(ORDER_EXPIRE_UNPAID_BUDGET_MS).toBe(209_000);
    expect(ORDER_EXPIRE_UNPAID_BUDGET_MS).toBeGreaterThan(0);
    // Stage cap + one handler overshoot stays inside the tick.
    expect(JOB_TIMEOUT_MS).toBeLessThan(TICK_BUDGET_MS);
  });

  it('pins the HTTP inline refund budget and its stated residual', () => {
    expect(HTTP_INLINE_REFUND_BUDGET_MS).toBe(10_000);
    // One slice alone already outlives the default request
    // timeout: the budget bounds the loop, it cannot make the
    // first slice fit — that residual is documented, not hidden.
    expect(STRIPE_CALL_WORST_CASE_MS).toBeGreaterThan(DEFAULT_REQUEST_TIMEOUT_MS);
    expect(HTTP_INLINE_REFUND_BUDGET_MS + STRIPE_CALL_WORST_CASE_MS).toBe(71_000);
  });
});

// ------------------------------------------------------- expire rig
const NOW = new Date('2026-12-18T10:00:00.000Z');

function candidate(id: string, ageMinutes: number, paymentStatus = 'PENDING') {
  return {
    id,
    status: 'NEW',
    paymentStatus,
    totalCents: 3000,
    placedAt: new Date(NOW.getTime() - ageMinutes * 60_000),
  };
}

function expireRig(candidates: Rec[], advanceMsPerCancel: number) {
  let clock = NOW.getTime();
  const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  const cancelOrder = jest.fn(async (_id: string, _reason: string) => {
    clock += advanceMsPerCancel;
    return {};
  });
  const findMany = jest.fn(async (_arg: Rec) => candidates);
  const logger = new Logger('round44c-orders');
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const commands = new OrdersCheckoutCommands(
    { order: { findMany } } as never,
    {} as never,
    {} as never,
    logger,
    {} as never,
    {} as never,
    { cancelOrder } as never,
  );
  return { commands, cancelOrder, findMany, warn, nowSpy };
}

describe('round44C expire-unpaid deferral', () => {
  afterEach(() => jest.restoreAllMocks());

  it('starts orders only inside the budget, oldest first, defers the rest untouched', async () => {
    // Each cancel burns 150s of provider/DB time: starts at 0s
    // and 150s are inside the 209s budget, the third start at
    // 300s is not — it is deferred, not started.
    const { commands, cancelOrder, warn } = expireRig(
      [candidate('o1', 90), candidate('o2', 80), candidate('o3', 70)],
      150_000,
    );
    const result = await commands.expireUnpaidOrders(NOW);
    expect(result).toEqual({ cancelled: 2, deferred: 1 });
    expect(cancelOrder.mock.calls.map((c) => c[0])).toEqual(['o1', 'o2']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 candidate(s) deferred'));
  });

  it('always starts the first eligible candidate, even with a zero budget', async () => {
    const { commands, cancelOrder } = expireRig(
      [candidate('o1', 90), candidate('o2', 80), candidate('o3', 70)],
      0,
    );
    const result = await commands.expireUnpaidOrders(NOW, 0);
    expect(result).toEqual({ cancelled: 1, deferred: 2 });
    expect(cancelOrder.mock.calls.map((c) => c[0])).toEqual(['o1']);
  });

  it('fast cancels all run and defer nothing', async () => {
    const { commands, cancelOrder, warn } = expireRig(
      [candidate('o1', 90), candidate('o2', 80), candidate('o3', 70)],
      1_000,
    );
    const result = await commands.expireUnpaidOrders(NOW);
    expect(result).toEqual({ cancelled: 3, deferred: 0 });
    expect(cancelOrder).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('ineligible candidates neither consume the progress slot nor count as deferred', async () => {
    // o1 is inside its unpaid TTL (not expired): the gate must
    // not treat it as the guaranteed first start, and the
    // deferred count covers only eligible remainder rows.
    const { commands, cancelOrder } = expireRig(
      [candidate('o1', 10), candidate('o2', 90), candidate('o3', 10), candidate('o4', 80)],
      0,
    );
    const result = await commands.expireUnpaidOrders(NOW, 0);
    expect(result).toEqual({ cancelled: 1, deferred: 1 });
    expect(cancelOrder.mock.calls.map((c) => c[0])).toEqual(['o2']);
  });

  it('a failed cancel still counts as started but does not block the sweep', async () => {
    const { commands, cancelOrder } = expireRig([candidate('o1', 90), candidate('o2', 80)], 1_000);
    cancelOrder.mockRejectedValueOnce(new Error('raced with payment'));
    const result = await commands.expireUnpaidOrders(NOW);
    expect(result).toEqual({ cancelled: 1, deferred: 0 });
    expect(cancelOrder).toHaveBeenCalledTimes(2);
  });
});

// ------------------------------------------------------- cancel rig
function cancelRig(captured: Rec[], refundImpl: (paymentId: string) => Promise<Rec>) {
  const order: Rec = {
    id: 'o1',
    code: 'EO-ORD-1000-AB12',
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
  const orderUpdate = jest.fn(async (_arg: Rec) => ({}));
  const prisma: Rec = {
    $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    payment: { findMany: jest.fn(async () => captured) },
    order: {
      findUnique: jest.fn(async () => ({ ...order, status: 'CANCELLED' })),
      update: orderUpdate,
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    outboxEvent: { create: jest.fn(async () => ({})) },
  };
  const refund = jest.fn(async (paymentId: string, _dto: Rec, _actorId?: string) =>
    refundImpl(paymentId),
  );
  const lifecycle = new OrdersLifecycleCommands(
    prisma as never,
    { refund } as never,
    { enqueue: jest.fn(async () => undefined) } as never,
    new Logger('round44c-cancel'),
    {} as never,
    { serialize: (o: Rec) => ({ id: o.id, status: o.status }) } as never,
  );
  return { lifecycle, refund, orderUpdate };
}

const capturedPayment = (id: string) => ({
  id,
  amountCents: 3000,
  refunds: [],
});

describe('round44C order-cancel inline refunds', () => {
  it('finishes every captured slice inline when inside the budget', async () => {
    const { lifecycle, refund } = cancelRig(
      [capturedPayment('pay-1'), capturedPayment('pay-2'), capturedPayment('pay-3')],
      async (paymentId) => ({
        refundId: `re-${paymentId}`,
        paymentId,
        amountCents: 3000,
        status: 'SUCCEEDED',
        providerRef: 're_x',
        stub: false,
      }),
    );
    const result = await lifecycle.cancelOrder('o1', 'guest cancelled');
    expect(refund).toHaveBeenCalledTimes(3);
    // Same fixed key per payment (scoped by the payments module).
    for (const call of refund.mock.calls) {
      expect((call[1] as Rec).idempotencyKey).toBe('order-cancel:o1');
    }
    expect(result.refunds).toHaveLength(3);
    expect(result.refundPending).toBe(false);
  });

  it('reports refundPending when the provider leaves a slice PENDING', async () => {
    const { lifecycle } = cancelRig([capturedPayment('pay-1')], async (paymentId) => ({
      refundId: 're-1',
      paymentId,
      amountCents: 3000,
      status: 'PENDING',
      providerRef: 're_x',
      stub: false,
    }));
    const result = await lifecycle.cancelOrder('o1', 'guest cancelled');
    expect(result.refundPending).toBe(true);
  });

  it('reports refundPending and flags REFUND_FAILED when a slice throws', async () => {
    const { lifecycle, refund, orderUpdate } = cancelRig(
      [capturedPayment('pay-1'), capturedPayment('pay-2')],
      async (paymentId) => {
        if (paymentId === 'pay-1') throw new Error('provider down');
        return {
          refundId: 're-2',
          paymentId,
          amountCents: 3000,
          status: 'SUCCEEDED',
          providerRef: 're_x',
          stub: false,
        };
      },
    );
    const result = await lifecycle.cancelOrder('o1', 'admin cancel', 'admin1');
    // One slice failing does not abandon the remaining slices.
    expect(refund).toHaveBeenCalledTimes(2);
    expect(result.refunds).toHaveLength(1);
    expect(result.refundPending).toBe(true);
    expect(orderUpdate).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { refundStatus: 'REFUND_FAILED' },
    });
  });

  it('no captured payment means no refund attempt and nothing pending', async () => {
    const { lifecycle, refund } = cancelRig([], async () => ({}));
    const result = await lifecycle.cancelOrder('o1', 'guest cancelled');
    expect(refund).not.toHaveBeenCalled();
    expect(result.refunds).toEqual([]);
    expect(result.refundPending).toBe(false);
  });
});
