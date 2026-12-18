/**
 * Round 50B: loyalty earn trust + payments settlement payload strip.
 *
 * - loyalty.earn_reservation trusted payload userId +
 *   depositCreditCents, so a poisoned row could over-grant points
 *   to the wrong user. The handler now ignores the payload
 *   entirely: recipient + earn basis (captured deposit net of
 *   succeeded refunds and recorded forfeits) derive from DB state
 *   for the aggregate reservation, which must be COMPLETED with a
 *   signed-in guest or the event refuses visibly (throw). Legacy
 *   payloads process with the old fields ignored; dedupe is the
 *   unchanged prior-transaction check in earn(). earn_order was
 *   already an unread acknowledgement (no trust shape).
 *   Residuals (creation sites outside this round's scope):
 *   reservations-admin still enqueues userId/depositCreditCents
 *   and orders still enqueues code/userId/points on earn_order —
 *   both now unread, strip at creation in a later round.
 * - Payments settlement payloads carried the guest code
 *   credential (order.paid / payment.duplicate_paid /
 *   payment.paid_after_cancel) and full guest identity
 *   (reservation.confirmed), plus providerRef on
 *   gift-card.purchase.paid. All stripped to ids/numbers/dates;
 *   the notifications handler DB-derives recipient/name/code
 *   (round 49B) and the gift-cards handler reads only paymentId.
 *   amountCents/source kept (payment snapshot the templates
 *   render {amount} from; fixed internal provenance strings).
 * - payment.refunded / gift-card.purchase.refunded free-text
 *   reason stripped (template/handler never read it; reason stays
 *   on the Refund row/audit). payment.alert reason KEPT: the
 *   staff-only template renders {reason}, the handler does not
 *   DB-derive it, and reasons are fixed internal strings.
 */
import { LoyaltyService } from '../loyalty/loyalty.service';
import { NotificationsOutboxService } from '../notifications/notifications-outbox.service';
import { PaymentsContext } from './payments-shared';
import { PaymentsSettlement } from './payments-settlement';
import { PaymentsRefunds } from './payments-refunds';

type Rec = Record<string, unknown>;

// ------------------------------------------------------------ loyalty

interface EarnRigOpts {
  reservation?: Rec | null;
  payments?: Rec[];
  forfeits?: Rec[];
  prior?: Rec | null;
}

function earnRig(opts: EarnRigOpts = {}) {
  const handlers = new Map<string, (event: Rec) => Promise<void>>();
  const txCreate = jest.fn(async (_arg: Rec) => ({}));
  const accountFindUnique = jest.fn(async (_arg: Rec) => ({
    id: 'la1', userId: 'u-real', pointsBalance: 100,
    lifetimePoints: 100, tier: 'MEMBER',
  }));
  const tx: Rec = {
    $queryRaw: jest.fn(async () => []),
    loyaltyAccount: {
      findUniqueOrThrow: jest.fn(async () => ({
        id: 'la1', userId: 'u-real', pointsBalance: 100,
        lifetimePoints: 100, tier: 'MEMBER',
      })),
      update: jest.fn(async () => ({})),
    },
    loyaltyTransaction: {
      findFirst: jest.fn(async () => opts.prior ?? null),
      create: txCreate,
    },
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (fn: (t: Rec) => Promise<unknown>) => fn(tx)),
    siteSetting: { findUnique: jest.fn(async () => null) },
    reservation: {
      findUnique: jest.fn(async () => opts.reservation === undefined
        ? { status: 'COMPLETED', userId: 'u-real' }
        : opts.reservation),
    },
    payment: {
      findMany: jest.fn(async () => opts.payments ?? [
        { amountCents: 15000, refunds: [{ amountCents: 2000 }] },
        { amountCents: 5000, refunds: [] },
      ]),
    },
    outboxEvent: {
      findMany: jest.fn(async () => opts.forfeits ?? [
        { payload: { reservationId: 'r1', amountCents: 3000 } },
      ]),
    },
    loyaltyAccount: { findUnique: accountFindUnique },
  };
  const service = new LoyaltyService(
    prisma as never,
    { register: jest.fn() } as never,
    {
      registerHandler: (type: string, fn: (event: Rec) => Promise<void>) => {
        handlers.set(type, fn);
      },
    } as never,
  );
  service.onModuleInit();
  const earn = (payload: Rec, aggregateId = 'r1') =>
    handlers.get('loyalty.earn_reservation')!({
      id: 'e1', aggregateType: 'Reservation', aggregateId,
      eventType: 'loyalty.earn_reservation', payload,
    });
  return { handlers, earn, txCreate, accountFindUnique, prisma };
}

describe('round50B loyalty.earn_reservation payload distrust', () => {
  it('poisoned payload: recipient and basis derive from DB, payload ignored', async () => {
    const rig = earnRig();
    // Basis from DB: (15000-2000) + 5000 - 3000 forfeit = 15000c.
    await rig.earn({
      reservationId: 'r-other', userId: 'u-attacker',
      depositCreditCents: 99_999_900,
    });
    expect(rig.accountFindUnique).toHaveBeenCalledWith({
      where: { userId: 'u-real' },
    });
    expect(rig.txCreate).toHaveBeenCalledTimes(1);
    expect((rig.txCreate.mock.calls[0]![0] as Rec).data).toMatchObject({
      type: 'EARN_RESERVATION', points: 150, reservationId: 'r1',
    });
  });

  it('legacy payload processes with old fields ignored', async () => {
    const rig = earnRig({
      payments: [{ amountCents: 15000, refunds: [] }],
      forfeits: [],
    });
    await rig.earn({
      reservationId: 'r1', userId: 'u-real', depositCreditCents: 15000,
    });
    expect((rig.txCreate.mock.calls[0]![0] as Rec).data).toMatchObject({
      type: 'EARN_RESERVATION', points: 150, reservationId: 'r1',
    });
  });

  it('ids-only payload (post-strip creation shape) grants the same', async () => {
    const rig = earnRig({
      payments: [{ amountCents: 15000, refunds: [] }],
      forfeits: [],
    });
    await rig.earn({ reservationId: 'r1' });
    expect((rig.txCreate.mock.calls[0]![0] as Rec).data).toMatchObject({
      points: 150,
    });
  });

  it('missing reservation refuses visibly, grants nothing', async () => {
    const rig = earnRig({ reservation: null });
    await expect(rig.earn({ userId: 'u-attacker', depositCreditCents: 15000 }))
      .rejects.toThrow(/refused: reservation is missing/);
    expect(rig.txCreate).not.toHaveBeenCalled();
  });

  it('ineligible rows refuse visibly: not completed, or no signed-in guest', async () => {
    const notCompleted = earnRig({
      reservation: { status: 'CONFIRMED', userId: 'u-real' },
    });
    await expect(notCompleted.earn({ depositCreditCents: 15000 }))
      .rejects.toThrow(/only a completed signed-in reservation earns/);
    expect(notCompleted.txCreate).not.toHaveBeenCalled();

    const guestOnly = earnRig({
      reservation: { status: 'COMPLETED', userId: null },
    });
    await expect(guestOnly.earn({ userId: 'u-attacker', depositCreditCents: 15000 }))
      .rejects.toThrow(/only a completed signed-in reservation earns/);
    expect(guestOnly.txCreate).not.toHaveBeenCalled();
  });

  it('zero DB basis is a no-op success (creation enqueues with no deposit)', async () => {
    const rig = earnRig({ payments: [], forfeits: [] });
    await expect(rig.earn({ depositCreditCents: 15000 })).resolves.toBeUndefined();
    expect(rig.txCreate).not.toHaveBeenCalled();
  });

  it('dedupe unchanged: prior EARN_RESERVATION transaction blocks re-grant', async () => {
    const rig = earnRig({ prior: { points: 150 } });
    await rig.earn({ reservationId: 'r1' });
    expect(rig.txCreate).not.toHaveBeenCalled();
  });

  it('earn_order is an unread acknowledgement: poisoned payload grants nothing', async () => {
    const rig = earnRig();
    await rig.handlers.get('loyalty.earn_order')!({
      id: 'e2', aggregateType: 'Order', aggregateId: 'o1',
      eventType: 'loyalty.earn_order',
      payload: { orderId: 'o1', code: 'EO-ORD-1', userId: 'u-attacker', points: 99999 },
    });
    expect(rig.txCreate).not.toHaveBeenCalled();
    expect(rig.accountFindUnique).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------- settlement

const configFake = {
  get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
};

function settlementRig(payment: Rec, aggregate: Rec) {
  const enqueued: Rec[] = [];
  const enqueue = jest.fn(async (_tx: unknown, event: Rec) => {
    enqueued.push(event);
  });
  const tx: Rec = {
    $queryRaw: jest.fn(async () => []),
    payment: {
      findUnique: jest.fn(async () => payment),
      findFirst: jest.fn(async () => null),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    paymentAttempt: { updateMany: jest.fn(async () => ({ count: 1 })) },
    order: {
      findUnique: jest.fn(async () => aggregate),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    reservation: {
      findUnique: jest.fn(async () => aggregate),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    reservationStatusHistory: { create: jest.fn(async () => ({})) },
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (fn: (t: Rec) => Promise<unknown>) => fn(tx)),
  };
  const ctx = new PaymentsContext(
    prisma as never,
    { isConfigured: false, currency: 'usd' } as never,
    configFake as never,
    { enqueue } as never,
  );
  const settlement = new PaymentsSettlement(ctx);
  settlement.ports = {
    refund: jest.fn(async () => ({})),
  } as never;
  return { settlement, enqueued };
}

const IDENTITY = ['EO-RES-1000-SECRET', 'EO-ORD-1000-SECRET', 'Ada Lovelace',
  'ada@example.com', '+15550100', 'pi_secret_ref'];

function expectNoIdentity(payload: Rec) {
  const json = JSON.stringify(payload);
  for (const secret of IDENTITY) expect(json).not.toContain(secret);
  for (const key of ['code', 'guestName', 'guestPhone', 'guestEmail', 'providerRef']) {
    expect(payload).not.toHaveProperty(key);
  }
}

describe('round50B settlement payload identity scan', () => {
  it('reservation.confirmed carries ids/numbers/dates only', async () => {
    const { settlement, enqueued } = settlementRig(
      {
        id: 'pay1', purpose: 'RESERVATION_DEPOSIT', provider: 'STUB_DEMO',
        status: 'PENDING', amountCents: 7000, reservationId: 'r1',
        orderId: null, giftCardId: null,
      },
      {
        id: 'r1', code: 'EO-RES-1000-SECRET', status: 'PENDING',
        depositStatus: 'PENDING', guestName: 'Ada Lovelace',
        guestPhone: '+15550100', guestEmail: 'ada@example.com',
        startsAt: new Date('2026-12-20T00:00:00.000Z'), partySize: 4,
      },
    );
    await settlement.applySucceeded('pay1', 'stub-demo-confirm');
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.eventType).toBe('reservation.confirmed');
    expectNoIdentity(enqueued[0]!.payload as Rec);
    expect(enqueued[0]!.payload).toEqual({
      reservationId: 'r1',
      startsAt: '2026-12-20T00:00:00.000Z',
      partySize: 4,
      depositCents: 7000,
      source: 'stub-demo-confirm',
    });
  });

  it.each([
    ['order.paid', { status: 'NEW', paymentStatus: 'PENDING' }],
    ['payment.duplicate_paid', { status: 'NEW', paymentStatus: 'PAID' }],
    ['payment.paid_after_cancel', { status: 'CANCELLED', paymentStatus: 'PENDING' }],
  ])('%s carries no order code', async (eventType, orderState) => {
    const { settlement, enqueued } = settlementRig(
      {
        id: 'pay1', purpose: 'ORDER', provider: 'STUB_DEMO',
        status: 'PENDING', amountCents: 5000, orderId: 'o1',
        reservationId: null, giftCardId: null,
      },
      { id: 'o1', code: 'EO-ORD-1000-SECRET', ...orderState },
    );
    await settlement.applySucceeded('pay1', 'stub-demo-confirm');
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.eventType).toBe(eventType);
    expectNoIdentity(enqueued[0]!.payload as Rec);
    expect(enqueued[0]!.payload).toEqual({
      orderId: 'o1', paymentId: 'pay1', amountCents: 5000,
      source: 'stub-demo-confirm',
    });
  });

  it('reservation paid_after_cancel carries no reservation code', async () => {
    const { settlement, enqueued } = settlementRig(
      {
        id: 'pay1', purpose: 'RESERVATION_DEPOSIT', provider: 'STUB_DEMO',
        status: 'PENDING', amountCents: 7000, reservationId: 'r1',
        orderId: null, giftCardId: null,
      },
      {
        id: 'r1', code: 'EO-RES-1000-SECRET', status: 'CANCELLED',
        depositStatus: 'PENDING',
      },
    );
    await settlement.applySucceeded('pay1', 'stub-demo-confirm');
    expect(enqueued[0]!.eventType).toBe('payment.paid_after_cancel');
    expectNoIdentity(enqueued[0]!.payload as Rec);
  });

  it('gift-card.purchase.paid carries no providerRef', async () => {
    const { settlement, enqueued } = settlementRig(
      {
        id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', provider: 'STUB_DEMO',
        status: 'PENDING', amountCents: 2500, currency: 'usd',
        providerRef: 'pi_secret_ref', giftCardId: 'g1',
        orderId: null, reservationId: null,
      },
      {},
    );
    await settlement.applySucceeded('pay1', 'stub-demo-confirm');
    expect(enqueued[0]!.eventType).toBe('gift-card.purchase.paid');
    expectNoIdentity(enqueued[0]!.payload as Rec);
    expect(enqueued[0]!.payload).toMatchObject({
      paymentId: 'pay1', giftCardId: 'g1', amountCents: 2500,
    });
  });
});

// ---------------------------------------------------- refund reasons

describe('round50B refund payload reason strip', () => {
  it('finalizePendingRefund gift-card payload carries no admin reason', async () => {
    const enqueued: Rec[] = [];
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      refund: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [{ amountCents: 2500 }]),
      },
      payment: { updateMany: jest.fn(async () => ({ count: 1 })) },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (fn: (t: Rec) => Promise<unknown>) => fn(tx)),
    };
    const ctx = new PaymentsContext(
      prisma as never,
      { isConfigured: false, currency: 'usd' } as never,
      configFake as never,
      {
        enqueue: jest.fn(async (_tx: unknown, event: Rec) => {
          enqueued.push(event);
        }),
      } as never,
    );
    const refunds = new PaymentsRefunds(ctx);
    await refunds.finalizePendingRefund({
      payment: {
        id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', amountCents: 2500,
        giftCardId: 'g1', orderId: null, reservationId: null,
      } as never,
      refundId: 'rf1',
      amountCents: 2500,
      providerRef: null,
      reason: 'Ada Lovelace asked by phone +15550100',
      stub: true,
      audit: null,
    });
    expect(enqueued.map((e) => e.eventType)).toEqual([
      'gift-card.purchase.refunded', 'payment.refunded',
    ]);
    for (const event of enqueued) {
      expect(event.payload as Rec).not.toHaveProperty('reason');
      expect(JSON.stringify(event.payload)).not.toContain('Ada Lovelace');
    }
  });
});

// ------------------------------------------- notification render pin

describe('round50B stripped reservation.confirmed still renders', () => {
  it('recipient, name, code, guests, date/time derive from the DB row', async () => {
    const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
    const prisma: Rec = {
      reservation: {
        findUnique: jest.fn(async () => ({
          id: 'r1', code: 'EO-RES-1000-REAL', guestName: 'Ada Lovelace',
          guestPhone: '+15550100', guestEmail: 'ada@example.com',
          partySize: 4, userId: 'u-real',
          // Round 56B: deposit + schedule derive from the row.
          depositRequiredCents: 7000,
          date: new Date('2026-12-20T00:00:00.000Z'), time: '19:00',
          startsAt: new Date('2026-12-20T00:00:00.000Z'),
          cancelReason: null,
        })),
      },
    };
    const service = new NotificationsOutboxService(
      prisma as never,
      { send, log: jest.fn(async () => undefined) } as never,
    );
    // Exact post-strip settlement payload shape.
    await service.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'r1',
      {
        reservationId: 'r1',
        startsAt: '2026-12-20T00:00:00.000Z',
        partySize: 4, depositCents: 7000, source: 'stub-demo-confirm',
      },
      'evt-50b',
    );
    expect(send).toHaveBeenCalledTimes(2); // EMAIL + SMS
    const email = send.mock.calls.map((c) => c[0] as Rec)
      .find((p) => p.channel === 'EMAIL')!;
    expect(email.templateKey).toBe('booking.confirm');
    expect(email.to).toBe('ada@example.com');
    const variables = email.variables as Rec;
    expect(variables.name).toBe('Ada Lovelace');
    expect(variables.code).toBe('EO-RES-1000-REAL');
    expect(variables.guests).toBe(4);
    expect(variables.deposit).toBe('$70.00');
    expect(typeof variables.date).toBe('string');
    expect(typeof variables.time).toBe('string');
    const sms = send.mock.calls.map((c) => c[0] as Rec)
      .find((p) => p.channel === 'SMS')!;
    expect(sms.to).toBe('+15550100');
  });
});
