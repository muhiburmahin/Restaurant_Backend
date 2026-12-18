/**
 * round2-C5/C7 service-level regression tests (mocked Prisma/Stripe).
 *
 * C5: a refund webhook delivered before capture is applied must be
 * deferred (event left unprocessed for redelivery), never
 * acknowledged-and-discarded.
 * C7: an idempotent replay of a FAILED refund must retry the refund
 * instead of returning the failure forever.
 */
import { PaymentsService } from './payments.service';

type Rec = Record<string, unknown>;
const txOf = (tx: Rec) =>
  jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx));
const configFake = {
  get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
};

describe('round2-C5 refund-before-capture webhook', () => {
  it('defers: rejects and leaves the StripeEvent unprocessed for redelivery', async () => {
    const stripeEventUpdate = jest.fn(async (_arg: Rec) => ({}));
    const prisma: Rec = {
      stripeEvent: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({ id: 'se1', processedAt: null })),
        update: stripeEventUpdate,
        // Round-6 atomic claim: this delivery wins it.
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', provider: 'STUB_DEMO',
          status: 'PENDING', amountCents: 5000, currency: 'usd',
          providerRef: 'pi_stub_1', orderId: null, reservationId: null,
          giftCardId: null, eventBookingId: null, enquiryId: null,
        })),
      },
    };
    const service = new PaymentsService(
      prisma as never,
      { isConfigured: false, currency: 'usd' } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const body = Buffer.from(JSON.stringify({
      id: 'evt_refund_early',
      type: 'charge.refunded',
      data: {
        object: {
          id: 'ch_1', amount_refunded: 5000, currency: 'usd',
          metadata: { paymentId: 'pay1' },
        },
      },
    }));
    await expect(service.handleWebhook(body, undefined))
      .rejects.toThrow(/before capture/);
    // Not marked processed: only the processing error was recorded,
    // so a redelivery of the same event id is reprocessed.
    expect(stripeEventUpdate).toHaveBeenCalledTimes(1);
    const updateArg = stripeEventUpdate.mock.calls[0]![0] as Rec;
    expect((updateArg.data as Rec).processedAt).toBeUndefined();
    expect((updateArg.data as Rec).processingError).toMatch(/before capture/);
  });
});

describe('round6 duplicate webhook claim', () => {
  it('acknowledges as duplicate without processing when another delivery holds the claim', async () => {
    const paymentFind = jest.fn(async () => {
      throw new Error('must not process: claim held by a concurrent delivery');
    });
    const prisma: Rec = {
      stripeEvent: {
        findUnique: jest.fn(async () => ({ id: 'se1', processedAt: null })),
        updateMany: jest.fn(async () => ({ count: 0 })), // claim lost
        update: jest.fn(async () => ({})),
      },
      payment: { findUnique: paymentFind },
    };
    const service = new PaymentsService(
      prisma as never,
      { isConfigured: false, currency: 'usd' } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const body = Buffer.from(JSON.stringify({
      id: 'evt_dup',
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_1', metadata: { paymentId: 'pay1' } } },
    }));
    await expect(service.handleWebhook(body, undefined)).resolves.toMatchObject({
      received: true, duplicate: true, eventId: 'evt_dup',
    });
    expect(paymentFind).not.toHaveBeenCalled();
  });
});

describe('round2-C7 FAILED refund idempotent replay', () => {
  function retryFakes(priorStatus: string) {
    const failed = {
      id: 'r1', paymentId: 'pay1', orderId: 'o1', amountCents: 5000,
      currency: 'usd', status: priorStatus, providerRef: null,
      idempotencyKey: 'pay1:order-cancel:o1', reason: 'cancel',
      requestedById: null,
    };
    const payment = {
      id: 'pay1', purpose: 'ORDER', provider: 'STRIPE', status: 'PAID',
      amountCents: 5000, currency: 'usd', providerRef: 'pi_1',
      orderId: 'o1', reservationId: null, giftCardId: null,
      refunds: [failed],
    };
    const refundClaim = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'pay1' }]),
      payment: {
        findUnique: jest.fn(async () => payment),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      refund: {
        updateMany: refundClaim,
        create: jest.fn(async () => {
          throw new Error('must reuse the FAILED row, not create a second');
        }),
        findMany: jest.fn(async () => [{ amountCents: 5000 }]),
      },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma: Rec = {
      refund: { findUnique: jest.fn(async () => failed) },
      $transaction: txOf(tx),
    };
    const refundsCreate = jest.fn(async () => ({ id: 're_retry_1' }));
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true, currency: 'usd',
        getClient: () => ({ refunds: { create: refundsCreate } }),
      } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    return { service, refundsCreate, refundClaim };
  }

  it('retries a FAILED refund and succeeds, reusing row + provider idempotency key', async () => {
    const { service, refundsCreate, refundClaim } = retryFakes('FAILED');
    const out = await service.refund('pay1', {
      amountCents: 5000, reason: 'cancel', idempotencyKey: 'order-cancel:o1',
    });
    expect(out.status).toBe('SUCCEEDED');
    expect(out.refundId).toBe('r1');
    expect(out.providerRef).toBe('re_retry_1');
    // Claimed FAILED -> PENDING exactly once (first updateMany call).
    expect(refundClaim.mock.calls[0]![0]).toMatchObject({
      where: { id: 'r1', status: 'FAILED' },
      data: { status: 'PENDING' },
    });
    // Round 18: per-retry Stripe idempotency key. FAILED is only
    // recorded on a definitive provider answer (a lost response stays
    // PENDING and replays without a provider call), so a fresh key
    // cannot double-refund — and reusing the first key would break
    // capped-amount retries as a Stripe parameter mismatch.
    expect(refundsCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_1', amount: 5000, reason: 'requested_by_customer' },
      { idempotencyKey: 'pay1:order-cancel:o1:retry:retry' },
    );
  });

  it('still replays a SUCCEEDED refund without calling the provider', async () => {
    const { service, refundsCreate } = retryFakes('SUCCEEDED');
    const out = await service.refund('pay1', {
      amountCents: 5000, reason: 'cancel', idempotencyKey: 'order-cancel:o1',
    });
    expect(out.status).toBe('SUCCEEDED');
    expect(refundsCreate).not.toHaveBeenCalled();
  });
});
