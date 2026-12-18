/**
 * Round 49B: notification handler payload distrust.
 *
 * - reservation.* payloads no longer carry guest identity or the
 *   free-text cancel reason (creation-side strip in reservations);
 *   the generic handler re-derives recipient, name, code and
 *   {reason} from the DB reservation row at send time. An
 *   anonymized row (guestPhone scrubbed to '0000000', email null)
 *   resolves to no recipient — logged, never texted.
 * - payment.succeeded confirms seats / a booked enquiry
 *   (money-adjacent eligibility) but trusted the payload's
 *   eventBookingId/enquiryId outright. It now derives linkage and
 *   eligibility from the payment row (must exist, be an
 *   event-ticket/enquiry-deposit payment, and still be captured);
 *   payload ids/amount/purpose are ignored, and a missing
 *   paymentId throws so the event dead-letters visibly.
 */
import { NotificationsOutboxService } from './notifications-outbox.service';

type Rec = Record<string, unknown>;

function deliveryRig() {
  const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
  const log = jest.fn(async (..._args: unknown[]) => undefined);
  return { send, log };
}

function reservationRow(overrides: Rec = {}): Rec {
  return {
    id: 'res-1',
    code: 'EO-RES-1000-REAL',
    guestName: 'Ada Lovelace',
    guestPhone: '+15550100',
    guestEmail: 'ada@example.com',
    partySize: 4,
    userId: null,
    date: new Date('2026-12-20T00:00:00.000Z'),
    time: '19:00',
    cancelReason: 'guest changed plans',
    ...overrides,
  };
}

describe('round49B reservation notification DB derivation', () => {
  it('cancelled: recipient, name, code and reason derive from the row', async () => {
    const delivery = deliveryRig();
    const prisma: Rec = {
      reservation: { findUnique: jest.fn(async () => reservationRow()) },
    };
    const service = new NotificationsOutboxService(
      prisma as never, delivery as never,
    );
    // Minimal post-49B payload: no identity, no free-text reason.
    await service.handleOutboxEvent(
      'reservation.cancelled', 'Reservation', 'res-1',
      {
        reservationId: 'res-1', partySize: 4, byGuest: true,
        depositRefundCents: 7000, depositForfeitCents: 3000,
      },
      'evt-1',
    );
    expect(delivery.send).toHaveBeenCalledTimes(2); // EMAIL + SMS
    const email = delivery.send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.channel === 'EMAIL')!;
    expect(email.to).toBe('ada@example.com');
    const variables = email.variables as Rec;
    expect(variables.name).toBe('Ada Lovelace');
    expect(variables.code).toBe('EO-RES-1000-REAL');
    expect(variables.reason).toBe('guest changed plans');
    const sms = delivery.send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.channel === 'SMS')!;
    expect(sms.to).toBe('+15550100');
  });

  it('anonymized row: placeholder phone is no recipient, nothing sent', async () => {
    const delivery = deliveryRig();
    const prisma: Rec = {
      reservation: {
        findUnique: jest.fn(async () => reservationRow({
          guestName: 'Deleted Customer',
          guestPhone: '0000000',
          guestEmail: null,
          cancelReason: null,
        })),
      },
    };
    const service = new NotificationsOutboxService(
      prisma as never, delivery as never,
    );
    await service.handleOutboxEvent(
      'reservation.cancelled', 'Reservation', 'res-1',
      { reservationId: 'res-1', partySize: 4, byGuest: true },
      'evt-2',
    );
    expect(delivery.send).not.toHaveBeenCalled();
    expect(delivery.log).toHaveBeenCalledTimes(1);
    expect(delivery.log.mock.calls[0]![1]).toBe('FAILED');
  });

  it('legacy payload identity/reason ignored for the aggregate row (55B)', async () => {
    const delivery = deliveryRig();
    const prisma: Rec = {
      reservation: { findUnique: jest.fn(async () => reservationRow()) },
    };
    const service = new NotificationsOutboxService(
      prisma as never, delivery as never,
    );
    await service.handleOutboxEvent(
      'reservation.cancelled', 'Reservation', 'res-1',
      {
        reservationId: 'res-1', code: 'EO-RES-1000-REAL',
        guestName: 'Ada Lovelace', guestPhone: '+15550100',
        guestEmail: 'ada@example.com', reason: 'legacy reason',
      },
      'evt-3',
    );
    expect(delivery.send).toHaveBeenCalledTimes(2);
    const email = delivery.send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.channel === 'EMAIL')!;
    expect((email.variables as Rec).reason).toBe('guest changed plans');
  });
});

interface PaymentRigOpts {
  payment?: Rec | null;
  bookingClaim?: number;
  enquiryClaim?: number;
}

function paymentRig(opts: PaymentRigOpts = {}) {
  const delivery = deliveryRig();
  const bookingUpdateMany = jest.fn(async (_arg: Rec) => ({
    count: opts.bookingClaim ?? 1,
  }));
  const enquiryUpdateMany = jest.fn(async (_arg: Rec) => ({
    count: opts.enquiryClaim ?? 1,
  }));
  const auditCreate = jest.fn(async (_arg: Rec) => ({}));
  const prisma: Rec = {
    payment: {
      findUnique: jest.fn(async () =>
        opts.payment === undefined
          ? {
              id: 'pay-1', purpose: 'EVENT_TICKET', status: 'PAID',
              eventBookingId: 'book-1', enquiryId: null,
            }
          : opts.payment,
      ),
    },
    eventBooking: {
      updateMany: bookingUpdateMany,
      findUnique: jest.fn(async () => ({
        id: 'book-1', status: 'CONFIRMED', paymentStatus: 'PAID',
        guestEmail: 'ada@example.com', guestName: 'Ada', code: 'EV-1',
        userId: null,
      })),
    },
    enquiry: {
      updateMany: enquiryUpdateMany,
      findUnique: jest.fn(async () => ({
        id: 'enq-1', guestEmail: 'ada@example.com',
        guestName: 'Ada', code: 'EN-1',
      })),
    },
    auditLog: { create: auditCreate },
  };
  const service = new NotificationsOutboxService(
    prisma as never, delivery as never,
  );
  return { service, delivery, bookingUpdateMany, enquiryUpdateMany, auditCreate };
}

describe('round49B payment.succeeded payload distrust', () => {
  it('poisoned payload ids are ignored; the payment row linkage confirms', async () => {
    const r = paymentRig();
    await r.service.handlePaymentSucceeded({
      paymentId: 'pay-1',
      purpose: 'ORDER',
      eventBookingId: 'book-EVIL',
      enquiryId: 'enq-EVIL',
      amountCents: 999_999,
      source: 'poison',
    });
    expect(r.bookingUpdateMany).toHaveBeenCalledTimes(1);
    const where = (r.bookingUpdateMany.mock.calls[0]![0] as Rec).where as Rec;
    expect(where.id).toBe('book-1');
    expect(r.enquiryUpdateMany).not.toHaveBeenCalled();
    expect(r.delivery.send).toHaveBeenCalledTimes(1);
  });

  it('enquiry deposit derives from the row too', async () => {
    const r = paymentRig({
      payment: {
        id: 'pay-1', purpose: 'ENQUIRY_DEPOSIT', status: 'PAID',
        eventBookingId: null, enquiryId: 'enq-1',
      },
    });
    await r.service.handlePaymentSucceeded({
      paymentId: 'pay-1', eventBookingId: 'book-EVIL', enquiryId: 'enq-EVIL',
    });
    expect(r.bookingUpdateMany).not.toHaveBeenCalled();
    expect(r.enquiryUpdateMany).toHaveBeenCalledTimes(1);
    const where = (r.enquiryUpdateMany.mock.calls[0]![0] as Rec).where as Rec;
    expect(where.id).toBe('enq-1');
  });

  it.each(['PENDING', 'FAILED', 'REFUNDED', 'UNPAID'])(
    '%s payment confirms nothing and is audited',
    async (status) => {
      const r = paymentRig({
        payment: {
          id: 'pay-1', purpose: 'EVENT_TICKET', status,
          eventBookingId: 'book-1', enquiryId: null,
        },
      });
      await r.service.handlePaymentSucceeded({
        paymentId: 'pay-1', eventBookingId: 'book-1',
      });
      expect(r.bookingUpdateMany).not.toHaveBeenCalled();
      expect(r.delivery.send).not.toHaveBeenCalled();
      expect(r.auditCreate).toHaveBeenCalledTimes(1);
    },
  );

  it('partially refunded payment still confirms (money still kept)', async () => {
    const r = paymentRig({
      payment: {
        id: 'pay-1', purpose: 'EVENT_TICKET', status: 'PARTIALLY_REFUNDED',
        eventBookingId: 'book-1', enquiryId: null,
      },
    });
    await r.service.handlePaymentSucceeded({ paymentId: 'pay-1' });
    expect(r.bookingUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('wrong-purpose payment confirms nothing', async () => {
    const r = paymentRig({
      payment: {
        id: 'pay-1', purpose: 'ORDER', status: 'PAID',
        eventBookingId: 'book-1', enquiryId: null,
      },
    });
    await r.service.handlePaymentSucceeded({
      paymentId: 'pay-1', eventBookingId: 'book-1',
    });
    expect(r.bookingUpdateMany).not.toHaveBeenCalled();
    expect(r.auditCreate).toHaveBeenCalledTimes(1);
  });

  it('missing paymentId throws instead of confirming on payload ids', async () => {
    const r = paymentRig();
    await expect(
      r.service.handlePaymentSucceeded({ eventBookingId: 'book-1' }),
    ).rejects.toThrow(/missing paymentId/);
    expect(r.bookingUpdateMany).not.toHaveBeenCalled();
  });

  it('missing payment row throws (visible dead-letter)', async () => {
    const r = paymentRig({ payment: null });
    await expect(
      r.service.handlePaymentSucceeded({
        paymentId: 'pay-gone', eventBookingId: 'book-1',
      }),
    ).rejects.toThrow(/payment is missing/);
    expect(r.bookingUpdateMany).not.toHaveBeenCalled();
  });
});
