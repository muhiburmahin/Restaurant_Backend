/**
 * Round 30C mutation survivor (payments): a PENDING refund must
 * reserve balance. Dropping PENDING from the already-refunded sum
 * let a second refund pass the remaining-balance check while the
 * first was still in flight (double refund of the same cents).
 */
import { PaymentsService } from './payments.service';

type Rec = Record<string, unknown>;
const configFake = {
  get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
};

function refundFakes() {
  // Captured $100.00; a $70.00 refund is already PENDING, so exactly
  // $30.00 remains refundable.
  const payment: Rec = {
    id: 'pay1', purpose: 'ORDER', provider: 'STUB_DEMO', status: 'PAID',
    amountCents: 10000, currency: 'usd', providerRef: 'pi_1',
    orderId: 'o1', reservationId: null, giftCardId: null,
    refunds: [{
      id: 'rpend', paymentId: 'pay1', status: 'PENDING',
      amountCents: 7000, providerRef: 're_pending', idempotencyKey: null,
    }],
  };
  const refundCreate = jest.fn(async ({ data }: { data: Rec }) => ({
    id: 'rnew', ...data,
  }));
  const paymentUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const tx: Rec = {
    $queryRaw: jest.fn(async () => []),
    payment: {
      findUnique: jest.fn(async () => payment),
      updateMany: paymentUpdateMany,
    },
    refund: {
      create: refundCreate,
      updateMany: jest.fn(async () => ({ count: 1 })),
      // Only the newly succeeded refund counts as returned money;
      // the PENDING 7000 is reserved, not yet refunded.
      findMany: jest.fn(async () => [{ amountCents: 3000 }]),
    },
    order: { updateMany: jest.fn(async () => ({ count: 1 })) },
    reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
    auditLog: { create: jest.fn(async () => ({})) },
  };
  const prisma: Rec = {
    refund: { findUnique: jest.fn(async () => null) },
    $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
  };
  const service = new PaymentsService(
    prisma as never,
    { isConfigured: false, currency: 'usd' } as never,
    configFake as never,
    { enqueue: jest.fn(async () => undefined) } as never,
  );
  return { service, refundCreate, paymentUpdateMany };
}

describe('round30c PENDING refund reserves balance', () => {
  it('refunding 4000 with 7000 pending on a 10000 payment is rejected, remaining exactly 3000', async () => {
    const { service, refundCreate } = refundFakes();
    await expect(
      service.refund('pay1', { amountCents: 4000, reason: 'test' } as never),
    ).rejects.toThrow(/remaining refundable balance of \$30\.00/);
    expect(refundCreate).not.toHaveBeenCalled();
  });

  it('refunding exactly the unreserved 3000 succeeds as a partial refund', async () => {
    const { service, refundCreate, paymentUpdateMany } = refundFakes();
    const out = await service.refund('pay1', {
      amountCents: 3000, reason: 'test',
    } as never);
    expect(out.amountCents).toBe(3000);
    expect(out.status).toBe('SUCCEEDED');
    expect(refundCreate).toHaveBeenCalledTimes(1);
    expect(
      ((refundCreate.mock.calls[0]![0] as Rec).data as Rec).amountCents,
    ).toBe(3000);
    // 3000 returned of 10000 captured: partial, not fully refunded.
    const statusFlip = paymentUpdateMany.mock.calls.find(
      (c) => ((c[0] as Rec).data as Rec)?.status !== undefined,
    );
    expect(((statusFlip![0] as Rec).data as Rec).status)
      .toBe('PARTIALLY_REFUNDED');
  });
});
