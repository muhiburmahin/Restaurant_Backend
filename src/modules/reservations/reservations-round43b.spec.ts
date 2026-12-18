/**
 * Round 43B: reservations deposit Stripe handler timeout alignment.
 *
 * The deposit intent/refund outbox handlers were the last handlers
 * still at the 30s default while calling Stripe, where ONE call
 * runs up to 61s (20s client timeout x 3 SDK attempts + retry
 * sleep) and the refund handler loops an unbounded number of
 * payment slices — the drainer abandoned them mid-call, burned
 * attempts, and only idempotency keys absorbed the overlap. Now:
 * explicit timeouts derived from the exported Stripe worst-case
 * constants, the best-effort superseded-intent cancel is
 * single-attempt, the refund slice loop is time-boxed with the
 * remainder deferred to a fresh event (no attempt burn), and the
 * payments.reconcile-stale job budget leaves room for its
 * in-flight item inside the per-job timeout.
 */
import { Logger } from '@nestjs/common';
import {
  JOB_TIMEOUT_MS, TICK_BUDGET_MS,
} from '../../common/jobs/jobs.service';
import {
  OUTBOX_CLAIM_STALE_MS, OUTBOX_HANDLER_TIMEOUT_MS,
} from '../../common/outbox/outbox.service';
import { StripeService } from '../../integrations/stripe/stripe.service';
import {
  PAYMENT_INTENT_REUSE_WAIT_MS,
  STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS,
  STRIPE_CALL_TIMEOUT_MS,
  STRIPE_CALL_WORST_CASE_MS,
  STRIPE_MAX_NETWORK_RETRIES,
  STRIPE_RETRY_BACKOFF_WORST_CASE_MS,
} from '../payments/payments-shared';
import {
  RECONCILE_BUDGET_MS,
  RECONCILE_PAYMENT_BATCH_CAP,
  RECONCILE_REFUND_BATCH_CAP,
} from '../payments/payments-reconciliation';
import {
  DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS,
  DEPOSIT_INTENT_HANDLER_TIMEOUT_MS,
  DEPOSIT_REFUND_HANDLER_TIMEOUT_MS,
  DEPOSIT_REFUND_INLINE_BUDGET_MS,
  ReservationDepositService,
} from './reservation-deposit.service';
import { ReservationsService } from './reservations.service';
import {
  DEPOSIT_FORFEIT_EVENT,
  DEPOSIT_INTENT_EVENT,
  DEPOSIT_REFUND_EVENT,
  type DepositRefundPayload,
} from './reservations.types';

type Rec = Record<string, unknown>;

describe('round43B Stripe call worst-case accounting', () => {
  it('derives the per-call bound from the client timeout/retries', () => {
    expect(STRIPE_CALL_WORST_CASE_MS).toBe(
      (STRIPE_MAX_NETWORK_RETRIES + 1) * STRIPE_CALL_TIMEOUT_MS
      + STRIPE_RETRY_BACKOFF_WORST_CASE_MS,
    );
    expect(STRIPE_CALL_WORST_CASE_MS).toBe(61_000);
    // The old misalignment, stated: one call outlives the default.
    expect(STRIPE_CALL_WORST_CASE_MS)
      .toBeGreaterThan(OUTBOX_HANDLER_TIMEOUT_MS);
    expect(STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS)
      .toBe(STRIPE_CALL_TIMEOUT_MS);
  });

  it('pins the constants against the live Stripe client config', () => {
    // The config literals live in integrations/stripe; if they
    // change without the payments-wrapper constants following,
    // every handler timeout derived from them is wrong — fail
    // here instead of silently re-misaligning.
    const config = {
      get: (key: string) =>
        key === 'STRIPE_SECRET_KEY' ? 'sk_test_round43b' : 'usd',
    };
    const client = new StripeService(config as never).getClient();
    const field = (key: string) =>
      (client as unknown as {
        getApiField(k: string): unknown;
      }).getApiField(key);
    expect(field('timeout')).toBe(STRIPE_CALL_TIMEOUT_MS);
    expect(field('maxNetworkRetries')).toBe(STRIPE_MAX_NETWORK_RETRIES);
  });
});

describe('round43B deposit handler timeout arithmetic', () => {
  it('intent timeout covers 2 full calls + best-effort cancel + reuse wait + DB', () => {
    expect(DEPOSIT_INTENT_HANDLER_TIMEOUT_MS).toBe(
      2 * STRIPE_CALL_WORST_CASE_MS
      + STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS
      + PAYMENT_INTENT_REUSE_WAIT_MS
      + 30_000,
    );
    expect(DEPOSIT_INTENT_HANDLER_TIMEOUT_MS).toBe(174_000);
  });

  it('refund timeout covers the inline slice budget + one slice + DB', () => {
    expect(DEPOSIT_REFUND_HANDLER_TIMEOUT_MS).toBe(
      DEPOSIT_REFUND_INLINE_BUDGET_MS
      + STRIPE_CALL_WORST_CASE_MS
      + 30_000,
    );
    expect(DEPOSIT_REFUND_HANDLER_TIMEOUT_MS).toBe(151_000);
  });

  it('forfeit (DB-only) timeout gives headroom over the default', () => {
    expect(DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS).toBe(60_000);
    expect(DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS)
      .toBeGreaterThan(OUTBOX_HANDLER_TIMEOUT_MS);
  });

  it('every timeout fits the deliver budget and the tick overshoot', () => {
    for (const timeoutMs of [
      DEPOSIT_INTENT_HANDLER_TIMEOUT_MS,
      DEPOSIT_REFUND_HANDLER_TIMEOUT_MS,
      DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS,
    ]) {
      expect(timeoutMs).toBeGreaterThan(OUTBOX_HANDLER_TIMEOUT_MS);
      // Inside the outbox deliver budget (claim stale - 1m) so the
      // event cannot be reclaimed mid-call.
      expect(timeoutMs).toBeLessThan(OUTBOX_CLAIM_STALE_MS - 60_000);
      // Outbox stage cap (one job timeout) + overshoot <= tick.
      expect(JOB_TIMEOUT_MS + timeoutMs)
        .toBeLessThanOrEqual(TICK_BUDGET_MS);
    }
  });

  it('all three handlers register explicit timeouts', () => {
    const registerHandler = jest.fn();
    const service = new ReservationsService(
      {} as never,
      {} as never,
      { registerHandler } as never,
      { register: jest.fn() } as never,
    );
    service.onModuleInit();
    const byEvent = new Map(
      registerHandler.mock.calls.map((call) => [call[0], call[2]]),
    );
    expect(byEvent.get(DEPOSIT_REFUND_EVENT)).toEqual({
      timeoutMs: DEPOSIT_REFUND_HANDLER_TIMEOUT_MS,
    });
    expect(byEvent.get(DEPOSIT_INTENT_EVENT)).toEqual({
      timeoutMs: DEPOSIT_INTENT_HANDLER_TIMEOUT_MS,
    });
    expect(byEvent.get(DEPOSIT_FORFEIT_EVENT)).toEqual({
      timeoutMs: DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS,
    });
  });
});

describe('round43B reconcile job budget', () => {
  it('leaves room for one in-flight Stripe call inside the job timeout', () => {
    expect(RECONCILE_BUDGET_MS + STRIPE_CALL_WORST_CASE_MS + 30_000)
      .toBe(JOB_TIMEOUT_MS);
    expect(RECONCILE_BUDGET_MS).toBe(209_000);
    // Batch caps unchanged: the deadline ends a slow pass.
    expect(RECONCILE_PAYMENT_BATCH_CAP).toBe(25);
    expect(RECONCILE_REFUND_BATCH_CAP).toBe(25);
  });
});

// ------------------------------------------------------- refund rig
function refundRig(priorCents = 0) {
  const refund = jest.fn(async (paymentId: string) => ({
    refundId: `re-${paymentId}`,
    paymentId,
    status: 'SUCCEEDED',
  }));
  const outboxCreate = jest.fn(async (_arg: Rec) => ({ id: 'evt-new' }));
  const reservationUpdateMany = jest.fn(async () => ({ count: 1 }));
  const payments = [1, 2, 3].map((n) => ({
    id: `pay-${n}`,
    amountCents: 5000,
    refunds: n === 1 && priorCents
      ? [{ amountCents: priorCents }]
      : [],
  }));
  const prisma: Rec = {
    payment: { findMany: jest.fn(async () => payments) },
    refund: {
      // Round 48B: handler queries pending refunds and prior
      // refunds under the episode base separately; priorCents is
      // the latter (already-succeeded slice), never pending.
      findMany: jest.fn(async (arg: Rec) =>
        (arg.where as Rec).status === 'PENDING'
          ? []
          : priorCents
            ? [{ amountCents: priorCents }]
            : []),
      count: jest.fn(async () => 0),
    },
    outboxEvent: {
      create: outboxCreate,
      findMany: jest.fn(async () => []), // no forfeit ledger rows
    },
    reservation: {
      findUnique: jest.fn(async () => ({
        status: 'CANCELLED',
        depositRequiredCents: 15_000,
        cancelReason: 'cancel',
      })),
      updateMany: reservationUpdateMany,
    },
  };
  const service = new ReservationDepositService(
    prisma as never,
    { refund } as never,
    {} as never,
    new Logger('round43b'),
  );
  // Round 48B minimal payload: amount/reason/forfeit/held are
  // derived from DB state (cancelled, 15_000 captured, no forfeit).
  const payload: DepositRefundPayload = {
    reservationId: 'res-1',
    idempotencyKey: 'reservation-refund:res-1:cancel:v1',
  };
  return { service, refund, outboxCreate, reservationUpdateMany, payload };
}

describe('round43B deposit refund slice time-box', () => {
  it('defers slices past the inline budget to a fresh event', async () => {
    const { service, refund, outboxCreate, reservationUpdateMany, payload } =
      refundRig();
    const results = await service.processDepositRefund(payload, {
      inlineBudgetMs: 0,
    });
    // First slice always starts (progress per delivery); the
    // rest defer instead of holding the handler.
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund.mock.calls[0]![0]).toBe('pay-1');
    expect(results).toHaveLength(1);
    expect(outboxCreate).toHaveBeenCalledTimes(1);
    const created = outboxCreate.mock.calls[0]![0].data as Rec;
    expect(created.eventType).toBe(DEPOSIT_REFUND_EVENT);
    expect(created.aggregateId).toBe('res-1');
    // Same payload, same idempotency base: redelivery counts the
    // slice already done instead of double-refunding it.
    expect(created.payload).toEqual(payload);
    // depositStatus is finalized only by the finishing delivery.
    expect(reservationUpdateMany).not.toHaveBeenCalled();
  });

  it('deferred redelivery refunds only the remainder, then defers again', async () => {
    const { service, refund, outboxCreate, payload } = refundRig(5000);
    await service.processDepositRefund(payload, { inlineBudgetMs: 0 });
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund.mock.calls[0]![0]).toBe('pay-2');
    expect(outboxCreate).toHaveBeenCalledTimes(1);
  });

  it('without a budget every slice runs inline and status finalizes', async () => {
    const { service, refund, outboxCreate, reservationUpdateMany, payload } =
      refundRig();
    const results = await service.processDepositRefund(payload);
    expect(refund).toHaveBeenCalledTimes(3);
    expect(results).toHaveLength(3);
    expect(outboxCreate).not.toHaveBeenCalled();
    expect(reservationUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('a budget that is not exceeded defers nothing', async () => {
    const { service, refund, outboxCreate, payload } = refundRig();
    await service.processDepositRefund(payload, {
      inlineBudgetMs: DEPOSIT_REFUND_INLINE_BUDGET_MS,
    });
    expect(refund).toHaveBeenCalledTimes(3);
    expect(outboxCreate).not.toHaveBeenCalled();
  });
});
