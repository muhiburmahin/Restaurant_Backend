/**
 * Round 17D money adversarial regressions (payments):
 *  - a charge.refunded webhook that beats the admin refund()
 *    finalization (or confirms an ambiguous PENDING refund) must
 *    consume the PENDING ledger row, not add a second SUCCEEDED row
 *    for the same money (double-counted refunds / over-clawed gift
 *    cards / remaining balance understated forever);
 *  - pending refunds and warning-only dispute inquiries are not
 *    clawed-back money yet;
 *  - a webhook whose metadata names payment B but whose intent is
 *    payment A's must not settle B;
 *  - superseding a pending intent cancels it at the provider, so the
 *    old client_secret cannot still be paid at the old amount;
 *  - caller providerMeta (gift-card order details) is stamped
 *    atomically with the Payment row, not in a later update a fast
 *    webhook can beat.
 */
import { PaymentsService } from './payments.service';
import { PaymentsContext } from './payments-shared';
import { PaymentsRefunds } from './payments-refunds';
import { verifyEventAgainstPayment } from './webhook-logic';

type Rec = Record<string, unknown>;
const configFake = {
  get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
};

describe('round17 refund webhook verification', () => {
  const payment = { amountCents: 5000, currency: 'usd' };

  it('a pending refund is not yet refunded money', () => {
    expect(
      verifyEventAgainstPayment(
        { amount: 5000, currency: 'usd', status: 'pending' },
        payment, 'REFUNDED', 'refund.created',
      ).ok,
    ).toBe(false);
    expect(
      verifyEventAgainstPayment(
        { amount: 5000, currency: 'usd', status: 'requires_action' },
        payment, 'REFUNDED', 'refund.updated',
      ).ok,
    ).toBe(false);
    expect(
      verifyEventAgainstPayment(
        { amount: 5000, currency: 'usd', status: 'succeeded' },
        payment, 'REFUNDED', 'refund.updated',
      ).ok,
    ).toBe(true);
  });

  it('a warning-only dispute inquiry has withdrawn no funds', () => {
    expect(
      verifyEventAgainstPayment(
        { amount: 5000, currency: 'usd', status: 'warning_needs_response' },
        payment, 'REFUNDED', 'charge.dispute.created',
      ).ok,
    ).toBe(false);
    expect(
      verifyEventAgainstPayment(
        { amount: 5000, currency: 'usd', status: 'needs_response' },
        payment, 'REFUNDED', 'charge.dispute.created',
      ).ok,
    ).toBe(true);
    expect(
      verifyEventAgainstPayment(
        { amount: 5000, currency: 'usd', status: 'won' },
        payment, 'REFUNDED', 'charge.dispute.funds_withdrawn',
      ).ok,
    ).toBe(false);
  });
});

describe('round17 provider refund sync consumes PENDING rows', () => {
  function syncFakes(refunds: Rec[]) {
    const fresh = {
      id: 'p1', status: 'PAID', purpose: 'ORDER', amountCents: 10000,
      currency: 'usd', orderId: 'o1', reservationId: null, giftCardId: null,
      refunds,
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
    return { refunds: new PaymentsRefunds(ctx), fresh, refundCreate, refundUpdateMany };
  }

  it('webhook confirming an in-flight admin refund flips its row, no second row', async () => {
    const { refunds, fresh, refundCreate, refundUpdateMany } = syncFakes([
      {
        id: 'rpend', status: 'PENDING', amountCents: 3000, providerRef: null,
        createdAt: new Date('2026-12-18T00:00:00Z'),
      },
    ]);
    await refunds.syncRefundFromProvider(
      fresh as never,
      { id: 'ch_1', amount_refunded: 3000, currency: 'usd' },
      'charge.refunded',
    );
    expect(refundCreate).not.toHaveBeenCalled();
    expect(refundUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'rpend', status: 'PENDING' },
        data: expect.objectContaining({ status: 'SUCCEEDED' }),
      }),
    );
  });

  it('delta beyond the pending row creates only the remainder', async () => {
    const { refunds, fresh, refundCreate, refundUpdateMany } = syncFakes([
      {
        id: 'rpend', status: 'PENDING', amountCents: 2000, providerRef: null,
        createdAt: new Date('2026-12-18T00:00:00Z'),
      },
    ]);
    await refunds.syncRefundFromProvider(
      fresh as never,
      { id: 'ch_1', amount_refunded: 5000, currency: 'usd' },
      'charge.refunded',
    );
    expect(refundUpdateMany).toHaveBeenCalledTimes(1);
    expect(refundCreate).toHaveBeenCalledTimes(1);
    const arg = refundCreate.mock.calls[0]![0] as Rec;
    expect((arg.data as Rec).amountCents).toBe(3000);
  });
});

describe('round17 webhook metadata/intent binding', () => {
  it('success for a different intent does not settle the metadata payment', async () => {
    const paymentUpdateMany = jest.fn(async () => ({ count: 1 }));
    const prisma: Rec = {
      stripeEvent: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({ id: 'se1', processedAt: null })),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'pay1', purpose: 'ORDER', provider: 'STUB_DEMO',
          status: 'PENDING', amountCents: 5000, currency: 'usd',
          providerRef: 'pi_mine', orderId: 'o1', reservationId: null,
          giftCardId: null, eventBookingId: null, enquiryId: null,
        })),
        updateMany: paymentUpdateMany,
      },
      // Round 18: intent mismatch also writes an audit alert.
      auditLog: { create: jest.fn(async () => ({})) },
    };
    prisma.$transaction = jest.fn(async (fn: (tx: Rec) => Promise<unknown>) => fn(prisma));
    const service = new PaymentsService(
      prisma as never,
      { isConfigured: false, currency: 'usd' } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const body = Buffer.from(JSON.stringify({
      id: 'evt_swap',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_someone_elses', amount_received: 5000, currency: 'usd',
          status: 'succeeded', metadata: { paymentId: 'pay1' },
        },
      },
    }));
    const out = await service.handleWebhook(body, undefined);
    expect(out.outcome).toMatch(/^rejected/);
    expect(paymentUpdateMany).not.toHaveBeenCalled();
  });
});

describe('round17 superseded pending intent is cancelled at provider', () => {
  it('amount change cancels the old intent before minting the new one', async () => {
    const oldPending = {
      id: 'pay_old', purpose: 'ORDER', provider: 'STRIPE', status: 'PENDING',
      amountCents: 4000, currency: 'usd', providerRef: 'pi_old',
      orderId: 'o1', attempts: [{ id: 'a_old' }],
    };
    const created = {
      id: 'pay_new', purpose: 'ORDER', provider: 'STRIPE', status: 'PENDING',
      amountCents: 4500, currency: 'usd', providerRef: null,
      orderId: 'o1', attempts: [{ id: 'a_new' }],
    };
    const tx: Rec = {
      $executeRaw: jest.fn(async () => 1),
      payment: {
        findMany: jest.fn(async () => [oldPending]),
        updateMany: jest.fn(async () => ({ count: 1 })),
        create: jest.fn(async () => created),
      },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (arg: unknown) =>
        Array.isArray(arg) ? Promise.all(arg) : (arg as (t: Rec) => Promise<unknown>)(tx),
      ),
      payment: { update: jest.fn(async () => created) },
      paymentAttempt: { update: jest.fn(async () => ({})) },
    };
    const cancel = jest.fn(async (_id: string) => ({ id: 'pi_old', status: 'canceled' }));
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true, currency: 'usd',
        createPaymentIntent: jest.fn(async () => ({
          id: 'pi_new', clientSecret: 'pi_new_secret', status: 'requires_payment_method',
          amountCents: 4500, currency: 'usd', stub: false,
        })),
        getClient: () => ({ paymentIntents: { cancel } }),
      } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const out = await service.createIntent({
      purpose: 'ORDER', amountCents: 4500, orderId: 'o1',
    });
    expect(out.providerRef).toBe('pi_new');
    // Round 43B: best-effort cancel is single-attempt (no SDK
    // network retries) so handler timeouts can bound it.
    expect(cancel).toHaveBeenCalledWith('pi_old', {
      maxNetworkRetries: 0,
    });
  });
});

describe('round17 caller providerMeta is atomic with the Payment row', () => {
  it('gift order details ride the create and survive the intent stamp', async () => {
    const createData: Rec[] = [];
    const updateData: Rec[] = [];
    const prisma: Rec = {
      payment: {
        create: jest.fn(async (arg: Rec) => {
          createData.push(arg.data as Rec);
          return {
            id: 'pay_gift', attempts: [{ id: 'a1' }],
          };
        }),
        update: jest.fn(async (arg: Rec) => {
          updateData.push(arg.data as Rec);
          return {};
        }),
      },
      paymentAttempt: { update: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
    };
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true, currency: 'usd',
        createPaymentIntent: jest.fn(async () => ({
          id: 'pi_gift', clientSecret: 's', status: 'requires_payment_method',
          amountCents: 5000, currency: 'usd', stub: false,
        })),
      } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    await service.createIntent({
      purpose: 'GIFT_CARD_PURCHASE', amountCents: 5000,
      providerMeta: { amountCents: 5000, quantity: 1, buyerEmail: 'b@example.com' },
    } as never);
    expect(createData[0]!.providerMeta).toMatchObject({
      amountCents: 5000, quantity: 1, buyerEmail: 'b@example.com',
    });
    expect(updateData[0]!.providerMeta).toMatchObject({
      amountCents: 5000, quantity: 1, buyerEmail: 'b@example.com',
    });
  });
});
