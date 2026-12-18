/**
 * Round 47C security re-audit (surfaces added since round 33).
 *
 * Defect fixed: the order.refund_requested payload carried the
 * order code (guest credential) and the free-text cancel reason
 * (guest PII). Anonymize's identity scan dead-letters outbox
 * events whose payload mentions the customer, so a cancel reason
 * containing the guest's email/phone/name stranded the refund —
 * and the 45B backfill sweep is blocked by that DEAD_LETTER row,
 * so it never re-armed. The handler also trusted the payload to
 * name a refundable order without re-checking its status.
 *
 * Now: payloads are minimal ({orderId, actorId?}), and the
 * handler re-reads status + cancelReason from the order row,
 * refuses non-CANCELLED/missing orders, and recomputes amounts
 * from payment/refund rows (payload amount/code/reason ignored).
 */
import { Logger } from '@nestjs/common';
import {
  ORDER_REFUND_BACKFILL_MIN_AGE_MS,
  ORDER_REFUND_EVENT,
  OrderRefundService,
} from './order-refund.service';

type Rec = Record<string, unknown>;

function rig(order: Rec | null, captured: Rec[] = []) {
  const refund = jest.fn(async (paymentId: string, _dto: Rec, _actorId?: string) => ({
    refundId: `re-${paymentId}`,
    paymentId,
    amountCents: 2000,
    status: 'SUCCEEDED',
    providerRef: 're_x',
    stub: false,
  }));
  const outboxCreate = jest.fn(async (_arg: Rec) => ({}));
  const orderUpdate = jest.fn(async (_arg: Rec) => ({}));
  const orderUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const prisma: Rec = {
    order: {
      findUnique: jest.fn(async () => order),
      update: orderUpdate,
      updateMany: orderUpdateMany,
    },
    payment: { findMany: jest.fn(async () => captured) },
    outboxEvent: { create: outboxCreate },
  };
  const service = new OrderRefundService(
    prisma as never,
    { refund } as never,
    new Logger('round47c'),
  );
  return { service, refund, outboxCreate, orderUpdate, orderUpdateMany };
}

const captured = [
  {
    id: 'pay-1',
    status: 'PARTIALLY_REFUNDED',
    amountCents: 3000,
    refunds: [{ amountCents: 1000, status: 'SUCCEEDED' }],
  },
];

describe('round47C order refund payload distrust', () => {
  it('refuses to refund a live (non-cancelled) order named by a payload', async () => {
    const r = rig({ status: 'ACCEPTED', cancelReason: null }, captured);
    await expect(
      r.service.processOrderRefund({ orderId: 'o-live' }),
    ).rejects.toThrow(/not CANCELLED/);
    expect(r.refund).not.toHaveBeenCalled();
    expect(r.orderUpdate).not.toHaveBeenCalled();
    expect(r.orderUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses a payload naming a missing order', async () => {
    const r = rig(null, captured);
    await expect(
      r.service.processOrderRefund({ orderId: 'o-gone' }),
    ).rejects.toThrow(/missing, not CANCELLED/);
    expect(r.refund).not.toHaveBeenCalled();
  });

  it('ignores payload amount/code/reason/actor type; DB is authority', async () => {
    const r = rig(
      { status: 'CANCELLED', cancelReason: 'kitchen closed' },
      captured,
    );
    const poisoned = {
      orderId: 'o1',
      code: 'EO-ORD-1000-SECRET',
      reason: 'refund ada@example.com in full',
      amountCents: 999_999,
      actorId: 42,
    } as never;
    const result = await r.service.processOrderRefund(poisoned);
    expect(result.refundPending).toBe(false);
    expect(r.refund).toHaveBeenCalledTimes(1);
    const dto = r.refund.mock.calls[0]![1] as Rec;
    // 3000 captured - 1000 already refunded, from DB rows only.
    expect(dto.amountCents).toBe(2000);
    expect(dto.reason).toBe('Order cancelled: kitchen closed');
    expect(dto.idempotencyKey).toBe('order-cancel:o1');
    // Non-string actorId is dropped, never attributed.
    expect(r.refund.mock.calls[0]![2]).toBeUndefined();
  });

  it('generic reason when cancelReason was scrubbed (anonymize)', async () => {
    const r = rig({ status: 'CANCELLED', cancelReason: null }, captured);
    await r.service.processOrderRefund({ orderId: 'o1', actorId: 'staff-1' });
    expect((r.refund.mock.calls[0]![1] as Rec).reason).toBe('Order cancelled');
    expect(r.refund.mock.calls[0]![2]).toBe('staff-1');
  });

  it('enqueue strips legacy code/reason so copies carry no PII/credential', async () => {
    const r = rig({ status: 'CANCELLED', cancelReason: null });
    await r.service.enqueueOrderRefund({
      orderId: 'o1',
      code: 'EO-ORD-1000-SECRET',
      reason: 'call ada@example.com',
      actorId: 'staff-1',
    });
    expect(r.outboxCreate).toHaveBeenCalledWith({
      data: {
        aggregateType: 'Order',
        aggregateId: 'o1',
        eventType: ORDER_REFUND_EVENT,
        payload: { orderId: 'o1', actorId: 'staff-1' },
      },
    });
  });
});

describe('round47C backfill eligibility pin', () => {
  it('only cancelled, refund-flagged, aged orders; minimal payload', async () => {
    const now = new Date('2026-12-18T10:00:00.000Z');
    const orderFindMany = jest.fn(async (_arg: Rec) => [
      {
        id: 'o1',
        code: 'EO-ORD-1000-SECRET',
        cancelReason: 'ada@example.com asked',
        payments: [
          { id: 'p1', status: 'PAID', amountCents: 3000, refunds: [] },
        ],
      },
    ]);
    const outboxCreate = jest.fn(async (_arg: Rec) => ({}));
    const prisma: Rec = {
      order: { findMany: orderFindMany },
      outboxEvent: {
        findMany: jest.fn(async () => []),
        create: outboxCreate,
      },
    };
    const service = new OrderRefundService(
      prisma as never,
      { refund: jest.fn() } as never,
      new Logger('round47c-backfill'),
    );
    await expect(service.backfillOrderRefunds(now)).resolves.toEqual({
      enqueued: 1,
    });
    const where = (orderFindMany.mock.calls[0]![0] as Rec).where as Rec;
    expect(where.status).toBe('CANCELLED');
    expect(where.refundStatus).toEqual({
      in: ['REFUND_FAILED', 'REFUND_PENDING'],
    });
    expect((where.cancelledAt as Rec).lt).toEqual(
      new Date(now.getTime() - ORDER_REFUND_BACKFILL_MIN_AGE_MS),
    );
    const data = (outboxCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.payload).toEqual({ orderId: 'o1' });
  });
});
