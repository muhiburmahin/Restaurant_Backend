/**
 * Round 57B: remaining payload display-variable audit.
 *
 * Default templates render none of these, but an admin template
 * may render any variable, so a poisoned payload must not
 * overstate money returned/restored or misstate promised terms:
 * - additionalDepositDueCents derives (required - credit);
 * - depositRefundCents/depositForfeitCents are event-time
 *   deltas capped at captured-minus-forfeits / the forfeit
 *   ledger;
 * - giftCardRestoredCents/pointsRestored are capped at their
 *   restore ledgers (and the order row's applied/redeemed);
 * - freeCancelHours/holdMinutes/noShowFeeCents are promise-time
 *   policy snapshots bounded to their creation clamps
 *   (holdMinutes also capped by the entry row's hold window);
 * - sweep: noShowFeeCents/totalRefundedCents were unguarded,
 *   tableLabel/areaName/areaSlug/timezone/promisedAt/type/
 *   paymentStatus/eventId/areaId now derive from rows,
 *   fullyRefunded derives from the refund ledger, linkage ids
 *   render only as the aggregate id, transition/actor snapshots
 *   are enum/boolean guarded, provenance never renders.
 */
import { NotificationsOutboxService } from '../modules/notifications/notifications-outbox.service';

type Rec = Record<string, unknown>;

function rig(rows: Record<string, unknown>) {
  const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
  const log = jest.fn(async (..._args: unknown[]) => undefined);
  const delivery = {
    send,
    log,
    getConfig: jest.fn(async () => ({ staffEmail: 'staff@example.com' })),
  };
  const model = (key: string) => ({
    findUnique: jest.fn(async (_args: Rec) => (
      (rows[key] as Rec | undefined) ?? null
    )),
  });
  const many = (key: string) => ({
    findMany: jest.fn(async (_args: Rec) => (
      (rows[key] as Rec[] | undefined) ?? []
    )),
  });
  const prisma: Rec = {
    reservation: model('reservation'),
    order: model('order'),
    enquiry: model('enquiry'),
    eventBooking: model('eventBooking'),
    waitlistEntry: model('waitlistEntry'),
    payment: { ...model('payment'), ...many('depositPayments') },
    refund: many('refunds'),
    outboxEvent: many('forfeits'),
    giftCardTransaction: many('giftRestores'),
    loyaltyTransaction: many('pointsRestores'),
    restaurantTable: model('restaurantTable'),
    restaurantProfile: { findFirst: jest.fn(async () => null) },
    notificationLog: { findFirst: jest.fn(async () => null) },
  };
  const service = new NotificationsOutboxService(
    prisma as never, delivery as never, () => 'https://example.com',
  );
  const variables = (templateKey: string): Rec => {
    const call = send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.templateKey === templateKey);
    expect(call).toBeDefined();
    return call!.variables as Rec;
  };
  return { service, send, log, variables };
}

const reservation = {
  id: 'res1', guestEmail: 'ada@example.com', guestPhone: '+15550100',
  userId: null, guestName: 'Ada', code: 'EO-RES-1000', partySize: 4,
  date: new Date('2026-12-20T00:00:00.000Z'), time: '19:00',
  startsAt: new Date('2026-12-21T00:00:00.000Z'),
  depositRequiredCents: 10000, cancelReason: 'changed plans',
  area: { slug: 'main', name: 'Main Dining' },
  location: { timezone: 'America/New_York' },
};

describe('round57B reservation deposit display variables', () => {
  it('cancelled: honest refund/forfeit render, poison caps at ledgers', async () => {
    const rows = {
      reservation,
      depositPayments: [{ amountCents: 10000, refunds: [] }],
      forfeits: [{ payload: { reservationId: 'res1', amountCents: 3000 } }],
    };
    const honest = rig(rows);
    await honest.service.handleOutboxEvent(
      'reservation.cancelled', 'Reservation', 'res1',
      {
        reservationId: 'res1', byGuest: true, freeCancelHours: 24,
        depositRefundCents: 7000, depositForfeitCents: 3000,
      },
      'evt-1',
    );
    expect(honest.variables('booking.cancelled')).toMatchObject({
      depositRefundCents: 7000, depositForfeitCents: 3000,
      freeCancelHours: 24, byGuest: true,
    });

    const poison = rig(rows);
    await poison.service.handleOutboxEvent(
      'reservation.cancelled', 'Reservation', 'res1',
      {
        reservationId: 'res-other', paymentId: 'pay-other',
        source: 'stripe', byGuest: 'yes', freeCancelHours: 9999,
        depositRefundCents: 999999, depositForfeitCents: 999999,
        noShowFeeCents: 99999999,
        areaName: 'Poison Room', areaSlug: 'poison',
        timezone: 'Poison/Zone',
      },
      'evt-2',
    );
    const vars = poison.variables('booking.cancelled');
    // Refund cap = captured 10000 - forfeited 3000; forfeit cap =
    // forfeit ledger total. Never beyond money actually held.
    expect(vars.depositRefundCents).toBe(7000);
    expect(vars.depositForfeitCents).toBe(3000);
    expect(vars.noShowFeeCents).toBe(1000000);
    expect(vars.freeCancelHours).toBeUndefined();
    expect(vars.byGuest).toBeUndefined();
    expect(vars.reservationId).toBe('res1');
    expect(vars.paymentId).toBeUndefined();
    expect(vars.source).toBeUndefined();
    expect(vars.areaName).toBe('Main Dining');
    expect(vars.areaSlug).toBe('main');
    expect(vars.timezone).toBe('America/New_York');
  });

  it('modified: additionalDepositDue derives from required minus credit', async () => {
    const r = rig({
      reservation,
      depositPayments: [{
        amountCents: 6000,
        refunds: [{ amountCents: 500 }],
      }],
      forfeits: [{ payload: { amountCents: 1000 } }],
    });
    await r.service.handleOutboxEvent(
      'reservation.modified', 'Reservation', 'res1',
      {
        reservationId: 'res1', freeCancelHours: 48,
        depositForfeitCents: 999999, additionalDepositDueCents: 999999,
      },
      'evt-1',
    );
    const vars = r.variables('booking.modified');
    // Credit = 6000 captured - 500 refunded - 1000 forfeited =
    // 4500; due = 10000 required - 4500.
    expect(vars.additionalDepositDueCents).toBe(5500);
    expect(vars.depositForfeitCents).toBe(1000);
    expect(vars.freeCancelHours).toBe(48);
  });

  it('modified after paying the top-up: due derives to 0, not the stale snapshot', async () => {
    const r = rig({
      reservation,
      depositPayments: [
        { amountCents: 6000, refunds: [] },
        { amountCents: 4000, refunds: [] },
      ],
      forfeits: [],
    });
    await r.service.handleOutboxEvent(
      'reservation.modified', 'Reservation', 'res1',
      { reservationId: 'res1', additionalDepositDueCents: 4000 },
      'evt-1',
    );
    expect(r.variables('booking.modified').additionalDepositDueCents)
      .toBe(0);
  });

  it('no deposit captured: refund/forfeit poison caps to 0', async () => {
    const r = rig({ reservation, depositPayments: [], forfeits: [] });
    await r.service.handleOutboxEvent(
      'reservation.no_show', 'Reservation', 'res1',
      {
        reservationId: 'res1', fromStatus: 'CONFIRMED',
        toStatus: 'NO_SHOW', depositRefundCents: 5000,
        depositForfeitCents: 5000, noShowFeeCents: -1,
      },
      'evt-1',
    );
    const vars = r.variables('booking.no_show');
    expect(vars.depositRefundCents).toBe(0);
    expect(vars.depositForfeitCents).toBe(0);
    expect(vars.noShowFeeCents).toBeUndefined();
    expect(vars.fromStatus).toBe('CONFIRMED');
    expect(vars.toStatus).toBe('NO_SHOW');
  });

  it('transition snapshot outside the enum never renders', async () => {
    const r = rig({ reservation });
    await r.service.handleOutboxEvent(
      'reservation.status_changed', 'Reservation', 'res1',
      {
        reservationId: 'res1', fromStatus: 'READY',
        toStatus: 'call 555-0100 now',
      },
      'evt-1',
    );
    const vars = r.variables('booking.seated');
    expect(vars.fromStatus).toBeUndefined();
    expect(vars.toStatus).toBeUndefined();
  });
});

const order = {
  id: 'ord1', guestEmail: 'ada@example.com', guestPhone: '+15550100',
  userId: 'u1', guestName: 'Ada', code: 'EO-ORD-1000',
  totalCents: 5000, cancelReason: 'changed mind', status: 'CANCELLED',
  pickupCode: null, type: 'PICKUP', paymentStatus: 'PAID',
  promisedAt: new Date('2026-12-20T19:30:00.000Z'),
  giftCardAppliedCents: 800, pointsRedeemed: 25,
};

describe('round57B order restore display variables', () => {
  it('cancelled: gift/points poison caps at restore ledgers', async () => {
    const r = rig({
      order,
      giftRestores: [{ amountCents: 500 }],
      pointsRestores: [{ points: 10 }],
    });
    await r.service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord1',
      {
        orderId: 'ord-other', totalCents: 999999,
        giftCardRestoredCents: 999999, pointsRestored: 999999,
        freeCancelHours: 24, holdMinutes: 10,
      },
      'evt-1',
    );
    const vars = r.variables('order.cancelled');
    expect(vars.giftCardRestoredCents).toBe(500);
    expect(vars.pointsRestored).toBe(10);
    expect(vars.orderId).toBe('ord1');
    expect(vars.freeCancelHours).toBeUndefined();
    expect(vars.holdMinutes).toBeUndefined();
  });

  it('no restore ledger rows: restored amounts render 0, never the snapshot', async () => {
    const r = rig({ order, giftRestores: [], pointsRestores: [] });
    await r.service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord1',
      {
        orderId: 'ord1', giftCardRestoredCents: 800, pointsRestored: 25,
      },
      'evt-1',
    );
    const vars = r.variables('order.cancelled');
    expect(vars.giftCardRestoredCents).toBe(0);
    expect(vars.pointsRestored).toBe(0);
  });

  it('created: type/paymentStatus/promisedAt derive from the row', async () => {
    const r = rig({ order });
    await r.service.handleOutboxEvent(
      'order.created', 'Order', 'ord1',
      {
        orderId: 'ord1', type: 'DELIVERY', paymentStatus: 'REFUNDED',
        promisedAt: '2027-01-01T00:00:00.000Z', totalCents: 5000,
      },
      'evt-1',
    );
    const vars = r.variables('order.placed');
    expect(vars.type).toBe('PICKUP');
    expect(vars.paymentStatus).toBe('PAID');
    expect(vars.promisedAt).toBe('2026-12-20T19:30:00.000Z');
  });
});

describe('round57B waitlist hold display variables', () => {
  const entry = {
    id: 'w1', guestName: 'Ada', guestPhone: '+15550100', partySize: 2,
    smsConsent: true, areaId: 'area-1',
    notifiedAt: new Date('2026-12-20T19:00:00.000Z'),
    holdExpiresAt: new Date('2026-12-20T19:10:00.000Z'),
  };

  it('notified: holdMinutes caps at the row window, table label derives', async () => {
    const r = rig({
      waitlistEntry: entry,
      restaurantTable: { id: 't1', label: 'T12' },
    });
    await r.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      {
        waitlistEntryId: 'w-other', partySize: 2, holdMinutes: 240,
        holdExpiresAt: '2027-01-01T00:00:00.000Z',
        tableId: 't1', tableLabel: 'Poison Table', areaId: 'area-poison',
      },
      'evt-1',
    );
    const vars = r.variables('waitlist.ready');
    expect(vars.holdMinutes).toBe(10);
    expect(vars.tableLabel).toBe('T12');
    expect(vars.tableId).toBe('t1');
    expect(vars.areaId).toBe('area-1');
    expect(vars.holdExpiresAt).toBe('2026-12-20T19:10:00.000Z');
    expect(vars.waitlistEntryId).toBe('w1');
  });

  it('phantom table id: label and id never render', async () => {
    const r = rig({ waitlistEntry: entry, restaurantTable: null });
    await r.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      {
        waitlistEntryId: 'w1', holdMinutes: 10,
        tableId: 't-phantom', tableLabel: 'T99',
      },
      'evt-1',
    );
    const vars = r.variables('waitlist.ready');
    expect(vars.tableLabel).toBeUndefined();
    expect(vars.tableId).toBeUndefined();
    expect(vars.holdMinutes).toBe(10);
  });

  it('row hold cleared: bounded snapshot stands, out-of-clamp drops', async () => {
    const cleared = { ...entry, holdExpiresAt: null };
    const honest = rig({ waitlistEntry: cleared });
    await honest.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1', holdMinutes: 15 },
      'evt-1',
    );
    expect(honest.variables('waitlist.ready').holdMinutes).toBe(15);

    const poison = rig({ waitlistEntry: cleared });
    await poison.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1', holdMinutes: 9999 },
      'evt-2',
    );
    expect(poison.variables('waitlist.ready').holdMinutes)
      .toBeUndefined();
  });
});

describe('round57B sweep: formatted/brand/status pass-throughs', () => {
  it('pre-formatted money, brand and foreign status/date never render', async () => {
    const r = rig({ order });
    await r.service.handleOutboxEvent(
      'order.cancelled', 'Order', 'ord1',
      {
        orderId: 'ord1', deposit: '$999.00', total: '$999.00',
        amount: '$999.00', quoteTotal: '$999.00',
        restaurantName: 'Poison Palace', status: 'HIRED',
        date: '2027-01-01', time: '23:59',
      },
      'evt-1',
    );
    const vars = r.variables('order.cancelled');
    expect(vars.deposit).toBeUndefined();
    expect(vars.amount).toBeUndefined();
    expect(vars.quoteTotal).toBeUndefined();
    expect(vars.restaurantName).toBeUndefined();
    expect(vars.status).toBeUndefined();
    expect(vars.date).toBeUndefined();
    expect(vars.time).toBeUndefined();
    // {total} still derives from the order row cents.
    expect(vars.total).toBe('$50.00');
  });
});

describe('round57B payment refund display variables', () => {
  it('totalRefundedCents/fullyRefunded derive from the refund ledger', async () => {
    const r = rig({
      payment: {
        id: 'pay1', amountCents: 4200,
        order: {
          guestName: 'Ada', guestEmail: 'ada@example.com',
          guestPhone: null, code: 'EO-ORD-1000', userId: null,
        },
        reservation: null, eventBooking: null, enquiry: null,
        giftCard: null,
      },
      refunds: [
        { id: 'ref-1', amountCents: 1000 },
        { id: 'ref-2', amountCents: 500 },
      ],
    });
    await r.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      {
        paymentId: 'pay-other', refundId: 'ref-2', amountCents: 999999,
        totalRefundedCents: 999999, fullyRefunded: true,
      },
      'evt-1',
    );
    const vars = r.variables('payment.refunded');
    expect(vars.amount).toBe('$5.00');
    expect(vars.totalRefundedCents).toBe(1500);
    expect(vars.fullyRefunded).toBe(false);
    expect(vars.paymentId).toBe('pay1');
  });
});
