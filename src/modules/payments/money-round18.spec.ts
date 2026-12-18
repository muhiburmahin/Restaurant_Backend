/**
 * Round 18B money residuals (payments):
 *  1. webhook amount/currency/intent mismatch rejections were acked
 *     log-only — mismatched real money must leave an admin-visible
 *     audit alert (distinct action), while benign lifecycle rejections
 *     (pending refund, warning dispute) must not alert;
 *  3. dispute won / funds reinstated must at least alert for manual
 *     reconciliation (automatic reversal needs dispute-state schema);
 *  4. charge.refunded amount_refunded may include a still-pending
 *     refund — when the charge carries a complete refunds list, only
 *     succeeded refunds count; a refund that fails after being recorded
 *     SUCCEEDED must alert;
 *  5. a FAILED refund retry key must stay usable after an intervening
 *     partial refund shrinks the remaining balance below its amount,
 *     and a provider refund returned pending/failed must not be
 *     recorded SUCCEEDED.
 */
import Stripe from 'stripe';
import { PaymentsService } from './payments.service';
import { refundTargetTotalCents } from './webhook-logic';
import { PaymentsContext } from './payments-shared';
import { PaymentsRefunds } from './payments-refunds';

type Rec = Record<string, unknown>;
const configFake = {
  get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
};

function webhookFakes(payment: Rec | null, extra: Rec = {}) {
  const auditCreate = jest.fn(async (_arg: Rec) => ({}));
  const prisma: Rec = {
    stripeEvent: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async () => ({ id: 'se1', processedAt: null })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    payment: {
      findUnique: jest.fn(async () => payment),
      findFirst: jest.fn(async () => payment),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    auditLog: { create: auditCreate },
    ...extra,
  };
  prisma.$transaction = jest.fn(async (fn: (tx: Rec) => Promise<unknown>) => fn(prisma));
  const enqueue = jest.fn(async (_tx: unknown, _event: Rec) => undefined);
  const service = new PaymentsService(
    prisma as never,
    { isConfigured: false, currency: 'usd' } as never,
    configFake as never,
    { enqueue } as never,
  );
  const send = (id: string, type: string, object: Rec) =>
    service.handleWebhook(
      Buffer.from(JSON.stringify({ id, type, data: { object } })),
      undefined,
    );
  return { service, prisma, auditCreate, enqueue, send };
}

const stubPayment: Rec = {
  id: 'pay1', purpose: 'ORDER', provider: 'STUB_DEMO', status: 'PENDING',
  amountCents: 5000, currency: 'usd', providerRef: 'pi_mine',
  orderId: 'o1', reservationId: null, giftCardId: null,
  eventBookingId: null, enquiryId: null,
};

describe('round18 webhook mismatch audit alert', () => {
  it('amount mismatch leaves an admin-visible audit alert', async () => {
    const { auditCreate, enqueue, send } = webhookFakes({ ...stubPayment });
    const out = await send('evt_amt', 'payment_intent.succeeded', {
      id: 'pi_mine', amount_received: 4000, currency: 'usd',
      status: 'succeeded', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('rejected-verification');
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const arg = auditCreate.mock.calls[0]![0] as Rec;
    const data = arg.data as Rec;
    expect(data.action).toBe('payment.webhook_mismatch');
    expect(data.entityType).toBe('Payment');
    expect(data.entityId).toBe('pay1');
    expect(data.after).toMatchObject({
      stripeEventId: 'evt_amt',
      eventType: 'payment_intent.succeeded',
      outcome: 'rejected-verification',
    });
    expect(JSON.stringify(data.after)).toContain('4000');
    expect(JSON.stringify(data.after)).toContain('5000');
    // Round 19: staff alert email enqueued atomically with the audit.
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![1]).toMatchObject({
      aggregateType: 'Payment',
      aggregateId: 'pay1',
      eventType: 'payment.alert',
      payload: {
        action: 'payment.webhook_mismatch',
        outcome: 'rejected-verification',
        paymentId: 'pay1',
        stripeEventId: 'evt_amt',
        eventType: 'payment_intent.succeeded',
        amountCents: 4000,
      },
    });
  });

  it('currency mismatch leaves an audit alert', async () => {
    const { auditCreate, send } = webhookFakes({ ...stubPayment });
    const out = await send('evt_cur', 'payment_intent.succeeded', {
      id: 'pi_mine', amount_received: 5000, currency: 'eur',
      status: 'succeeded', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('rejected-verification');
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(((auditCreate.mock.calls[0]![0] as Rec).data as Rec).action)
      .toBe('payment.webhook_mismatch');
  });

  it('intent mismatch leaves an audit alert', async () => {
    const { auditCreate, send } = webhookFakes({ ...stubPayment });
    const out = await send('evt_intent', 'payment_intent.succeeded', {
      id: 'pi_someone_elses', amount_received: 5000, currency: 'usd',
      status: 'succeeded', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('rejected-intent-mismatch');
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(((auditCreate.mock.calls[0]![0] as Rec).data as Rec).action)
      .toBe('payment.webhook_mismatch');
  });

  it('provider mismatch leaves an audit alert', async () => {
    const { auditCreate, send } = webhookFakes({
      ...stubPayment, provider: 'STRIPE',
    });
    const out = await send('evt_prov', 'payment_intent.succeeded', {
      id: 'pi_mine', amount_received: 5000, currency: 'usd',
      status: 'succeeded', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('rejected-provider-mismatch');
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });

  it('benign lifecycle rejections do not alert (pending refund, warning dispute)', async () => {
    const paid = { ...stubPayment, status: 'PAID' };
    const a = webhookFakes(paid);
    const outA = await a.send('evt_pend', 'refund.created', {
      id: 're_1', amount: 5000, currency: 'usd', status: 'pending',
      payment_intent: 'pi_mine', metadata: { paymentId: 'pay1' },
    });
    expect(outA.outcome).toBe('rejected-verification');
    expect(a.auditCreate).not.toHaveBeenCalled();

    const b = webhookFakes(paid);
    const outB = await b.send('evt_warn', 'charge.dispute.created', {
      id: 'dp_1', amount: 5000, currency: 'usd',
      status: 'warning_needs_response',
      payment_intent: 'pi_mine', metadata: { paymentId: 'pay1' },
    });
    expect(outB.outcome).toBe('rejected-verification');
    expect(b.auditCreate).not.toHaveBeenCalled();
  });

  it('signed success for an unknown payment alerts (real money, no local row)', async () => {
    const secret = 'whsec_round18_test';
    const auditCreate = jest.fn(async (_arg: Rec) => ({}));
    const prisma: Rec = {
      stripeEvent: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({ id: 'se1', processedAt: null })),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      payment: {
        findUnique: jest.fn(async () => null),
        findFirst: jest.fn(async () => null),
      },
      auditLog: { create: auditCreate },
    };
    prisma.$transaction = jest.fn(async (fn: (tx: Rec) => Promise<unknown>) => fn(prisma));
    const stripe = new Stripe('sk_test_round18');
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true, currency: 'usd',
        verifyWebhookSignature: (raw: Buffer, sig: string) =>
          stripe.webhooks.constructEvent(raw, sig, secret),
      } as never,
      {
        get: jest.fn((key: string) =>
          key === 'STRIPE_WEBHOOK_SECRET' ? secret : 'test'),
      } as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const payload = JSON.stringify({
      id: 'evt_unknown', type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_unknown', amount_received: 5000, currency: 'usd',
          status: 'succeeded', metadata: {},
        },
      },
    });
    const header = stripe.webhooks.generateTestHeaderString({
      payload, secret,
    });
    const out = await service.handleWebhook(Buffer.from(payload), header);
    expect(out.outcome).toBe('ignored-unknown-payment');
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const data = (auditCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.action).toBe('payment.webhook_mismatch');
    expect(data.entityId ?? null).toBeNull();
    expect(JSON.stringify(data.after)).toContain('pi_unknown');
  });
});

describe('round18 dispute reinstatement alert (no automatic reversal)', () => {
  it('funds_reinstated alerts for manual reconciliation, moves no money', async () => {
    const { auditCreate, send } = webhookFakes({
      ...stubPayment, status: 'REFUNDED',
    });
    const out = await send('evt_reinstated', 'charge.dispute.funds_reinstated', {
      id: 'dp_1', amount: 5000, currency: 'usd', status: 'won',
      payment_intent: 'pi_mine', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('alert-dispute-reinstated');
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const data = (auditCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.action).toBe('payment.dispute_reinstated');
    expect(data.entityId).toBe('pay1');
    expect(JSON.stringify(data.after)).toContain('dp_1');
  });

  it('dispute.closed won alerts the same way', async () => {
    const { auditCreate, send } = webhookFakes({
      ...stubPayment, status: 'REFUNDED',
    });
    const out = await send('evt_closed_won', 'charge.dispute.closed', {
      id: 'dp_1', amount: 5000, currency: 'usd', status: 'won',
      payment_intent: 'pi_mine', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('alert-dispute-reinstated');
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });
});

describe('round18 charge.refunded pending-refund distinction', () => {
  const base = {
    eventType: 'charge.refunded',
    paymentAmountCents: 10000,
    alreadyRecordedCents: 0,
    providerRefAlreadyRecorded: false,
  };

  it('complete refunds list: only succeeded refunds count toward the target', () => {
    expect(refundTargetTotalCents({
      ...base,
      obj: {
        amount_refunded: 5000,
        refunds: {
          object: 'list', has_more: false, total_count: 2,
          data: [
            { id: 're_1', amount: 3000, status: 'succeeded' },
            { id: 're_2', amount: 2000, status: 'pending' },
          ],
        },
      },
    })).toBe(3000);
  });

  it('incomplete or status-less refunds list falls back to amount_refunded', () => {
    expect(refundTargetTotalCents({
      ...base,
      obj: {
        amount_refunded: 5000,
        refunds: {
          object: 'list', has_more: true,
          data: [{ id: 're_1', amount: 3000, status: 'succeeded' }],
        },
      },
    })).toBe(5000);
    expect(refundTargetTotalCents({
      ...base,
      obj: {
        amount_refunded: 5000,
        refunds: {
          object: 'list', has_more: false,
          data: [{ id: 're_1', amount: 5000 }],
        },
      },
    })).toBe(5000);
    expect(refundTargetTotalCents({
      ...base, obj: { amount_refunded: 5000 },
    })).toBe(5000);
  });

  it('refund failing after being recorded SUCCEEDED alerts', async () => {
    const refundFindFirst = jest.fn(async (_arg: Rec) => ({
      id: 'r1', paymentId: 'pay1', amountCents: 5000, status: 'SUCCEEDED',
      providerRef: 're_1',
    }));
    const { auditCreate, send } = webhookFakes(
      { ...stubPayment, status: 'REFUNDED' },
      { refund: { findFirst: refundFindFirst } },
    );
    const out = await send('evt_re_failed', 'refund.failed', {
      id: 're_1', amount: 5000, currency: 'usd', status: 'failed',
      payment_intent: 'pi_mine', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('alert-refund-failed-after-recorded');
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const data = (auditCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.action).toBe('payment.refund_failed_after_recorded');
    expect(data.entityId).toBe('pay1');
  });

  it('refund failing with no recorded SUCCEEDED row is a quiet ack', async () => {
    const { auditCreate, send } = webhookFakes(
      { ...stubPayment, status: 'PAID' },
      { refund: { findFirst: jest.fn(async () => null) } },
    );
    const out = await send('evt_re_failed2', 'refund.failed', {
      id: 're_9', amount: 5000, currency: 'usd', status: 'failed',
      payment_intent: 'pi_mine', metadata: { paymentId: 'pay1' },
    });
    expect(out.outcome).toBe('ignored-refund-failed');
    expect(auditCreate).not.toHaveBeenCalled();
  });
});

describe('round18 FAILED refund retry after intervening partial refund', () => {
  function retryFakes(providerRefund: Rec) {
    const failed = {
      id: 'r1', paymentId: 'pay1', orderId: 'o1', amountCents: 6000,
      currency: 'usd', status: 'FAILED', providerRef: null,
      idempotencyKey: 'pay1:order-cancel:o1', reason: 'cancel',
      requestedById: null, createdAt: new Date('2026-12-18T00:00:00Z'),
      updatedAt: new Date('2026-12-18T01:00:00Z'),
    };
    const other = {
      id: 'r2', paymentId: 'pay1', orderId: 'o1', amountCents: 5000,
      currency: 'usd', status: 'SUCCEEDED', providerRef: 're_other',
      idempotencyKey: null, reason: 'partial', requestedById: null,
      createdAt: new Date('2026-12-18T00:30:00Z'),
      updatedAt: new Date('2026-12-18T00:30:00Z'),
    };
    const payment = {
      id: 'pay1', purpose: 'ORDER', provider: 'STRIPE',
      status: 'PARTIALLY_REFUNDED', amountCents: 10000, currency: 'usd',
      providerRef: 'pi_1', orderId: 'o1', reservationId: null,
      giftCardId: null, refunds: [failed, other],
    };
    const refundUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'pay1' }]),
      payment: {
        findUnique: jest.fn(async () => payment),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      refund: {
        updateMany: refundUpdateMany,
        create: jest.fn(async () => {
          throw new Error('must reuse the FAILED row');
        }),
        findMany: jest.fn(async () => [
          { amountCents: 5000 }, { amountCents: 5000 },
        ]),
      },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      refund: {
        findUnique: jest.fn(async () => failed),
        updateMany: refundUpdateMany,
      },
      $transaction: jest.fn(
        async (cb: (t: Rec) => Promise<unknown>) => cb(tx),
      ),
    };
    const refundsCreate = jest.fn(async (_a: Rec, _b: Rec) => providerRefund);
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true, currency: 'usd',
        getClient: () => ({ refunds: { create: refundsCreate } }),
      } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    return { service, refundsCreate, refundUpdateMany };
  }

  it('caps the retry at the remaining balance instead of dying on the old amount', async () => {
    const { service, refundsCreate, refundUpdateMany } = retryFakes({
      id: 're_retry', status: 'succeeded',
    });
    const out = await service.refund('pay1', {
      reason: 'cancel', idempotencyKey: 'order-cancel:o1',
    } as never);
    expect(out.status).toBe('SUCCEEDED');
    expect(out.amountCents).toBe(5000);
    expect(refundsCreate).toHaveBeenCalledTimes(1);
    const [params, opts] = refundsCreate.mock.calls[0]! as unknown as [Rec, Rec];
    expect(params.amount).toBe(5000);
    // Different amount than the first attempt: the original Stripe
    // idempotency key would be a parameter-mismatch error there.
    expect(opts.idempotencyKey).not.toBe('pay1:order-cancel:o1');
    expect(String(opts.idempotencyKey)).toContain('pay1:order-cancel:o1');
    // The FAILED row itself is re-amounted to the capped retry.
    expect(refundUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'r1', status: 'FAILED' },
      data: { status: 'PENDING', amountCents: 5000 },
    });
  });

  it('provider refund returned pending stays PENDING locally, not SUCCEEDED', async () => {
    const { service, refundUpdateMany } = retryFakes({
      id: 're_pending', status: 'pending',
    });
    const out = await service.refund('pay1', {
      reason: 'cancel', idempotencyKey: 'order-cancel:o1',
    } as never);
    expect(out.status).toBe('PENDING');
    expect(out.providerRef).toBe('re_pending');
    const succeededFlips = refundUpdateMany.mock.calls.filter(
      (c) => ((c[0] as Rec).data as Rec)?.status === 'SUCCEEDED',
    );
    expect(succeededFlips).toHaveLength(0);
  });

  it('provider refund returned failed marks FAILED and throws, not SUCCEEDED', async () => {
    const { service, refundUpdateMany } = retryFakes({
      id: 're_failed', status: 'failed',
    });
    await expect(service.refund('pay1', {
      reason: 'cancel', idempotencyKey: 'order-cancel:o1',
    } as never)).rejects.toThrow(/could not process|not refunded/i);
    const failedFlips = refundUpdateMany.mock.calls.filter(
      (c) => ((c[0] as Rec).data as Rec)?.status === 'FAILED',
    );
    expect(failedFlips.length).toBeGreaterThan(0);
  });
});

describe('round18 refund sync respects provider-pending rows', () => {
  it('does not flip a PENDING row the refunds list still reports pending', async () => {
    const fresh = {
      id: 'p1', status: 'PAID', purpose: 'ORDER', amountCents: 10000,
      currency: 'usd', orderId: 'o1', reservationId: null, giftCardId: null,
      refunds: [{
        id: 'rpend', status: 'PENDING', amountCents: 2000,
        providerRef: 're_2', createdAt: new Date('2026-12-18T00:00:00Z'),
      }],
    };
    const refundCreate = jest.fn(async (_arg: Rec) => ({}));
    const refundUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      payment: {
        findUniqueOrThrow: jest.fn(async () => fresh),
        update: jest.fn(async () => fresh),
      },
      refund: { create: refundCreate, updateMany: refundUpdateMany },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<void>) => cb(tx)),
    };
    const ctx = new PaymentsContext(
      prisma as never,
      { isConfigured: true, currency: 'usd' } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    await new PaymentsRefunds(ctx).syncRefundFromProvider(
      fresh as never,
      {
        id: 'ch_1', amount_refunded: 5000, currency: 'usd',
        refunds: {
          object: 'list', has_more: false, total_count: 2,
          data: [
            { id: 're_1', amount: 3000, status: 'succeeded' },
            { id: 're_2', amount: 2000, status: 'pending' },
          ],
        },
      },
      'charge.refunded',
    );
    // Succeeded total is 3000: recorded as a new row; the pending
    // 2000 stays PENDING (still reserved, not yet returned money).
    expect(refundUpdateMany).not.toHaveBeenCalled();
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(((refundCreate.mock.calls[0]![0] as Rec).data as Rec).amountCents)
      .toBe(3000);
  });
});
