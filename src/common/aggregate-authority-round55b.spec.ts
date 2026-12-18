/**
 * Round 55B: aggregate-authority sweep completion.
 *
 * Handler inventory (every registerHandler + payload-id reader):
 * - reservation deposit refund/intent/forfeit, order refund,
 *   payment.succeeded: aggregate pinned in round 54C.
 * - loyalty.earn_reservation: aggregate reservation, payload
 *   unread (50B); loyalty.earn_order: unread acknowledgement.
 *   Legacy points/depositCreditCents/userId never read.
 * - gift-card.purchase.paid/refunded: aggregate is the card (or
 *   payment pre-issuance), payload paymentId is linkage by
 *   design — 55B validates the payment links back to the
 *   aggregate before issuing/clawing back. Payload amounts are
 *   never read; clawback derives from DB refund rows, and the
 *   providerMeta applied-total is shape-guarded.
 * - staff.invited: aggregate User; payload token is linkage by
 *   design (Invitation stores only its hash) — 55B binds
 *   recipient + invitation email to the aggregate user.
 * - Generic EVENT_NOTIFICATIONS (reservation/order/waitlist/
 *   event/enquiry/careers/review/contact/newsletter/gift-card/
 *   payment aggregates): 54C pinned derivation to aggregateId
 *   but payload identity still won when present. 55B: recipient,
 *   name, code, reason, pickupCode, topic, roleTitle, userId and
 *   waitlist smsConsent derive from the aggregate row only.
 *   Payload keeps only shape-checked event-time snapshots:
 *   schedule/party size, careers transition status, event hold
 *   expiry/waitlist position, payment refund-delta amount
 *   (display-only), deposit-required snapshot, and the signed
 *   newsletter link (path-shape checked; host is config-minted
 *   at creation and cannot be re-derived at drain — residual).
 * - order.status_changed: payload toStatus gates the order.ready
 *   forward; recipient/code/pickupCode derive from the aggregate
 *   order, pickupCode only while the row status makes it visible.
 * - payment.alert: staff-only; paymentId is the aggregate (54C),
 *   amount shape-guarded and the Stripe-event body dedupe scoped
 *   to the aggregate (55B).
 * - Waitlist bound-table read-back (not a handler): aggregate is
 *   the entry, payload tableId is the binding by design (no
 *   schema column); 55B validates the table row and derives the
 *   label from it. Residual: a payload naming a different real
 *   fitting table still reads as the binding / held table.
 *
 * Numeric payload shape guards (55B): notification money/count
 * variables render only non-negative integer cents / positive
 * integer counts; enquiry quote/deposit and order total derive
 * from the row; payment delta amounts are display-only.
 */
import { GiftCardsIssueCommands } from '../modules/gift-cards/gift-cards-issue.commands';
import { GiftCardsPurchaseCommands } from '../modules/gift-cards/gift-cards-purchase.commands';
import { NotificationsOutboxService } from '../modules/notifications/notifications-outbox.service';
import { StaffService } from '../modules/staff/staff.service';
import { WaitlistContext } from '../modules/waitlist/waitlist-context';

type Rec = Record<string, unknown>;

// ------------------------------------------------------- notifications
function notificationRig(rows: Record<string, unknown>) {
  const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
  const log = jest.fn(async (..._args: unknown[]) => undefined);
  const delivery = {
    send,
    log,
    getConfig: jest.fn(async () => ({ staffEmail: 'staff@example.com' })),
  };
  const model = (key: string) => ({
    findUnique: jest.fn(async () => rows[key] ?? null),
  });
  const prisma: Rec = {
    reservation: model('reservation'),
    order: model('order'),
    enquiry: model('enquiry'),
    eventBooking: model('eventBooking'),
    jobApplication: model('jobApplication'),
    review: model('review'),
    waitlistEntry: model('waitlistEntry'),
    contactMessage: model('contactMessage'),
    newsletterSubscriber: model('newsletterSubscriber'),
    giftCard: model('giftCard'),
    payment: model('payment'),
    // Round 56B: refund ledger for payment.refunded derivation.
    refund: {
      findMany: jest.fn(async () => (rows.refunds as Rec[] | undefined) ?? []),
    },
    restaurantProfile: { findFirst: jest.fn(async () => null) },
    notificationLog: {
      findFirst: jest.fn(async (args: Rec) => {
        // Honour the aggregate-scoped dedupe predicate.
        const where = args.where as Rec;
        return where.relatedId === 'pay-other' ? { id: 'log-1' } : null;
      }),
    },
  };
  const service = new NotificationsOutboxService(
    prisma as never, delivery as never,
  );
  const sent = (templateKey: string): Rec => {
    const call = send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.templateKey === templateKey);
    expect(call).toBeDefined();
    return call!;
  };
  return { service, send, log, sent, prisma };
}

describe('round55B generic notifications: aggregate identity wins', () => {
  it('enquiry.quoted: poisoned email/code/quote/deposit never render', async () => {
    const r = notificationRig({
      enquiry: {
        id: 'q1', code: 'EO-CAT-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null,
        quoteTotalCents: 50000, depositDueCents: 10000,
      },
    });
    await r.service.handleOutboxEvent(
      'enquiry.quoted', 'Enquiry', 'q1',
      {
        enquiryId: 'q-other', email: 'evil@example.com',
        code: 'EO-CAT-9999', name: 'Eve',
        quoteTotalCents: -1, depositCents: 12.5,
      },
      'evt-1',
    );
    const mail = r.sent('enquiry.quoted');
    expect(mail.to).toBe('ada@example.com');
    expect(mail.variables).toMatchObject({
      name: 'Ada', code: 'EO-CAT-1000',
      quoteTotal: '$500.00', deposit: '$100.00',
    });
  });

  it('careers: recipient/code/role derive; valid status snapshot, invalid dropped', async () => {
    const r = notificationRig({
      jobApplication: {
        id: 'a1', code: 'EO-APP-1000', fullName: 'Ada',
        email: 'ada@example.com', phone: null, status: 'HIRED',
        role: { title: 'Host' },
      },
    });
    await r.service.handleOutboxEvent(
      'careers.application.status_changed', 'JobApplication', 'a1',
      {
        applicationId: 'a-other', email: 'evil@example.com',
        code: 'EO-APP-9999', roleTitle: 'Owner', status: 'INTERVIEW',
      },
      'evt-1',
    );
    expect(r.sent('careers.application.status').to).toBe('ada@example.com');
    expect(r.sent('careers.application.status').variables).toMatchObject({
      code: 'EO-APP-1000', roleTitle: 'Host', status: 'INTERVIEW',
    });

    const bad = notificationRig({
      jobApplication: {
        id: 'a1', code: 'EO-APP-1000', fullName: 'Ada',
        email: 'ada@example.com', phone: null, status: 'HIRED',
        role: { title: 'Host' },
      },
    });
    await bad.service.handleOutboxEvent(
      'careers.application.status_changed', 'JobApplication', 'a1',
      { applicationId: 'a1', status: 'PROMOTED_TO_OWNER' },
      'evt-2',
    );
    expect(bad.sent('careers.application.status').variables)
      .toMatchObject({ status: 'HIRED' });
  });

  it('event waitlisted: poisoned position shape dropped for the row value', async () => {
    const r = notificationRig({
      eventBooking: {
        id: 'b1', code: 'EO-EVT-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null, userId: null,
        holdExpiresAt: null, waitlistPosition: 3,
      },
    });
    await r.service.handleOutboxEvent(
      'event.booking.waitlisted', 'EventBooking', 'b1',
      {
        bookingId: 'b-other', email: 'evil@example.com',
        code: 'EO-EVT-9999', waitlistPosition: -2.5,
      },
      'evt-1',
    );
    const mail = r.sent('event.booking.waitlisted');
    expect(mail.to).toBe('ada@example.com');
    expect(mail.variables).toMatchObject({
      code: 'EO-EVT-1000', waitlistPosition: 3,
    });
  });

  it('contact: staff alert and ack derive from the aggregate message', async () => {
    const r = notificationRig({
      contactMessage: {
        id: 'm1', code: 'EO-MSG-1000', name: 'Ada',
        email: 'ada@example.com', phone: null, topic: 'CATERING',
        userId: null,
      },
    });
    await r.service.handleOutboxEvent(
      'contact.message.received', 'ContactMessage', 'm1',
      {
        contactMessageId: 'm-other', guestEmail: 'evil@example.com',
        code: 'EO-MSG-9999', topic: 'REFUND', name: 'Eve',
      },
      'evt-1',
    );
    expect(r.sent('contact.received').to).toBe('staff@example.com');
    expect(r.sent('contact.received').variables).toMatchObject({
      name: 'Ada', code: 'EO-MSG-1000', topic: 'CATERING',
    });
    expect(r.sent('contact.acknowledged').to).toBe('ada@example.com');
  });

  it('review: payload identity cannot override consent or recipient', async () => {
    const denied = notificationRig({
      review: {
        guestConsentContact: false, deletedAt: null, userId: 'u1',
        user: {
          email: 'ada@example.com', phone: null,
          firstName: 'Ada', deletedAt: null,
        },
      },
    });
    await denied.service.handleOutboxEvent(
      'review.recovery_contact', 'Review', 'rev1',
      { reviewId: 'rev-other', email: 'evil@example.com', name: 'Eve' },
      'evt-1',
    );
    expect(denied.send).not.toHaveBeenCalled();
    expect(denied.log.mock.calls[0]![1]).toBe('FAILED');
  });

  it('newsletter: recipient derives; malformed link shape is dropped', async () => {
    const r = notificationRig({
      newsletterSubscriber: { id: 's1', email: 'ada@example.com', name: 'Ada' },
    });
    await r.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's-other', email: 'evil@example.com', name: 'Eve',
        confirmUrl: 'https://evil.example/phish?token=abc',
      },
      'evt-1',
    );
    const mail = r.sent('newsletter.confirm');
    expect(mail.to).toBe('ada@example.com');
    expect((mail.variables as Rec).confirmUrl).toBeUndefined();
    expect((mail.variables as Rec).name).toBe('Ada');
  });

  it('waitlist: payload smsConsent/phone cannot override the entry row', async () => {
    const withdrawn = notificationRig({
      waitlistEntry: {
        id: 'w1', guestName: 'Ada', guestPhone: '+15550100',
        partySize: 2, smsConsent: false,
      },
    });
    await withdrawn.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      {
        waitlistEntryId: 'w-other', phone: '+15550999',
        smsConsent: true, partySize: 2,
      },
      'evt-1',
    );
    expect(withdrawn.send).not.toHaveBeenCalled();
    expect(withdrawn.log.mock.calls[0]![1]).toBe('SKIPPED_NO_CONSENT');

    const consented = notificationRig({
      waitlistEntry: {
        id: 'w1', guestName: 'Ada', guestPhone: '+15550100',
        partySize: 2, smsConsent: true,
      },
    });
    await consented.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1', phone: '+15550999', smsConsent: false },
      'evt-2',
    );
    expect(consented.sent('waitlist.ready').to).toBe('+15550100');
  });

  it('payment.refunded: recipient derives; amount is shape-guarded display', async () => {
    const payment = {
      id: 'pay1', amountCents: 4200,
      order: {
        guestName: 'Ada', guestEmail: 'ada@example.com',
        guestPhone: null, code: 'EO-ORD-1000', userId: null,
      },
      reservation: null, eventBooking: null, enquiry: null, giftCard: null,
    };
    const poisoned = notificationRig({
      payment,
      refunds: [{ id: 'ref-1', amountCents: 4200 }],
    });
    await poisoned.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      { paymentId: 'pay-other', email: 'evil@example.com', amountCents: -500 },
      'evt-1',
    );
    expect(poisoned.sent('payment.refunded').to).toBe('ada@example.com');
    expect(poisoned.sent('payment.refunded').variables)
      .toMatchObject({ code: 'EO-ORD-1000', amount: '$42.00' });

    // Honest partial-refund delta still renders (display-only;
    // round 56B capped at / derived from the refund ledger).
    const delta = notificationRig({
      payment,
      refunds: [{ id: 'ref-1', amountCents: 1000 }],
    });
    await delta.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      { paymentId: 'pay1', amountCents: 1000 },
      'evt-2',
    );
    expect(delta.sent('payment.refunded').variables)
      .toMatchObject({ amount: '$10.00' });
  });

  it('reservation: guests/date/time shape-checked against the snapshot', async () => {
    const r = notificationRig({
      reservation: {
        id: 'res1', code: 'EO-RES-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: '+15550100',
        userId: null, partySize: 4, depositRequiredCents: 2500,
        date: new Date('2026-12-20T00:00:00.000Z'), time: '19:00',
        startsAt: new Date('2026-12-20T19:00:00.000Z'),
        cancelReason: null,
      },
    });
    await r.service.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res1',
      {
        reservationId: 'res-other', email: 'evil@example.com',
        // Round 56B: valid-shape poison too — row wins anyway.
        partySize: 99, date: '1999-01-01', time: '03:00',
        startsAt: '2026-12-21T00:00:00.000Z',
        depositRequiredCents: 999999,
      },
      'evt-1',
    );
    const mail = r.sent('booking.confirm');
    expect(mail.to).toBe('ada@example.com');
    const variables = mail.variables as Rec;
    expect(variables.guests).toBe(4);
    expect(variables.date).not.toBe('1999-01-01');
    expect(variables.deposit).toBe('$25.00');
  });

  it('order.created: poisoned total cannot override the row total', async () => {
    const r = notificationRig({
      order: {
        id: 'o1', code: 'EO-ORD-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null, userId: null,
        totalCents: 4200, status: 'NEW', cancelReason: null,
        pickupCode: null,
      },
    });
    await r.service.handleOutboxEvent(
      'order.created', 'Order', 'o1',
      { orderId: 'o-other', email: 'evil@example.com', totalCents: 999999 },
      'evt-1',
    );
    expect(r.sent('order.placed').to).toBe('ada@example.com');
    expect(r.sent('order.placed').variables)
      .toMatchObject({ total: '$42.00', code: 'EO-ORD-1000' });
  });

  it('payment.alert: amount shape-guarded, dedupe scoped to aggregate', async () => {
    const r = notificationRig({});
    await r.service.handleOutboxEvent(
      'payment.alert', 'Payment', 'pay-real',
      {
        action: 'payment.webhook_mismatch', outcome: 'alert',
        paymentId: 'pay-other', stripeEventId: 'evt_stripe_1',
        amountCents: Number.NaN,
      },
      'evt-1',
    );
    const mail = r.sent('payment.alert');
    expect(mail.to).toBe('staff@example.com');
    expect(mail.variables).toMatchObject({
      paymentId: 'pay-real', amount: 'unknown',
    });
    const findFirst = (r.prisma.notificationLog as Rec)
      .findFirst as jest.Mock;
    expect((findFirst.mock.calls[0]![0] as Rec).where)
      .toMatchObject({ relatedId: 'pay-real' });
  });
});

// ------------------------------------------------------------ staff invite
function staffRig(opts: {
  user?: Rec | null;
  invitation?: Rec | null;
} = {}) {
  const email = { send: jest.fn(async (_m: Rec) => ({ providerRef: 'e1' })) };
  const prisma: Rec = {
    user: {
      findUnique: jest.fn(async (args: Rec) => {
        const id = (args.where as Rec).id;
        if (opts.user !== undefined) return opts.user;
        return id === 'user-1'
          ? { email: 'host@example.com', firstName: 'Harriet', deletedAt: null }
          : { email: 'evil@example.com', firstName: 'Eve', deletedAt: null };
      }),
    },
    invitation: {
      findFirst: jest.fn(async () => (opts.invitation === undefined
        ? { id: 'inv-1', email: 'host@example.com' }
        : opts.invitation)),
    },
    $executeRaw: jest.fn(async (..._args: unknown[]) => 1),
  };
  const registerHandler = jest.fn();
  const service = new StaffService(
    prisma as never, email as never,
    { get: jest.fn(() => 'https://example.com') } as never,
    { registerHandler } as never,
  );
  service.onModuleInit();
  const handler = registerHandler.mock.calls[0]![1] as (
    event: Rec,
  ) => Promise<void>;
  return { email, prisma, handler };
}

describe('round55B staff.invited aggregate authority', () => {
  it('payload userId/email cannot redirect the set-password token', async () => {
    const r = staffRig();
    await r.handler({
      id: 'evt-1', aggregateType: 'User', aggregateId: 'user-1',
      eventType: 'staff.invited',
      payload: {
        userId: 'user-2', email: 'evil@example.com', firstName: 'Eve',
        token: 'sekrit-token',
      },
    });
    expect(r.email.send).toHaveBeenCalledTimes(1);
    const mail = r.email.send.mock.calls[0]![0] as Rec;
    expect(mail.to).toBe('host@example.com');
    expect(mail.text).toContain('Hi Harriet,');
  });

  it('a token minted for another invitee is stripped, never mailed', async () => {
    const r = staffRig({
      invitation: { id: 'inv-2', email: 'other@example.com' },
    });
    await r.handler({
      id: 'evt-1', aggregateType: 'User', aggregateId: 'user-1',
      eventType: 'staff.invited',
      payload: { userId: 'user-1', token: 'sekrit-token' },
    });
    expect(r.email.send).not.toHaveBeenCalled();
    expect(r.prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('deleted aggregate user receives nothing', async () => {
    const r = staffRig({
      user: {
        email: 'host@example.com', firstName: 'Harriet',
        deletedAt: new Date(),
      },
    });
    await r.handler({
      id: 'evt-1', aggregateType: 'User', aggregateId: 'user-1',
      eventType: 'staff.invited',
      payload: {
        userId: 'user-1', email: 'evil@example.com', token: 'sekrit-token',
      },
    });
    expect(r.email.send).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------- gift cards
function giftRefundRig(payment: Rec, cards: Rec[]) {
  const cardUpdates: Rec[] = [];
  const byId = new Map(cards.map((c) => [c.id as string, c]));
  const tx: Rec = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async () => []),
    payment: {
      findUnique: jest.fn(async () => payment),
      update: jest.fn(async () => ({})),
    },
    giftCard: {
      findUnique: jest.fn(async (arg: Rec) =>
        byId.get((arg.where as Rec).id as string) ?? null),
      update: jest.fn(async (arg: Rec) => {
        cardUpdates.push({ id: (arg.where as Rec).id, ...(arg.data as Rec) });
        return {};
      }),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    giftCardTransaction: { create: jest.fn(async () => ({})) },
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (cb: (t: Rec) => Promise<void>) => cb(tx)),
  };
  const purchase = new GiftCardsPurchaseCommands(
    prisma as never, {} as never, {} as never, {} as never, {} as never,
  );
  return { purchase, cardUpdates };
}

describe('round55B gift-card purchase linkage', () => {
  it('refunded: payload payment of another guest cannot claw their cards', async () => {
    const r = giftRefundRig(
      {
        id: 'pay-other', purpose: 'GIFT_CARD_PURCHASE', amountCents: 10000,
        giftCardId: 'card-other',
        providerMeta: { issuedGiftCardIds: ['card-other'] },
        refunds: [{ amountCents: 10000, status: 'SUCCEEDED' }],
      },
      [{
        id: 'card-other', balanceCents: 10000,
        initialAmountCents: 10000, status: 'ACTIVE',
      }],
    );
    await expect(
      r.purchase.handlePurchaseRefunded('pay-other', 'card-real'),
    ).rejects.toThrow(/does not match the event aggregate/);
    expect(r.cardUpdates).toHaveLength(0);
  });

  it('refunded: honest linkage claws only the DB refund delta', async () => {
    const r = giftRefundRig(
      {
        id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', amountCents: 10000,
        giftCardId: 'card-1',
        providerMeta: {
          issuedGiftCardIds: ['card-1'],
          // Poisoned applied total: must not inflate the delta
          // past the $30 actually refunded.
          giftRefundAppliedCents: -7000,
        },
        refunds: [{ amountCents: 3000, status: 'SUCCEEDED' }],
      },
      [{
        id: 'card-1', balanceCents: 10000,
        initialAmountCents: 10000, status: 'ACTIVE',
      }],
    );
    await r.purchase.handlePurchaseRefunded('pay1', 'card-1');
    expect(r.cardUpdates).toHaveLength(1);
    expect(r.cardUpdates[0]).toMatchObject({ balanceCents: 7000 });
  });

  it('paid: payload payment not linked to the aggregate issues nothing', async () => {
    const create = jest.fn(async () => ({}));
    const tx: Rec = {
      $executeRaw: jest.fn(async () => 1),
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'pay-other', purpose: 'GIFT_CARD_PURCHASE', status: 'PAID',
          amountCents: 5000, giftCardId: null,
          providerMeta: {
            amountCents: 5000, quantity: 1, deliveryMethod: 'EMAIL_NOW',
            recipientEmail: 'evil@example.com', senderName: 'Eve',
            buyerEmail: 'evil@example.com',
          },
          refunds: [],
        })),
      },
      giftCard: { create, findMany: jest.fn(async () => []) },
    };
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      $transaction: jest.fn(
        async (cb: (t: Rec) => Promise<unknown>) => cb(tx),
      ),
    };
    const context = {
      getConfig: jest.fn(async () => ({
        amountOptionsCents: [5000], customMinCents: 1000,
        customMaxCents: 100000, neverExpires: true,
      })),
      hmacKey: jest.fn(() => 'test-key'),
    };
    const issue = new GiftCardsIssueCommands(
      prisma as never, { send: jest.fn() } as never,
      { error: jest.fn(), log: jest.fn(), warn: jest.fn() } as never,
      context as never,
    );
    await expect(
      issue.issueFromPaidPayment('pay-other', { aggregateId: 'card-real' }),
    ).rejects.toThrow(/does not match the event aggregate/);
    expect(create).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------- waitlist
describe('round55B waitlist bound-table read-back', () => {
  function waitlistRig(payload: Rec, tables: Rec[]) {
    const byId = new Map(tables.map((t) => [t.id as string, t]));
    const prisma: Rec = {
      outboxEvent: {
        findFirst: jest.fn(async () => ({ payload })),
      },
      restaurantTable: {
        findUnique: jest.fn(async (arg: Rec) =>
          byId.get((arg.where as Rec).id as string) ?? null),
      },
    };
    return {
      context: new WaitlistContext(prisma as never),
      prisma,
    };
  }

  it('phantom payload tableId reads as no binding', async () => {
    const r = waitlistRig(
      { tableId: 'table-phantom', tableLabel: 'VIP 1' },
      [{ id: 'table-1', label: 'T1' }],
    );
    await expect(r.context.boundTable(r.prisma as never, 'w1'))
      .resolves.toBeNull();
  });

  it('label derives from the table row, not the payload', async () => {
    const r = waitlistRig(
      { tableId: 'table-1', tableLabel: 'VIP 1' },
      [{ id: 'table-1', label: 'T1' }],
    );
    await expect(r.context.boundTable(r.prisma as never, 'w1'))
      .resolves.toEqual({ id: 'table-1', label: 'T1' });
  });
});
