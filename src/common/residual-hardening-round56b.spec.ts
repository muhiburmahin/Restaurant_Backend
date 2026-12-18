/**
 * Round 56B: residual hardening named in rounds 54B/55B.
 *
 * 1. Newsletter signed-link host: path shape + aggregate
 *    recipient were already pinned (55B); a same-path
 *    foreign-host URL still rendered. The drain now validates
 *    origin + base path against the configured PUBLIC_WEB_URL /
 *    APP_URL base creation mints from (relative-only when no
 *    base is configured, matching what creation writes then).
 * 2. Display-only payload snapshots: party size, deposit
 *    required, reservation schedule and payment refund/
 *    duplicate amount now derive from DB rows; careers
 *    transition status and cleared event hold/waitlist values
 *    stay payload snapshots (genuinely event-time), enum/shape
 *    guarded, with the row winning while it carries the value.
 * 3. Staff invite clock: creation stamp, validate and accept
 *    CAS judge expiry on DB now(), the domain the delivery
 *    handler (54B) and expiry job already used.
 */
import { NotificationsOutboxService } from '../modules/notifications/notifications-outbox.service';
import { StaffService } from '../modules/staff/staff.service';

type Rec = Record<string, unknown>;

// ------------------------------------------------------- notifications
function rig(
  rows: Record<string, unknown>,
  base = 'https://example.com',
) {
  const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
  const log = jest.fn(async (..._args: unknown[]) => undefined);
  const delivery = {
    send,
    log,
    getConfig: jest.fn(async () => ({ staffEmail: 'staff@example.com' })),
  };
  const model = (key: string) => ({
    findUnique: jest.fn(async (args: Rec) => {
      const byId = rows[`${key}ById`] as Record<string, Rec> | undefined;
      if (byId) return byId[(args.where as Rec).id as string] ?? null;
      return (rows[key] as Rec | undefined) ?? null;
    }),
  });
  const prisma: Rec = {
    reservation: model('reservation'),
    order: model('order'),
    enquiry: model('enquiry'),
    eventBooking: model('eventBooking'),
    jobApplication: model('jobApplication'),
    waitlistEntry: model('waitlistEntry'),
    newsletterSubscriber: model('newsletterSubscriber'),
    payment: model('payment'),
    refund: {
      findMany: jest.fn(async () => (rows.refunds as Rec[] | undefined) ?? []),
    },
    restaurantProfile: { findFirst: jest.fn(async () => null) },
    notificationLog: { findFirst: jest.fn(async () => null) },
  };
  const service = new NotificationsOutboxService(
    prisma as never, delivery as never, () => base,
  );
  const sent = (templateKey: string): Rec => {
    const call = send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.templateKey === templateKey);
    expect(call).toBeDefined();
    return call!;
  };
  return { service, send, log, sent };
}

const subscriber = {
  newsletterSubscriber: { id: 's1', email: 'ada@example.com', name: 'Ada' },
};

describe('round56B newsletter signed-link host', () => {
  it('same-path foreign host is stripped, never mailed', async () => {
    const r = rig(subscriber);
    await r.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        confirmUrl: 'https://evil.example/newsletter/confirm?token=abc.def',
      },
      'evt-1',
    );
    const mail = r.sent('newsletter.confirm');
    expect(mail.to).toBe('ada@example.com');
    expect((mail.variables as Rec).confirmUrl).toBeUndefined();
  });

  it('correct configured host renders (confirm + unsubscribe)', async () => {
    const r = rig(subscriber);
    await r.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        confirmUrl: 'https://example.com/newsletter/confirm?token=abc.def',
      },
      'evt-1',
    );
    expect((r.sent('newsletter.confirm').variables as Rec).confirmUrl)
      .toBe('https://example.com/newsletter/confirm?token=abc.def');
    await r.service.handleOutboxEvent(
      'newsletter.subscribed', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        unsubscribeUrl:
          'https://example.com/newsletter/unsubscribe?token=abc.def',
      },
      'evt-2',
    );
    expect((r.sent('newsletter.welcome').variables as Rec).unsubscribeUrl)
      .toBe('https://example.com/newsletter/unsubscribe?token=abc.def');
  });

  it('malformed / decorated / wrong-purpose links are stripped', async () => {
    const bad = [
      'not a url',
      'https://example.com/newsletter/confirm',
      'https://example.com/newsletter/confirm?token=',
      'https://example.com/newsletter/confirm?token=abc&next=https://evil.example',
      'https://user:pass@example.com/newsletter/confirm?token=abc',
      'https://example.com/newsletter/confirm?token=abc#frag',
      'https://example.com/newsletter/unsubscribe?token=abc',
      'https://example.com.evil.example/newsletter/confirm?token=abc',
      'http://example.com/newsletter/confirm?token=abc',
      '/newsletter/confirm?token=abc',
    ];
    for (const confirmUrl of bad) {
      const r = rig(subscriber);
      await r.service.handleOutboxEvent(
        'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
        { subscriberId: 's1', confirmUrl },
        'evt-1',
      );
      expect((r.sent('newsletter.confirm').variables as Rec).confirmUrl)
        .toBeUndefined();
    }
  });

  it('no configured base: relative minted shape renders, absolute stripped', async () => {
    const rel = rig(subscriber, '');
    await rel.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      { subscriberId: 's1', confirmUrl: '/newsletter/confirm?token=abc.def' },
      'evt-1',
    );
    expect((rel.sent('newsletter.confirm').variables as Rec).confirmUrl)
      .toBe('/newsletter/confirm?token=abc.def');

    const abs = rig(subscriber, '');
    await abs.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        confirmUrl: 'https://example.com/newsletter/confirm?token=abc.def',
      },
      'evt-1',
    );
    expect((abs.sent('newsletter.confirm').variables as Rec).confirmUrl)
      .toBeUndefined();
  });

  it('base path prefix is honoured', async () => {
    const r = rig(subscriber, 'https://example.com/app/');
    await r.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        confirmUrl: 'https://example.com/app/newsletter/confirm?token=abc',
      },
      'evt-1',
    );
    expect((r.sent('newsletter.confirm').variables as Rec).confirmUrl)
      .toBe('https://example.com/app/newsletter/confirm?token=abc');
  });
});

describe('round56B snapshot derivation', () => {
  const payment = {
    id: 'pay1', amountCents: 4200,
    order: {
      guestName: 'Ada', guestEmail: 'ada@example.com',
      guestPhone: null, code: 'EO-ORD-1000', userId: null,
    },
    reservation: null, eventBooking: null, enquiry: null, giftCard: null,
  };

  it('payment.refunded: bound refund rows sum, payload delta ignored', async () => {
    const r = rig({
      payment,
      refunds: [
        { id: 'ref-1', amountCents: 1000 },
        { id: 'ref-2', amountCents: 500 },
        { id: 'ref-3', amountCents: 2700 },
      ],
    });
    await r.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      {
        paymentId: 'pay1', amountCents: 999999,
        refundIds: ['ref-1', 'ref-2'],
      },
      'evt-1',
    );
    expect(r.sent('payment.refunded').variables)
      .toMatchObject({ amount: '$15.00' });
  });

  it('payment.refunded: unbound refund id falls back to ledger total', async () => {
    const r = rig({
      payment,
      refunds: [{ id: 'ref-1', amountCents: 1000 }],
    });
    await r.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      { paymentId: 'pay1', amountCents: 999999, refundId: 'ref-other' },
      'evt-1',
    );
    expect(r.sent('payment.refunded').variables)
      .toMatchObject({ amount: '$10.00' });
  });

  it('payment.refunded: legacy delta capped at succeeded total', async () => {
    const r = rig({
      payment,
      refunds: [{ id: 'ref-1', amountCents: 1000 }],
    });
    await r.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      { paymentId: 'pay1', amountCents: 999999 },
      'evt-1',
    );
    expect(r.sent('payment.refunded').variables)
      .toMatchObject({ amount: '$10.00' });
  });

  it('duplicate_paid: amount derives from the bound payment row', async () => {
    const r = rig({
      order: {
        id: 'o1', code: 'EO-ORD-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null, userId: null,
        totalCents: 4200, status: 'PAID', cancelReason: null,
        pickupCode: null,
      },
      paymentById: {
        'pay-dup': { amountCents: 4200, orderId: 'o1', reservationId: null },
        'pay-other': { amountCents: 9999, orderId: 'o-other', reservationId: null },
      },
    });
    await r.service.handleOutboxEvent(
      'payment.duplicate_paid', 'Order', 'o1',
      { orderId: 'o1', paymentId: 'pay-dup', amountCents: 999999 },
      'evt-1',
    );
    expect(r.sent('payment.duplicate').variables)
      .toMatchObject({ amount: '$42.00' });

    const unbound = rig({
      order: {
        id: 'o1', code: 'EO-ORD-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null, userId: null,
        totalCents: 4200, status: 'PAID', cancelReason: null,
        pickupCode: null,
      },
      paymentById: {
        'pay-other': { amountCents: 9999, orderId: 'o-other', reservationId: null },
      },
    });
    await unbound.service.handleOutboxEvent(
      'payment.duplicate_paid', 'Order', 'o1',
      { orderId: 'o1', paymentId: 'pay-other', amountCents: 999999 },
      'evt-2',
    );
    expect(
      (unbound.sent('payment.duplicate').variables as Rec).amount,
    ).toBeUndefined();
  });

  it('waitlist guests derive from the entry row', async () => {
    const r = rig({
      waitlistEntry: {
        id: 'w1', guestName: 'Ada', guestPhone: '+15550100',
        partySize: 2, smsConsent: true,
      },
    });
    await r.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1', partySize: 99, guests: 99 },
      'evt-1',
    );
    expect(r.sent('waitlist.ready').variables)
      .toMatchObject({ guests: 2, partySize: 2 });
  });

  it('event hold/waitlist: row wins while present, snapshot fallback once cleared', async () => {
    const live = rig({
      eventBooking: {
        id: 'b1', code: 'EO-EVT-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null, userId: null,
        holdExpiresAt: new Date('2026-12-20T20:00:00.000Z'),
        waitlistPosition: 3,
      },
    });
    await live.service.handleOutboxEvent(
      'event.booking.waitlisted', 'EventBooking', 'b1',
      { bookingId: 'b1', waitlistPosition: 1 },
      'evt-1',
    );
    expect(live.sent('event.booking.waitlisted').variables)
      .toMatchObject({ waitlistPosition: 3 });
    await live.service.handleOutboxEvent(
      'event.booking.promoted', 'EventBooking', 'b1',
      { bookingId: 'b1', holdExpiresAt: '2030-01-01T00:00:00.000Z' },
      'evt-2',
    );
    expect(live.sent('event.booking.promoted').variables)
      .toMatchObject({ holdExpiresAt: '2026-12-20T20:00:00.000Z' });

    const cleared = rig({
      eventBooking: {
        id: 'b1', code: 'EO-EVT-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null, userId: null,
        holdExpiresAt: null, waitlistPosition: null,
      },
    });
    await cleared.service.handleOutboxEvent(
      'event.booking.promoted', 'EventBooking', 'b1',
      { bookingId: 'b1', holdExpiresAt: '2026-12-20T20:00:00.000Z' },
      'evt-3',
    );
    expect(cleared.sent('event.booking.promoted').variables)
      .toMatchObject({ holdExpiresAt: '2026-12-20T20:00:00.000Z' });
  });

  it('careers status snapshot kept (event-time transition)', async () => {
    const r = rig({
      jobApplication: {
        id: 'a1', code: 'EO-APP-1000', fullName: 'Ada',
        email: 'ada@example.com', phone: null, status: 'HIRED',
        role: { title: 'Host' },
      },
    });
    await r.service.handleOutboxEvent(
      'careers.application.status_changed', 'JobApplication', 'a1',
      { applicationId: 'a1', status: 'INTERVIEW' },
      'evt-1',
    );
    expect(r.sent('careers.application.status').variables)
      .toMatchObject({ status: 'INTERVIEW' });
  });
});

// ------------------------------------------------------------ staff clock
function staffRig(dbNow: Date, invitation: Rec | null) {
  const staffRow: Rec = {
    id: 'staff-1', email: 'host@example.com', phone: null,
    firstName: 'Harriet', lastName: 'H', role: 'HOST',
    status: 'INVITED', emailVerifiedAt: null, lastLoginAt: null,
    createdAt: new Date(), updatedAt: new Date(), staffProfile: null,
    userRoles: [{ role: { name: 'HOST' } }],
    deletedAt: null, suspendedAt: null,
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (cb: (tx: Rec) => unknown) => cb(prisma)),
    $queryRaw: jest.fn(async () => [{ dbNow }]),
    $executeRaw: jest.fn(async () => 1),
    user: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => staffRow),
      create: jest.fn(async () => ({ id: 'staff-1' })),
      update: jest.fn(async () => staffRow),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    userRole: {
      createMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
    role: {
      upsert: jest.fn(async () => ({
        id: 'role-1', _count: { rolePermissions: 5 },
      })),
    },
    permission: { upsert: jest.fn(async () => ({ id: 'perm-1' })) },
    rolePermission: { upsert: jest.fn(async () => ({})) },
    staffProfile: {
      findUnique: jest.fn(async () => null),
      upsert: jest.fn(async () => ({})),
    },
    location: { findFirst: jest.fn(async () => ({ id: 'loc-1' })) },
    invitation: {
      create: jest.fn(async () => ({ id: 'inv-1' })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findFirst: jest.fn(async () => null),
      findUnique: jest.fn(async () => invitation),
    },
    authSession: { updateMany: jest.fn(async () => ({ count: 0 })) },
    refreshToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
    passwordResetToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
    emailVerificationToken: {
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    auditLog: { create: jest.fn(async () => ({})) },
  };
  const outbox = {
    registerHandler: jest.fn(),
    enqueue: jest.fn(async (..._args: unknown[]) => undefined),
  };
  const service = new StaffService(
    prisma as never,
    { send: jest.fn(async () => ({})) } as never,
    { get: jest.fn(() => 'https://example.com') } as never,
    outbox as never,
  );
  return { service, prisma, outbox };
}

const owner = {
  id: 'owner-1', email: 'o@example.com', firstName: 'O', lastName: 'O',
  role: 'OWNER', roles: ['OWNER'], permissions: [], status: 'ACTIVE',
} as never;

describe('round56B staff invite DB clock', () => {
  it('creation stamps expiresAt from DB now + 72h, not instance clock', async () => {
    const dbNow = new Date(Date.now() + 24 * 3_600_000); // DB a day ahead
    const r = staffRig(dbNow, null);
    const result = await r.service.invite(owner, {
      email: 'host@example.com', firstName: 'Harriet', roles: ['HOST'],
    });
    const expected = new Date(dbNow.getTime() + 72 * 3_600_000);
    expect(result.inviteExpiresAt).toEqual(expected);
    const create = (r.prisma.invitation as Rec).create as jest.Mock;
    expect((create.mock.calls[0]![0] as Rec).data)
      .toMatchObject({ expiresAt: expected });
  });

  it('validate: DB-expired invite rejected even if instance clock is behind', async () => {
    const dbNow = new Date(Date.now() + 3_600_000);
    const r = staffRig(dbNow, {
      id: 'inv-1', email: 'host@example.com', status: 'PENDING',
      // Live on the instance clock, dead on the DB clock.
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(r.service.validateInvite('a'.repeat(20)))
      .rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
  });

  it('validate + accept: DB-live invite accepted even if instance clock is ahead', async () => {
    const dbNow = new Date(Date.now() - 3_600_000);
    const r = staffRig(dbNow, {
      id: 'inv-1', email: 'host@example.com', status: 'PENDING',
      // Dead on the instance clock, live on the DB clock.
      expiresAt: new Date(Date.now() - 60_000),
    });
    const validated = await r.service.validateInvite('a'.repeat(20));
    expect(validated.email).toBe('host@example.com');
    const result = await r.service.acceptInvite({
      token: 'a'.repeat(20),
      password: 'correct-horse-battery-staple',
    } as never);
    expect(result.email).toBe('host@example.com');
    const updateMany = (r.prisma.invitation as Rec).updateMany as jest.Mock;
    const cas = updateMany.mock.calls
      .map((c) => c[0] as Rec)
      .find((a) => (a.data as Rec).status === 'ACCEPTED')!;
    expect((cas.where as Rec).expiresAt).toEqual({ gt: dbNow });
  });
});
