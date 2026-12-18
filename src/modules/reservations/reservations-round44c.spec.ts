/**
 * Round 44C: HTTP inline deposit-refund bound.
 *
 * Guest/admin cancel, modify and admin no-show attempted the
 * deposit refund inline with NO budget: an unbounded slice loop
 * (one refunds.create per captured deposit payment, each up to
 * 61s) behind the default 60s request timeout, so the caller
 * could 504 mid-refund with no idea whether the cancel or the
 * money had landed. The refund event is already enqueued on
 * the outbox inside the business transaction, so the inline
 * attempt is now bounded by HTTP_INLINE_REFUND_BUDGET_MS
 * (first slice always starts; later slices only inside the
 * budget), a deferred remainder rides a fresh copy of the same
 * event, and attemptDepositRefund reports refundPending
 * honestly — including a slice the provider left PENDING.
 */
import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  HTTP_INLINE_REFUND_BUDGET_MS,
  STRIPE_CALL_WORST_CASE_MS,
} from '../payments/payments-shared';
import {
  DEPOSIT_REFUND_HANDLER_TIMEOUT_MS,
  DEPOSIT_REFUND_INLINE_BUDGET_MS,
  ReservationDepositService,
} from './reservation-deposit.service';
import {
  DEPOSIT_REFUND_EVENT,
  type DepositRefundPayload,
} from './reservations.types';

type Rec = Record<string, unknown>;

/** REQUEST_TIMEOUT_MS default (src/config/env.schema.ts). */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

describe('round44C HTTP inline refund budget arithmetic', () => {
  it('is the small request-side budget, distinct from the handler budget', () => {
    expect(HTTP_INLINE_REFUND_BUDGET_MS).toBe(10_000);
    expect(HTTP_INLINE_REFUND_BUDGET_MS)
      .toBeLessThan(DEPOSIT_REFUND_INLINE_BUDGET_MS);
    // Handler timeout accounting (round 43B) is unchanged: the
    // outbox delivery that finishes a deferred remainder still
    // gets its full slice budget + one slice + DB margin.
    expect(DEPOSIT_REFUND_HANDLER_TIMEOUT_MS).toBe(
      DEPOSIT_REFUND_INLINE_BUDGET_MS + STRIPE_CALL_WORST_CASE_MS + 30_000,
    );
  });

  it('states the residual: one slice alone outlives the default request timeout', () => {
    expect(STRIPE_CALL_WORST_CASE_MS)
      .toBeGreaterThan(DEFAULT_REQUEST_TIMEOUT_MS);
    // Worst inline phase is budget + one slice, not N slices.
    expect(HTTP_INLINE_REFUND_BUDGET_MS + STRIPE_CALL_WORST_CASE_MS)
      .toBe(71_000);
  });

  it('every HTTP attempt site passes the budget (cancel, modify, no-show)', () => {
    const sources = [
      'reservations-commands.service.ts',
      'reservations-admin.service.ts',
    ].map((f) => readFileSync(join(__dirname, f), 'utf8'));
    const budgeted = sources
      .join('\n')
      .match(/inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS/g);
    expect(budgeted).toHaveLength(3);
    // No HTTP site may call attemptDepositRefund without opts:
    // the two-argument form is the unbounded loop this round
    // removes from request paths.
    expect(sources.join('\n')).not.toMatch(
      /attemptDepositRefund\([^)]*refundPayload\)/,
    );
  });
});

// ------------------------------------------------------- refund rig
function refundRig(
  refundImpl: (paymentId: string) => Promise<Rec>,
) {
  const outboxCreate = jest.fn(async (_arg: Rec) => ({ id: 'evt-new' }));
  const outboxUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const reservationUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const payments = [1, 2, 3].map((n) => ({
    id: `pay-${n}`,
    amountCents: 5000,
    refunds: [],
  }));
  const prisma: Rec = {
    payment: { findMany: jest.fn(async () => payments) },
    refund: {
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    outboxEvent: {
      create: outboxCreate,
      updateMany: outboxUpdateMany,
      findMany: jest.fn(async () => []), // no forfeit ledger rows
    },
    reservation: {
      // Round 48B: handler derives the amount from DB state
      // (cancelled, 15_000 captured, no forfeit).
      findUnique: jest.fn(async () => ({
        status: 'CANCELLED',
        depositRequiredCents: 15_000,
        cancelReason: 'cancel',
      })),
      updateMany: reservationUpdateMany,
    },
  };
  const refund = jest.fn(refundImpl);
  const service = new ReservationDepositService(
    prisma as never,
    { refund } as never,
    {} as never,
    new Logger('round44c-reservations'),
  );
  const payload: DepositRefundPayload = {
    reservationId: 'res-1',
    idempotencyKey: 'reservation-refund:res-1:cancel:v1',
  };
  return {
    service, refund, outboxCreate, outboxUpdateMany,
    reservationUpdateMany, payload,
  };
}

const succeeded = async (paymentId: string): Promise<Rec> => ({
  refundId: `re-${paymentId}`,
  paymentId,
  amountCents: 5000,
  status: 'SUCCEEDED',
});

describe('round44C bounded HTTP deposit refund attempt', () => {
  afterEach(() => jest.restoreAllMocks());

  it('defers slices past the HTTP budget and reports refundPending', async () => {
    let clock = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const rig = refundRig(async (paymentId) => {
      // Provider is slow: the first slice alone eats the budget.
      clock += HTTP_INLINE_REFUND_BUDGET_MS + 1_000;
      return succeeded(paymentId);
    });
    const { refunds, refundPending } = await rig.service.attemptDepositRefund(
      'evt-orig',
      rig.payload,
      { inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
    );
    // First slice ran inline; the rest did not hold the request.
    expect(rig.refund).toHaveBeenCalledTimes(1);
    expect(refunds).toHaveLength(1);
    expect(refundPending).toBe(true);
    // Remainder rides a fresh copy of the same event (same
    // idempotency base), and the original is marked SENT so it
    // is not redelivered on top of the fresh copy.
    expect(rig.outboxCreate).toHaveBeenCalledTimes(1);
    const created = rig.outboxCreate.mock.calls[0]![0].data as Rec;
    expect(created.eventType).toBe(DEPOSIT_REFUND_EVENT);
    expect(created.payload).toEqual(rig.payload);
    expect(rig.outboxUpdateMany).toHaveBeenCalledWith({
      where: { id: 'evt-orig', status: 'PENDING' },
      data: { status: 'SENT', processedAt: expect.any(Date) },
    });
    // depositStatus finalizes only on the finishing delivery.
    expect(rig.reservationUpdateMany).not.toHaveBeenCalled();
  });

  it('fast slices all complete inline and nothing is pending', async () => {
    const rig = refundRig(succeeded);
    const { refunds, refundPending } = await rig.service.attemptDepositRefund(
      'evt-orig',
      rig.payload,
      { inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
    );
    expect(rig.refund).toHaveBeenCalledTimes(3);
    expect(refunds).toHaveLength(3);
    expect(refundPending).toBe(false);
    expect(rig.outboxCreate).not.toHaveBeenCalled();
    expect(rig.reservationUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('a provider-PENDING slice is reported pending, not completed', async () => {
    const rig = refundRig(async (paymentId) => ({
      refundId: `re-${paymentId}`,
      paymentId,
      amountCents: 5000,
      status: paymentId === 'pay-2' ? 'PENDING' : 'SUCCEEDED',
    }));
    const { refunds, refundPending } = await rig.service.attemptDepositRefund(
      'evt-orig',
      rig.payload,
      { inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
    );
    expect(refunds).toHaveLength(3);
    expect(refundPending).toBe(true);
  });

  it('a failed attempt leaves the original event for the outbox', async () => {
    const rig = refundRig(async () => {
      throw new Error('provider down');
    });
    const { refunds, refundPending } = await rig.service.attemptDepositRefund(
      'evt-orig',
      rig.payload,
      { inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
    );
    expect(refunds).toEqual([]);
    expect(refundPending).toBe(true);
    // Not marked SENT: the enqueued event is the backstop and
    // must survive to redelivery with the same idempotency keys.
    expect(rig.outboxUpdateMany).not.toHaveBeenCalled();
    expect(rig.outboxCreate).not.toHaveBeenCalled();
  });
});
