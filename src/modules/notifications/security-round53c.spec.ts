/**
 * Round 53C: remaining pure-notification PII creation sites.
 *
 * Creation payloads for event.booking.*, enquiry.*, careers.*,
 * review.recovery_contact, waitlist.*, contact.message.received,
 * newsletter.* and staff.invited no longer snapshot identity
 * (code/email/phone/name/topic/IP/user-agent). They carry ids,
 * numbers, enums and — only where the value is not DB-derivable —
 * a secret link/token:
 *  - newsletter confirmUrl/unsubscribeUrl: HMAC-signed over
 *    email+purpose+expiry with the config secret, minted at
 *    creation; nothing token-shaped is stored on the subscriber
 *    row, and re-minting at drain would move the expiry window.
 *    Residual: the URL in the stored payload (and the rendered
 *    NotificationLog body) embeds base64url(email) until outbox
 *    retention/anonymize scrub removes the row.
 *  - staff invite token: Invitation stores only the token hash;
 *    the payload is the sole plaintext copy until
 *    stripInviteToken runs after delivery/skip (staff spec).
 *
 * The generic handler DB-derives recipient/name/code from the
 * aggregate row (EventBooking/Enquiry/JobApplication/WaitlistEntry/
 * ContactMessage/NewsletterSubscriber already resolved; Review
 * added here with a drain-time consent re-check). An anonymized
 * row therefore sends nothing guest-facing: placeholder phones
 * read as no recipient, placeholder emails are skipped by
 * delivery (isPlaceholderRecipient), waitlist consent reads
 * false, review consent reads false. The contact staff alert is
 * the one internal exception (name renders 'Deleted Customer').
 *
 * Known residual outside this round's edit scope: the corporate
 * gift enquiry in gift-cards still enqueues enquiry.received with
 * {code, email, name}; the handler derivation here already covers
 * its stripped form whenever that site is swept.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { NotificationsOutboxService } from './notifications-outbox.service';
import { isPlaceholderRecipient } from './notifications-delivery.service';
import { DEFAULT_TEMPLATES, renderTemplate } from './notifications.types';

type Rec = Record<string, unknown>;

const SRC = join(__dirname, '..', '..');

/** Source slice from an event literal to the end of its enqueue call. */
function payloadWindow(file: string, eventLiteral: string): string {
  const text = readFileSync(join(SRC, file), 'utf8');
  const start = text.indexOf(eventLiteral);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = text.indexOf('});', start);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
}

const IDENTITY_KEY =
  /\b(email|phone|name|guestName|guestPhone|guestEmail|code|topic|ipAddress|userAgent|firstName|reservationCode|roleTitle|smsConsent)\s*:/;

describe('round53C creation payload identity scans', () => {
  const sites: Array<[string, string]> = [
    ['modules/events/events-booking.service.ts', "'event.booking.waitlisted'"],
    ['modules/events/events-booking.service.ts', "'event.booking.confirmed'"],
    ['modules/events/events-booking.service.ts', "'event.booking.payment_pending'"],
    ['modules/events/events-booking.service.ts', "'event.booking.cancelled'"],
    ['modules/events/events-admin.service.ts', "'event.booking.cancelled'"],
    ['modules/events/events-capacity.service.ts', "'event.booking.promoted'"],
    ['modules/enquiries/enquiries.service.ts', "'enquiry.received'"],
    ['modules/enquiries/enquiries.service.ts', "'enquiry.quoted'"],
    ['modules/careers/careers.service.ts', "'careers.application.received'"],
    ['modules/careers/careers.service.ts', "'careers.application.status_changed'"],
    ['modules/reviews/reviews.service.ts', "'review.recovery_contact'"],
    ['modules/waitlist/waitlist-admin.ts', "'waitlist.notified'"],
    ['modules/waitlist/waitlist-admin.ts', "'waitlist.seated'"],
    ['modules/waitlist/waitlist-admin.ts', "'waitlist.expired'"],
    ['modules/public-content/public-content-inbox.ts', "'contact.message.received'"],
    ['modules/public-content/public-content-inbox.ts', "'newsletter.confirmation_requested'"],
    ['modules/public-content/public-content-inbox.ts', "'newsletter.subscribed'"],
  ];

  it.each(sites)('%s %s carries no identity keys', (file, event) => {
    expect(payloadWindow(file, event)).not.toMatch(IDENTITY_KEY);
  });

  it('newsletter payloads keep only the signed URL beside the id', () => {
    expect(
      payloadWindow(
        'modules/public-content/public-content-inbox.ts',
        "'newsletter.confirmation_requested'",
      ),
    ).toContain('confirmUrl');
    expect(
      payloadWindow(
        'modules/public-content/public-content-inbox.ts',
        "'newsletter.subscribed'",
      ),
    ).toContain('unsubscribeUrl');
  });

  it('staff invite payloads keep the token but no email/firstName', () => {
    const text = readFileSync(
      join(SRC, 'modules/staff/staff-invites.service.ts'), 'utf8',
    );
    const windows = [...text.matchAll(/eventType: STAFF_INVITED_EVENT/g)]
      .map((m) => text.slice(m.index, text.indexOf('});', m.index)));
    expect(windows).toHaveLength(2);
    for (const window of windows) {
      expect(window).toContain('token');
      expect(window).not.toMatch(/\b(email|firstName)\s*:/);
    }
  });
});

// ------------------------------------------------------------ handler rig
function rig(rows: Record<string, Rec | null>) {
  const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
  const log = jest.fn(async (..._args: unknown[]) => undefined);
  const delivery = {
    send,
    log,
    getConfig: jest.fn(async () => ({
      staffEmail: 'staff@example.com',
      quietHours: { startHour: 22, endHour: 8, timezone: 'UTC' },
    })),
  };
  const model = (key: string) => ({
    findUnique: jest.fn(async () => rows[key] ?? null),
  });
  const prisma: Rec = {
    eventBooking: model('eventBooking'),
    enquiry: model('enquiry'),
    jobApplication: model('jobApplication'),
    review: model('review'),
    waitlistEntry: model('waitlistEntry'),
    contactMessage: model('contactMessage'),
    newsletterSubscriber: model('newsletterSubscriber'),
    restaurantProfile: { findFirst: jest.fn(async () => null) },
  };
  const service = new NotificationsOutboxService(
    prisma as never, delivery as never,
    // Round 56B: configured link base; absolute newsletter
    // links render only on this origin.
    () => 'https://example.com',
  );
  const sent = (templateKey: string): Rec => {
    const call = send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.templateKey === templateKey);
    expect(call).toBeDefined();
    return call!;
  };
  const rendered = (templateKey: string): string => {
    const template = DEFAULT_TEMPLATES[templateKey]!;
    const variables = sent(templateKey).variables as Rec;
    return `${renderTemplate(template.subject ?? '', variables)} `
      + renderTemplate(template.body, variables);
  };
  return { service, send, log, sent, rendered };
}

const ANON_EMAIL = 'deleted-x@anonymized.emberandoak.local';

describe('round53C stripped payloads render from DB derivation', () => {
  it('event.booking.*: recipient, name, code derive; numbers stay', async () => {
    const r = rig({
      eventBooking: {
        id: 'b1', code: 'EO-EVT-1000', guestName: 'Ada Lovelace',
        guestEmail: 'ada@example.com', guestPhone: '+15550100',
        userId: null, holdExpiresAt: null, waitlistPosition: 3,
      },
    });
    await r.service.handleOutboxEvent(
      'event.booking.waitlisted', 'EventBooking', 'b1',
      { bookingId: 'b1', eventId: 'e1', waitlistPosition: 3 }, 'evt-1',
    );
    expect(r.sent('event.booking.waitlisted').to).toBe('ada@example.com');
    expect(r.rendered('event.booking.waitlisted'))
      .toContain('Ada Lovelace');
    expect(r.rendered('event.booking.waitlisted')).toContain('EO-EVT-1000');
    expect(r.rendered('event.booking.waitlisted')).toContain('position 3');

    await r.service.handleOutboxEvent(
      'event.booking.payment_pending', 'EventBooking', 'b1',
      {
        bookingId: 'b1', eventId: 'e1',
        holdExpiresAt: '2026-12-20T00:15:00.000Z',
      },
      'evt-2',
    );
    expect(r.rendered('event.booking.payment_pending'))
      .toContain('2026-12-20T00:15:00.000Z');

    await r.service.handleOutboxEvent(
      'event.booking.cancelled', 'EventBooking', 'b1',
      { bookingId: 'b1', eventId: 'e1', eventCancelled: true }, 'evt-3',
    );
    expect(r.rendered('event.booking.cancelled')).toContain('EO-EVT-1000');
  });

  it('enquiry.received/quoted: identity and quote derive', async () => {
    const r = rig({
      enquiry: {
        id: 'q1', code: 'EO-CAT-1000', guestName: 'Ada Lovelace',
        guestEmail: 'ada@example.com', guestPhone: null,
        quoteTotalCents: 50000, depositDueCents: 10000,
      },
    });
    await r.service.handleOutboxEvent(
      'enquiry.received', 'Enquiry', 'q1',
      { enquiryId: 'q1', type: 'CATERING' }, 'evt-1',
    );
    expect(r.sent('enquiry.received').to).toBe('ada@example.com');
    expect(r.rendered('enquiry.received')).toContain('EO-CAT-1000');

    await r.service.handleOutboxEvent(
      'enquiry.quoted', 'Enquiry', 'q1',
      { enquiryId: 'q1', quoteTotalCents: 50000, depositCents: 10000 },
      'evt-2',
    );
    expect(r.rendered('enquiry.quoted')).toContain('500.00');
    expect(r.rendered('enquiry.quoted')).toContain('100.00');
  });

  it('careers.*: roleTitle derives; status snapshot wins over row', async () => {
    const r = rig({
      jobApplication: {
        id: 'a1', code: 'EO-APP-1000', fullName: 'Ada Lovelace',
        email: 'ada@example.com', phone: '+15550100', status: 'HIRED',
        role: { title: 'Host' },
      },
    });
    await r.service.handleOutboxEvent(
      'careers.application.received', 'JobApplication', 'a1',
      { applicationId: 'a1' }, 'evt-1',
    );
    expect(r.sent('careers.application.received').to).toBe('ada@example.com');
    expect(r.rendered('careers.application.received')).toContain('Host');
    expect(r.rendered('careers.application.received')).toContain('EO-APP-1000');

    await r.service.handleOutboxEvent(
      'careers.application.status_changed', 'JobApplication', 'a1',
      { applicationId: 'a1', status: 'INTERVIEW' }, 'evt-2',
    );
    // The mail announces the transition it was enqueued for, even
    // though the row has since moved on to HIRED.
    expect(r.rendered('careers.application.status')).toContain('INTERVIEW');
  });

  it('review.recovery_contact: recipient derives via review user', async () => {
    const r = rig({
      review: {
        guestConsentContact: true, deletedAt: null, userId: 'u1',
        user: {
          email: 'ada@example.com', phone: '+15550100',
          firstName: 'Ada', deletedAt: null,
        },
      },
    });
    await r.service.handleOutboxEvent(
      'review.recovery_contact', 'Review', 'rev1',
      { reviewId: 'rev1' }, 'evt-1',
    );
    expect(r.sent('review.recovery').to).toBe('ada@example.com');
    expect(r.sent('review.recovery').userId).toBe('u1');
    expect(r.rendered('review.recovery')).toContain('Ada');
  });

  it('waitlist.*: phone and consent derive from the entry row', async () => {
    const r = rig({
      waitlistEntry: {
        id: 'w1', guestName: 'Ada Lovelace', guestPhone: '+15550100',
        partySize: 2, smsConsent: true,
      },
    });
    await r.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      {
        waitlistEntryId: 'w1', partySize: 2, holdMinutes: 10,
        holdExpiresAt: '2026-12-20T00:10:00.000Z',
        tableId: 't1', tableLabel: 'T1', areaId: 'ar1',
      },
      'evt-1',
    );
    expect(r.sent('waitlist.ready').to).toBe('+15550100');
    expect(r.sent('waitlist.ready').channel).toBe('SMS');

    await r.service.handleOutboxEvent(
      'waitlist.seated', 'WaitlistEntry', 'w1',
      {
        waitlistEntryId: 'w1', reservationId: 'res1',
        tableId: 't1', tableLabel: 'T1',
      },
      'evt-2',
    );
    expect(r.sent('waitlist.seated').to).toBe('+15550100');

    await r.service.handleOutboxEvent(
      'waitlist.expired', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1' }, 'evt-3',
    );
    expect(r.sent('waitlist.expired').to).toBe('+15550100');
  });

  it('waitlist without consent: derived consent false skips the SMS', async () => {
    const r = rig({
      waitlistEntry: {
        id: 'w1', guestName: 'Ada', guestPhone: '+15550100',
        partySize: 2, smsConsent: false,
      },
    });
    await r.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1', partySize: 2 }, 'evt-1',
    );
    expect(r.send).not.toHaveBeenCalled();
    expect(r.log.mock.calls[0]![1]).toBe('SKIPPED_NO_CONSENT');
  });

  it('contact.message.received: staff alert + ack derive code/topic/name', async () => {
    const r = rig({
      contactMessage: {
        id: 'm1', code: 'EO-MSG-1000', name: 'Ada Lovelace',
        email: 'ada@example.com', phone: null, topic: 'CATERING',
        userId: null,
      },
    });
    await r.service.handleOutboxEvent(
      'contact.message.received', 'ContactMessage', 'm1',
      { contactMessageId: 'm1' }, 'evt-1',
    );
    expect(r.sent('contact.received').to).toBe('staff@example.com');
    expect(r.rendered('contact.received')).toContain('EO-MSG-1000');
    expect(r.rendered('contact.received')).toContain('CATERING');
    expect(r.rendered('contact.received')).toContain('Ada Lovelace');
    expect(r.sent('contact.acknowledged').to).toBe('ada@example.com');
    expect(r.rendered('contact.acknowledged')).toContain('EO-MSG-1000');
  });

  it('newsletter.*: email/name derive; signed URL rides in payload', async () => {
    const r = rig({
      newsletterSubscriber: {
        id: 's1', email: 'ada@example.com', name: 'Ada',
      },
    });
    await r.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        confirmUrl: 'https://example.com/newsletter/confirm?token=abc',
      },
      'evt-1',
    );
    expect(r.sent('newsletter.confirm').to).toBe('ada@example.com');
    expect(r.rendered('newsletter.confirm')).toContain('Ada');
    expect(r.rendered('newsletter.confirm')).toContain('token=abc');

    await r.service.handleOutboxEvent(
      'newsletter.subscribed', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        unsubscribeUrl: 'https://example.com/newsletter/unsubscribe?token=def',
      },
      'evt-2',
    );
    expect(r.sent('newsletter.welcome').to).toBe('ada@example.com');
    expect(r.rendered('newsletter.welcome')).toContain('token=def');
  });
});

describe('round53C anonymized rows send nothing guest-facing', () => {
  it('waitlist: placeholder phone + consent false logs SKIPPED', async () => {
    const r = rig({
      waitlistEntry: {
        id: 'w1', guestName: 'Deleted Customer', guestPhone: '0000000',
        partySize: 2, smsConsent: false,
      },
    });
    await r.service.handleOutboxEvent(
      'waitlist.notified', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1', partySize: 2 }, 'evt-1',
    );
    expect(r.send).not.toHaveBeenCalled();
    expect(r.log.mock.calls[0]![1]).toBe('SKIPPED_NO_CONSENT');
  });

  it('waitlist legacy consent snapshot still cannot text placeholder', async () => {
    const r = rig({
      waitlistEntry: {
        id: 'w1', guestName: 'Deleted Customer', guestPhone: '0000000',
        partySize: 2, smsConsent: false,
      },
    });
    await r.service.handleOutboxEvent(
      'waitlist.expired', 'WaitlistEntry', 'w1',
      { waitlistEntryId: 'w1', smsConsent: true }, 'evt-1',
    );
    expect(r.send).not.toHaveBeenCalled();
    expect(r.log).toHaveBeenCalledTimes(1);
  });

  it('review: consent cleared by anonymize resolves to no recipient', async () => {
    const r = rig({
      review: {
        guestConsentContact: false, deletedAt: null, userId: 'u1',
        user: {
          email: ANON_EMAIL, phone: null,
          firstName: 'Deleted', deletedAt: new Date(),
        },
      },
    });
    await r.service.handleOutboxEvent(
      'review.recovery_contact', 'Review', 'rev1',
      { reviewId: 'rev1' }, 'evt-1',
    );
    expect(r.send).not.toHaveBeenCalled();
    expect(r.log.mock.calls[0]![1]).toBe('FAILED');
  });

  it.each([
    ['event.booking.confirmed', 'EventBooking', 'b1',
      { bookingId: 'b1', eventId: 'e1' }, 'eventBooking',
      {
        id: 'b1', code: 'EO-EVT-1000', guestName: 'Deleted Customer',
        guestEmail: ANON_EMAIL, guestPhone: '0000000', userId: null,
        holdExpiresAt: null, waitlistPosition: null,
      }],
    ['enquiry.received', 'Enquiry', 'q1',
      { enquiryId: 'q1', type: 'CATERING' }, 'enquiry',
      {
        id: 'q1', code: 'EO-CAT-1000', guestName: 'Deleted Customer',
        guestEmail: ANON_EMAIL, guestPhone: null,
        quoteTotalCents: null, depositDueCents: null,
      }],
    ['careers.application.received', 'JobApplication', 'a1',
      { applicationId: 'a1' }, 'jobApplication',
      {
        id: 'a1', code: 'EO-APP-1000', fullName: 'Deleted Applicant',
        email: ANON_EMAIL, phone: '0000000', status: 'REJECTED',
        role: null,
      }],
    ['newsletter.subscribed', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1',
        unsubscribeUrl: 'https://example.com/newsletter/unsubscribe?token=def',
      }, 'newsletterSubscriber',
      { id: 's1', email: ANON_EMAIL, name: null }],
  ] as const)(
    '%s: placeholder email is delivery-skipped, never mailed',
    async (eventType, aggregateType, aggregateId, payload, model, row) => {
      const r = rig({ [model]: row as Rec });
      await r.service.handleOutboxEvent(
        eventType, aggregateType, aggregateId, payload, 'evt-1',
      );
      // Handler hands delivery the placeholder; delivery's
      // isPlaceholderRecipient guard logs SKIPPED_NO_CONSENT
      // instead of attempting SMTP (round 19B).
      expect(r.send).toHaveBeenCalledTimes(1);
      const to = (r.send.mock.calls[0]![0] as Rec).to as string;
      expect(to).toBe(ANON_EMAIL);
      expect(isPlaceholderRecipient(to)).toBe(true);
    },
  );

  it('contact: staff alert still fires, guest ack is placeholder', async () => {
    const r = rig({
      contactMessage: {
        id: 'm1', code: 'EO-MSG-1000', name: 'Deleted Customer',
        email: ANON_EMAIL, phone: null, topic: 'OTHER', userId: null,
      },
    });
    await r.service.handleOutboxEvent(
      'contact.message.received', 'ContactMessage', 'm1',
      { contactMessageId: 'm1' }, 'evt-1',
    );
    expect(r.sent('contact.received').to).toBe('staff@example.com');
    expect(r.rendered('contact.received')).toContain('Deleted Customer');
    expect(isPlaceholderRecipient(
      r.sent('contact.acknowledged').to as string,
    )).toBe(true);
  });

  it('missing aggregate row logs FAILED instead of sending', async () => {
    const r = rig({ eventBooking: null });
    await r.service.handleOutboxEvent(
      'event.booking.confirmed', 'EventBooking', 'gone',
      { bookingId: 'gone', eventId: 'e1' }, 'evt-1',
    );
    expect(r.send).not.toHaveBeenCalled();
    expect(r.log.mock.calls[0]![1]).toBe('FAILED');
  });
});

describe('round53C legacy payload compatibility (55B aggregate wins)', () => {
  // Round 55B supersedes the payload-wins pins below: legacy
  // in-flight payloads still send, but recipient/name/code derive
  // from the aggregate row — payload identity is ignored, and a
  // missing aggregate row sends nothing guest-facing.
  it('legacy identity payload sends to the aggregate row, not the payload', async () => {
    const r = rig({
      eventBooking: {
        id: 'b1', code: 'EO-EVT-9999', guestName: 'Row Name',
        guestEmail: 'row@example.com', guestPhone: '+15550999',
        userId: null, holdExpiresAt: null, waitlistPosition: null,
      },
    });
    await r.service.handleOutboxEvent(
      'event.booking.confirmed', 'EventBooking', 'b1',
      {
        bookingId: 'b1', code: 'EO-EVT-1000', eventId: 'e1',
        email: 'ada@example.com', phone: '+15550100', name: 'Ada Lovelace',
      },
      'evt-1',
    );
    expect(r.sent('event.booking.confirmed').to).toBe('row@example.com');
    expect(r.rendered('event.booking.confirmed')).toContain('Row Name');
    expect(r.rendered('event.booking.confirmed')).toContain('EO-EVT-9999');
  });

  it('legacy contact payload, missing row: staff alert only, no ack', async () => {
    const r = rig({ contactMessage: null });
    await r.service.handleOutboxEvent(
      'contact.message.received', 'ContactMessage', 'm1',
      {
        contactMessageId: 'm1', code: 'EO-MSG-1000', topic: 'OTHER',
        guestEmail: 'ada@example.com', name: 'Ada Lovelace',
        ipAddress: '203.0.113.7',
      },
      'evt-1',
    );
    expect(r.sent('contact.received').to).toBe('staff@example.com');
    expect(r.send.mock.calls.map((c) => (c[0] as Rec).templateKey))
      .not.toContain('contact.acknowledged');
    expect(r.rendered('contact.received')).not.toContain('Ada Lovelace');
  });

  it('legacy newsletter payload, missing row: signed link never mailed', async () => {
    const r = rig({ newsletterSubscriber: null });
    await r.service.handleOutboxEvent(
      'newsletter.confirmation_requested', 'NewsletterSubscriber', 's1',
      {
        subscriberId: 's1', email: 'ada@example.com', name: 'Ada',
        confirmUrl: 'https://example.com/newsletter/confirm?token=abc',
        ipAddress: '203.0.113.7', userAgent: 'test-agent',
      },
      'evt-1',
    );
    expect(r.send).not.toHaveBeenCalled();
    expect(r.log.mock.calls[0]![1]).toBe('FAILED');
  });

  it('legacy review payload identity ignored for the review user row', async () => {
    const r = rig({
      review: {
        guestConsentContact: true, deletedAt: null, userId: 'u1',
        user: {
          email: 'row@example.com', phone: '+15550999',
          firstName: 'Row', deletedAt: null,
        },
      },
    });
    await r.service.handleOutboxEvent(
      'review.recovery_contact', 'Review', 'rev1',
      {
        reviewId: 'rev1', email: 'ada@example.com',
        phone: '+15550100', name: 'Ada',
      },
      'evt-1',
    );
    expect(r.sent('review.recovery').to).toBe('row@example.com');
    expect(r.rendered('review.recovery')).toContain('Row');
  });
});
