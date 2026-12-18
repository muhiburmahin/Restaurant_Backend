import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { JobsService } from '../../common/jobs/jobs.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import {
  NotificationsDeliveryService,
  isMarketingLog,
  retryMarker,
} from '../notifications/notifications-delivery.service';
import { NotificationsService } from '../notifications/notifications.facade';
import {
  DEFAULT_TEMPLATES,
  EVENT_NOTIFICATIONS,
  MARKETING_TEMPLATE_KEYS,
  OUTBOX_EVENT_ACKS,
  URGENT_TEMPLATE_KEYS,
  isQuietHour,
  renderTemplate,
} from '../notifications/notifications.types';
import { OrdersService } from '../orders/orders.service';
import { PaymentsRefunds } from '../payments/payments-refunds';
import { PaymentsContext } from '../payments/payments-shared';
import { ReservationsService } from '../reservations/reservations.service';
import { StaffService } from '../staff/staff.service';

/**
 * Round-16 notification templates completeness.
 *
 * Defects found & fixed:
 *  D1 reservation.hold_created (every deposit booking) was emitted
 *     with no handler/template and dead-lettered after 5 retries —
 *     round 15's scan only matched `eventType: 'literal'`, missing
 *     ternary/positional/constant event types. Now mapped to
 *     booking.hold_created, and every emitted event type must be in
 *     EVENT_NOTIFICATIONS or the explicit OUTBOX_EVENT_ACKS registry.
 *  D2 Gift-card refunds emailed the buyer twice (both
 *     gift-card.purchase.refunded and payment.refunded were
 *     notification-mapped), while provider-synced refunds/
 *     chargebacks for every other purpose emailed nobody.
 *     payment.refunded is now the single guest refund email, emitted
 *     by both refund paths; the gift event is an explicit ack.
 *  D3 payment.refunded for a reservation deposit resolved no
 *     recipient (Payment aggregate resolution omitted reservation).
 *  D4 Waitlist seated/expired SMS ignored smsConsent (only
 *     waitlist.notified carried it); seated also never fired for
 *     entries without a locationId.
 *  D5 Urgency was not persisted on NotificationLog, so a transiently
 *     failed urgent SMS (table-ready/order-ready) was held by quiet
 *     hours on flush; a transiently failed marketing send lost its
 *     marketing flag, so flush rechecked consent as transactional.
 *  D6 Malformed/partial notifications.config quietHours reached
 *     isQuietHour verbatim (bad timezone threw into every SMS send).
 *  D7 Staff contact alerts / admin test-sends went through guest
 *     consent + quiet hours, so a staff member who opted out as a
 *     customer silently missed the staff inbox alert.
 *  D8 A waitlisted event booking got no email until promotion.
 *  D9 Dual-channel templates name the restaurant only in the email
 *     subject, so their SMS arrived with no sender identity.
 */

type Rec = Record<string, unknown>;
const stub = {} as never;
const configStub = {
  get: jest.fn((key: string) => (key === 'JOBS_INTERVAL_SECONDS' ? 60 : true)),
} as never;

const SRC_ROOT = join(__dirname, '..', '..');

function productionSources(): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts')) {
        out.push({ path: full, text: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(SRC_ROOT);
  return out;
}

/**
 * Every outbox event type production code can emit, including the
 * shapes round 15 missed: ternary eventType expressions, the
 * positional enqueueOutbox(tx, aggregate, id, 'type') helper, and
 * *_EVENT constants passed by name.
 */
function emittedEventTypes(): Set<string> {
  const emitted = new Set<string>();
  const constants = new Map<string, string>();
  for (const { text } of productionSources()) {
    for (const m of text.matchAll(/export const (\w+_EVENT) = '([a-z][a-z0-9_.-]*)'/g)) {
      constants.set(m[1]!, m[2]!);
      emitted.add(m[2]!);
    }
  }
  for (const { text } of productionSources()) {
    // Positional helper: enqueueOutbox(tx, 'Aggregate', id, 'type', {...})
    for (const m of text.matchAll(
      /enqueueOutbox\(\s*tx,\s*'[^']+',\s*[^,]+,\s*'([a-z][a-z0-9_.-]*)'/g,
    )) {
      emitted.add(m[1]!);
    }
    // eventType: <literal | ternary | constant>, payload: {...}
    for (const m of text.matchAll(/eventType:([\s\S]{0,400}?)(?=,\s*\n\s*payload:)/g)) {
      const expr = m[1]!;
      if (expr.length > 400 || expr.includes('where') || expr.includes('{ in:')) {
        continue;
      }
      for (const s of expr.matchAll(/'([a-z][a-z0-9_.-]*)'/g)) {
        emitted.add(s[1]!);
      }
      for (const c of expr.matchAll(/\b([A-Z][A-Z0-9_]*_EVENT)\b/g)) {
        const value = constants.get(c[1]!);
        if (value) emitted.add(value);
      }
    }
  }
  return emitted;
}

// ------------------------------------------------------------ completeness
describe('round16 outbox event completeness (D1)', () => {
  it('every emitted event type has a template mapping or an explicit ack', () => {
    const emitted = emittedEventTypes();
    // Sanity: the scan really sees the ternary/positional/constant
    // shapes (round 15 saw only direct literals).
    for (const expected of [
      'reservation.hold_created', // ternary
      'reservation.no_show', // nested ternary
      'event.booking.promoted', // ternary in direct create
      'enquiry.received', // positional enqueueOutbox
      'event.booking.waitlisted', // positional, round 16
      'reservation.deposit_refund_requested', // *_EVENT constant
      'order.refund_requested', // *_EVENT constant (round 45B)
      'staff.invited', // *_EVENT constant
    ]) {
      expect(emitted.has(expected)).toBe(true);
    }
    expect(emitted.size).toBeGreaterThanOrEqual(40);

    const unclassified = [...emitted]
      .filter((e) => !(e in EVENT_NOTIFICATIONS) && !(e in OUTBOX_EVENT_ACKS))
      .sort();
    expect(unclassified).toEqual([]);

    // Acks are explicit and never double as notification mappings
    // (that overlap is what double-emailed gift-card refunds, D2).
    for (const [eventType, reason] of Object.entries(OUTBOX_EVENT_ACKS)) {
      expect(reason.length).toBeGreaterThan(20);
      expect(EVENT_NOTIFICATIONS[eventType]).toBeUndefined();
    }
    expect(EVENT_NOTIFICATIONS['gift-card.purchase.refunded']).toBeUndefined();
    expect(OUTBOX_EVENT_ACKS['gift-card.purchase.refunded']).toBeDefined();
  });

  it('every emitted/mapped/acked event type has a registered handler', () => {
    const outbox = new OutboxService(stub);
    const jobs = new JobsService(configStub, stub, stub);
    const services = [
      new GiftCardsService(stub, configStub, stub, stub, outbox, jobs),
      new LoyaltyService(stub, jobs, outbox),
      new NotificationsService(stub, stub, stub, outbox, jobs),
      // Round 45B: orders owns the order.refund_requested handler.
      new OrdersService(stub, stub, configStub, outbox, jobs),
      new ReservationsService(stub, stub, outbox, jobs),
      new StaffService(stub, stub, configStub, outbox),
    ];
    for (const s of services) s.onModuleInit();
    const handled = new Set(outbox.registeredEventTypes());
    const required = new Set([
      ...emittedEventTypes(),
      ...Object.keys(EVENT_NOTIFICATIONS),
      ...Object.keys(OUTBOX_EVENT_ACKS),
    ]);
    expect([...required].filter((e) => !handled.has(e)).sort()).toEqual([]);
  });

  it('every mapping resolves to a built-in template on valid channels', () => {
    for (const [eventType, mapping] of Object.entries(EVENT_NOTIFICATIONS)) {
      expect(DEFAULT_TEMPLATES[mapping.templateKey]).toBeDefined();
      expect(mapping.channels.length).toBeGreaterThan(0);
      for (const channel of mapping.channels) {
        expect(['EMAIL', 'SMS']).toContain(channel);
      }
      if (mapping.channels.includes('EMAIL')) {
        // An email with no subject falls back to the restaurant
        // name; every mapped email template must carry its own.
        expect(DEFAULT_TEMPLATES[mapping.templateKey]?.subject).toBeTruthy();
      }
      if (mapping.marketing) {
        expect(MARKETING_TEMPLATE_KEYS.has(mapping.templateKey)).toBe(true);
      }
      void eventType;
    }
    expect([...URGENT_TEMPLATE_KEYS].sort()).toEqual(['order.ready', 'waitlist.ready']);
  });

  it('every directly-sent templateKey exists in the built-in defaults', () => {
    const direct = new Set<string>();
    for (const { text } of productionSources()) {
      for (const m of text.matchAll(/templateKey: '([a-z][a-z0-9_.-]*)'/g)) {
        direct.add(m[1]!);
      }
    }
    expect(direct.size).toBeGreaterThan(3);
    for (const key of direct) {
      expect(DEFAULT_TEMPLATES[key]).toBeDefined();
    }
  });

  it('seeded DB templates render with the same variables as defaults', () => {
    const seed = readFileSync(join(SRC_ROOT, '..', 'prisma', 'seed.ts'), 'utf8');
    const seeded = [
      ...seed.matchAll(
        /\{ key: '([a-z][a-z0-9_.-]*)', channel: '(EMAIL|SMS)' as const, subject: (?:'([^']*)'|null), body: '([^']*)' \}/g,
      ),
    ];
    expect(seeded.length).toBeGreaterThan(10);
    for (const [, key, channel, subject, body] of seeded) {
      const fallback = DEFAULT_TEMPLATES[key!];
      expect(fallback).toBeDefined();
      // A seeded override must not invent placeholders the payload
      // never supplies (they would render blank for every guest).
      const fallbackVars = new Set(
        `${fallback?.subject ?? ''} ${fallback?.body ?? ''}`.match(/\{(\w+)\}/g) ?? [],
      );
      for (const v of `${subject ?? ''} ${body}`.match(/\{(\w+)\}/g) ?? []) {
        expect(fallbackVars.has(v)).toBe(true);
      }
      if (channel === 'EMAIL') expect(subject).toBeTruthy();
    }
    // Round-16 templates are seeded for the admin template list too.
    const seededKeys = seeded.map((m) => m[1]);
    expect(seededKeys).toContain('booking.hold_created');
    expect(seededKeys).toContain('event.booking.waitlisted');
  });
});

// ------------------------------------------------------- rendering snapshot
describe('round16 email/SMS rendering snapshots', () => {
  const FIXTURE: Record<string, unknown> = {
    name: 'Ada',
    guests: 2,
    date: '2026-12-20',
    time: '19:00',
    code: 'EO-RES-1001',
    total: '$42.00',
    quoteTotal: '$500.00',
    deposit: '$25.00',
    amount: '$25.00',
    roleTitle: 'Host',
    status: 'INTERVIEW',
    holdExpiresAt: '2026-12-20T00:15:00.000Z',
    waitlistPosition: 3,
    topic: 'CATERING',
    confirmUrl: 'https://example.com/newsletter/confirm?token=abc',
    unsubscribeUrl: 'https://example.com/newsletter/unsubscribe?token=abc',
    action: 'payment.webhook_mismatch',
    outcome: 'rejected-verification',
    reason: 'amount mismatch',
    paymentId: 'pay1',
    stripeEventId: 'evt_123',
    eventType: 'payment_intent.succeeded',
  };
  const previousName = process.env.RESTAURANT_NAME;

  beforeAll(() => {
    process.env.RESTAURANT_NAME = 'Ember & Oak';
  });
  afterAll(() => {
    if (previousName === undefined) delete process.env.RESTAURANT_NAME;
    else process.env.RESTAURANT_NAME = previousName;
  });

  it('renders every built-in template with no blank/unresolved variables', () => {
    const rendered: Record<string, { subject: string | null; body: string }> = {};
    for (const [key, template] of Object.entries(DEFAULT_TEMPLATES)) {
      const subject = template.subject ? renderTemplate(template.subject, FIXTURE) : null;
      const body = renderTemplate(template.body, FIXTURE);
      rendered[key] = { subject, body };
      for (const text of [subject, body]) {
        if (text === null) continue;
        expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
        expect(text).not.toMatch(/undefined|null|NaN|\[object/);
        expect(text).not.toMatch(/ {2}/);
      }
      if (subject !== null) expect(subject).not.toMatch(/[\r\n]/);
      expect(body.length).toBeGreaterThan(10);
    }
    // Every placeholder used anywhere is covered by the fixture,
    // i.e. is a variable some payload/resolver actually supplies.
    const placeholders = new Set<string>();
    for (const template of Object.values(DEFAULT_TEMPLATES)) {
      for (const m of `${template.subject ?? ''} ${template.body}`.matchAll(/\{(\w+)\}/g)) {
        placeholders.add(m[1]!);
      }
    }
    for (const p of placeholders) {
      if (p === 'restaurantName') continue;
      expect(FIXTURE[p]).toBeDefined();
    }
    expect(rendered).toMatchSnapshot();
  });

  it('SMS-channel bodies fit one segment-ish text and carry no subject', () => {
    for (const mapping of Object.values(EVENT_NOTIFICATIONS)) {
      if (!mapping.channels.includes('SMS')) continue;
      const body = renderTemplate(DEFAULT_TEMPLATES[mapping.templateKey]!.body, FIXTURE);
      // Delivery prefixes the brand when the template body lacks
      // it (dual-channel templates name it only in the subject);
      // the prefixed text must still fit one segment-ish SMS.
      const smsBody = body.includes('Ember & Oak') ? body : `Ember & Oak: ${body}`;
      expect(smsBody.length).toBeLessThanOrEqual(160);
    }
  });

  it('renderTemplate is single-pass and blanks only missing values', () => {
    expect(renderTemplate('Hi {name}', { name: '{code}', code: 'X' })).toBe('Hi {code}');
    expect(renderTemplate('Hi {name} {missing}', { name: 'Ada' })).toBe('Hi Ada ');
    expect(renderTemplate('{restaurantName}', {})).toBe('Ember & Oak');
    expect(renderTemplate('{restaurantName}', { restaurantName: 'Other' })).toBe('Other');
    expect(renderTemplate('guests {guests}', { guests: 0 })).toBe('guests 0');
  });
});

// ------------------------------------------------------------- delivery rig
function deliveryRig(
  opts: {
    config?: Rec | null;
    consent?: (where: Rec) => Rec | null;
    profile?: Rec | null;
    queued?: Rec[];
  } = {},
) {
  const logs: Rec[] = [];
  const updates: Rec[] = [];
  const email = { send: jest.fn(async (_m: Rec) => ({ providerRef: 'e1' })) };
  const sms = { send: jest.fn(async (_to: string, _b: string) => ({ providerRef: 's1' })) };
  const prisma: Rec = {
    siteSetting: {
      findUnique: jest.fn(async () =>
        opts.config === undefined
          ? {
              value: {
                quietHours: { startHour: 22, endHour: 8, timezone: 'UTC' },
                staffEmail: 'staff@example.com',
              },
            }
          : opts.config === null
            ? null
            : { value: opts.config },
      ),
    },
    notificationTemplate: { findUnique: jest.fn(async () => null) },
    consentRecord: {
      findFirst: jest.fn(async (arg: Rec) =>
        opts.consent ? opts.consent(arg.where as Rec) : null,
      ),
    },
    customerProfile: { findUnique: jest.fn(async () => opts.profile ?? null) },
    notificationLog: {
      create: jest.fn(async (arg: { data: Rec }) => {
        const row = { id: `log${logs.length + 1}`, ...arg.data };
        logs.push(row);
        return row;
      }),
      findMany: jest.fn(async () => opts.queued ?? []),
      updateMany: jest.fn(async (arg: Rec) => {
        updates.push(arg);
        return { count: 1 };
      }),
    },
    restaurantProfile: { findFirst: jest.fn(async () => null) },
    waitlistEntry: { findUnique: jest.fn(async () => null) },
    reservation: { findUnique: jest.fn(async () => null) },
    payment: { findUnique: jest.fn(async () => null) },
    order: { findUnique: jest.fn(async () => null) },
    enquiry: { findUnique: jest.fn(async () => null) },
    eventBooking: { findUnique: jest.fn(async () => null) },
    giftCard: { findUnique: jest.fn(async () => null) },
    contactMessage: { findUnique: jest.fn(async () => null) },
    newsletterSubscriber: { findUnique: jest.fn(async () => null) },
    jobApplication: { findUnique: jest.fn(async () => null) },
  };
  const service = new NotificationsService(
    prisma as never,
    email as never,
    sms as never,
    stub,
    stub,
  );
  const delivery = new NotificationsDeliveryService(prisma as never, email as never, sms as never);
  return { prisma, email, sms, logs, updates, service, delivery };
}

describe('round16 quiet hours', () => {
  const quiet = { startHour: 22, endHour: 8, timezone: 'UTC' };

  it('boundaries: start inclusive, end exclusive, wrap, disabled, DST zone', () => {
    expect(isQuietHour(new Date('2026-12-18T21:59:00Z'), quiet)).toBe(false);
    expect(isQuietHour(new Date('2026-12-18T22:00:00Z'), quiet)).toBe(true);
    expect(isQuietHour(new Date('2026-12-18T00:00:00Z'), quiet)).toBe(true);
    expect(isQuietHour(new Date('2026-12-18T07:59:00Z'), quiet)).toBe(true);
    expect(isQuietHour(new Date('2026-12-18T08:00:00Z'), quiet)).toBe(false);
    expect(isQuietHour(new Date('2026-12-18T12:00:00Z'), quiet)).toBe(false);
    // Same start/end disables quiet hours entirely.
    expect(
      isQuietHour(new Date('2026-12-18T23:00:00Z'), {
        startHour: 22,
        endHour: 22,
        timezone: 'UTC',
      }),
    ).toBe(false);
    // Non-wrapping window.
    expect(
      isQuietHour(new Date('2026-12-18T13:00:00Z'), {
        startHour: 12,
        endHour: 14,
        timezone: 'UTC',
      }),
    ).toBe(true);
    // Restaurant timezone, not UTC: 03:30Z is 22:30 EST the prior day.
    expect(
      isQuietHour(new Date('2026-12-18T03:30:00Z'), {
        startHour: 22,
        endHour: 8,
        timezone: 'America/New_York',
      }),
    ).toBe(true);
    // Malformed config never throws (D6).
    expect(
      isQuietHour(new Date(), {
        startHour: Number.NaN,
        endHour: 8,
        timezone: 'Bogus/Zone',
      }),
    ).toBe(false);
    expect(
      isQuietHour(new Date('2026-12-18T23:00:00Z'), {
        startHour: 22,
        endHour: 8,
        timezone: 'Bogus/Zone',
      }),
    ).toBe(false);
  });

  it('getConfig sanitises partial/malformed stored quietHours (D6)', async () => {
    const bad = deliveryRig({
      config: {
        quietHours: { startHour: 99, endHour: 'x', timezone: 'Bogus/Zone' },
        staffEmail: 'staff@example.com',
      },
    });
    const config = await bad.delivery.getConfig();
    expect(config.quietHours.startHour).toBe(22);
    expect(config.quietHours.endHour).toBe(8);
    expect(config.quietHours.timezone).not.toBe('Bogus/Zone');
    expect(config.staffEmail).toBe('staff@example.com');

    const partial = deliveryRig({
      config: { quietHours: { startHour: 23 } },
    });
    const partialConfig = await partial.delivery.getConfig();
    expect(partialConfig.quietHours.startHour).toBe(23);
    expect(partialConfig.quietHours.endHour).toBe(8);

    const none = deliveryRig({ config: null });
    expect((await none.delivery.getConfig()).quietHours.startHour).toBe(22);
  });

  it('send: non-urgent SMS + marketing email queue, urgent/transactional go', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-18T23:30:00Z'));
    try {
      const { delivery, email, sms, logs } = deliveryRig();
      const smsQueued = await delivery.send({
        templateKey: 'booking.reminder',
        channel: 'SMS',
        to: '+15551234567',
        variables: { guests: 2, time: '19:00', code: 'C1' },
      });
      expect(smsQueued.status).toBe('QUEUED');
      expect(sms.send).not.toHaveBeenCalled();

      const urgent = await delivery.send({
        templateKey: 'waitlist.ready',
        channel: 'SMS',
        to: '+15551234567',
        urgent: true,
      });
      expect(urgent.status).toBe('SENT');
      expect(sms.send).toHaveBeenCalledTimes(1);

      const marketing = await delivery.send({
        templateKey: 'newsletter.welcome',
        channel: 'EMAIL',
        to: 'ada@example.com',
        marketing: true,
        variables: { name: 'Ada', unsubscribeUrl: 'https://x/u' },
      });
      // No marketing consent on record -> skipped before quiet hours.
      expect(marketing.status).toBe('SKIPPED_NO_CONSENT');

      const transactional = await delivery.send({
        templateKey: 'booking.confirm',
        channel: 'EMAIL',
        to: 'ada@example.com',
        variables: { name: 'Ada', guests: 2, date: '2026-12-20', time: '19:00', code: 'C1' },
      });
      expect(transactional.status).toBe('SENT');
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(logs.map((l) => l.status)).toEqual(['QUEUED', 'SENT', 'SKIPPED_NO_CONSENT', 'SENT']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('SMS bodies name the restaurant exactly once (D9)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-18T17:00:00Z'));
    try {
      const { delivery, sms } = deliveryRig();
      await delivery.send({
        templateKey: 'booking.confirm',
        channel: 'SMS',
        to: '+15551234567',
        variables: { name: 'Ada', guests: 2, date: '2026-12-20', time: '19:00', code: 'C1' },
      });
      await delivery.send({
        templateKey: 'waitlist.ready',
        channel: 'SMS',
        to: '+15551234567',
        urgent: true,
      });
      const bodies = sms.send.mock.calls.map((c) => c[1]);
      expect(bodies[0]).toMatch(/^Ember & Oak: Hi Ada,/);
      expect(bodies[1]).toMatch(/^Ember & Oak: your table is ready\./);
      expect(bodies[1]).not.toContain('Ember & Oak: Ember & Oak');
    } finally {
      jest.useRealTimers();
    }
  });

  it('flush: urgent retry sends in quiet hours, non-urgent waits (D5)', async () => {
    const queued = [
      {
        id: 'q1',
        channel: 'SMS',
        templateKey: 'waitlist.ready',
        toAddress: '+15551234567',
        subject: null,
        body: 'Ember & Oak: your table is ready.',
        status: 'QUEUED',
        error: 'retry:1:provider 503',
      },
      {
        id: 'q2',
        channel: 'SMS',
        templateKey: 'booking.reminder',
        toAddress: '+15551234567',
        subject: null,
        body: 'Ember & Oak: reminder.',
        status: 'QUEUED',
        error: 'Quiet hours:transactional',
      },
    ];
    const { delivery, sms, updates } = deliveryRig({ queued });
    const result = await delivery.flushQueued(new Date('2026-12-18T23:30:00Z'));
    expect(result).toEqual({ sent: 1, skipped: 0 });
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith('+15551234567', 'Ember & Oak: your table is ready.');
    // The non-urgent row is released back to QUEUED untouched.
    expect(updates.some((u) => (u.data as Rec).error === 'Quiet hours:transactional')).toBe(true);
  });

  it('flush after quiet hours sends queued rows', async () => {
    const queued = [
      {
        id: 'q1',
        channel: 'SMS',
        templateKey: 'booking.reminder',
        toAddress: '+15551234567',
        subject: null,
        body: 'reminder',
        status: 'QUEUED',
        error: 'Quiet hours:transactional',
      },
    ];
    const { delivery, sms } = deliveryRig({ queued });
    await expect(delivery.flushQueued(new Date('2026-12-18T09:00:00Z'))).resolves.toEqual({
      sent: 1,
      skipped: 0,
    });
    expect(sms.send).toHaveBeenCalledTimes(1);
  });
});

describe('round16 consent', () => {
  it('marketing needs opt-in; transactional allowed unless withdrawn', async () => {
    const none = deliveryRig();
    await expect(
      none.delivery.hasConsent({
        email: 'ada@example.com',
        channel: 'EMAIL',
        marketing: true,
      }),
    ).resolves.toBe(false);
    await expect(
      none.delivery.hasConsent({
        email: 'ada@example.com',
        channel: 'EMAIL',
      }),
    ).resolves.toBe(true);

    const withdrawn = deliveryRig({
      consent: (where) =>
        where.type === 'EMAIL_TRANSACTIONAL' ? { granted: false, withdrawnAt: new Date() } : null,
    });
    await expect(
      withdrawn.delivery.hasConsent({
        email: 'ada@example.com',
        channel: 'EMAIL',
      }),
    ).resolves.toBe(false);
    // Marketing opt-out does not block transactional, and vice versa.
    const marketingOut = deliveryRig({
      consent: (where) =>
        where.type === 'EMAIL_MARKETING' ? { granted: false, withdrawnAt: new Date() } : null,
    });
    await expect(
      marketingOut.delivery.hasConsent({
        email: 'ada@example.com',
        channel: 'EMAIL',
      }),
    ).resolves.toBe(true);
    await expect(
      marketingOut.delivery.hasConsent({
        email: 'ada@example.com',
        channel: 'EMAIL',
        marketing: true,
      }),
    ).resolves.toBe(false);

    const profile = deliveryRig({
      profile: { consentEmail: true, consentSms: false },
    });
    await expect(
      profile.delivery.hasConsent({
        userId: 'u1',
        channel: 'EMAIL',
        marketing: true,
      }),
    ).resolves.toBe(true);
    await expect(
      profile.delivery.hasConsent({
        userId: 'u1',
        channel: 'SMS',
        marketing: true,
      }),
    ).resolves.toBe(false);
  });

  it('consent withdrawn while queued skips at flush', async () => {
    const queued = [
      {
        id: 'q1',
        channel: 'EMAIL',
        templateKey: 'newsletter.welcome',
        toAddress: 'ada@example.com',
        subject: 'Welcome',
        body: 'hi',
        status: 'QUEUED',
        error: 'Quiet hours:marketing',
      },
    ];
    const { delivery, email, updates } = deliveryRig({
      queued,
      consent: () => ({ granted: false, withdrawnAt: new Date() }),
    });
    await expect(delivery.flushQueued(new Date('2026-12-18T09:00:00Z'))).resolves.toEqual({
      sent: 0,
      skipped: 1,
    });
    expect(email.send).not.toHaveBeenCalled();
    expect(updates.some((u) => (u.data as Rec).status === 'SKIPPED_NO_CONSENT')).toBe(true);
  });

  it('marketing flag survives a transient failure into flush (D5)', async () => {
    expect(
      isMarketingLog({
        error: retryMarker(1, 'smtp down', true),
        templateKey: 'booking.confirm',
      }),
    ).toBe(true);
    expect(
      isMarketingLog({
        error: retryMarker(1, 'smtp down'),
        templateKey: 'booking.confirm',
      }),
    ).toBe(false);
    expect(
      isMarketingLog({
        error: null,
        templateKey: 'newsletter.welcome',
      }),
    ).toBe(true);

    // A marketing retry row is held by quiet hours at flush even
    // though its template is not a known marketing key.
    const queued = [
      {
        id: 'q1',
        channel: 'EMAIL',
        templateKey: 'booking.confirm',
        toAddress: 'ada@example.com',
        subject: 's',
        body: 'b',
        status: 'QUEUED',
        error: retryMarker(1, 'smtp down', true),
      },
    ];
    const { delivery, email } = deliveryRig({
      queued,
      consent: () => ({ granted: true, withdrawnAt: null }),
    });
    await expect(delivery.flushQueued(new Date('2026-12-18T23:30:00Z'))).resolves.toEqual({
      sent: 0,
      skipped: 0,
    });
    expect(email.send).not.toHaveBeenCalled();
  });

  it('waitlist seated/expired SMS respect smsConsent (D4)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-18T17:00:00Z'));
    try {
      // Round 55B: consent + phone derive from the entry row;
      // payload smsConsent is ignored either way.
      const a = deliveryRig();
      (a.prisma.waitlistEntry as Rec).findUnique = jest.fn(async () => ({
        guestName: 'Ada', guestPhone: '+15551234567',
        partySize: 2, smsConsent: false,
      }));
      await a.service.handleOutboxEvent('waitlist.expired', 'WaitlistEntry', 'w1', {
        waitlistEntryId: 'w1',
        guestName: 'Ada',
        guestPhone: '+15551234567',
        smsConsent: false,
      });
      expect(a.sms.send).not.toHaveBeenCalled();

      // Legacy payload without smsConsent: stored entry decides.
      const b = deliveryRig();
      (b.prisma.waitlistEntry as Rec).findUnique = jest.fn(async () => ({
        guestName: 'Ada',
        guestPhone: '+15551234567',
        smsConsent: false,
      }));
      await b.service.handleOutboxEvent('waitlist.seated', 'WaitlistEntry', 'w1', {
        waitlistEntryId: 'w1',
        reservationId: 'r1',
      });
      expect(b.sms.send).not.toHaveBeenCalled();

      // Opted in on the entry row: seated text goes out.
      const c = deliveryRig();
      (c.prisma.waitlistEntry as Rec).findUnique = jest.fn(async () => ({
        guestName: 'Ada', guestPhone: '+15551234567',
        partySize: 2, smsConsent: true,
      }));
      await c.service.handleOutboxEvent('waitlist.seated', 'WaitlistEntry', 'w1', {
        waitlistEntryId: 'w1',
        guestName: 'Ada',
        guestPhone: '+15551234567',
        smsConsent: true,
      });
      expect(c.sms.send).toHaveBeenCalledTimes(1);
      expect(c.sms.send.mock.calls[0]![1]).toContain('seated');
    } finally {
      jest.useRealTimers();
    }
  });

  it('internal staff mail bypasses guest consent + quiet hours (D7)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-18T23:30:00Z'));
    try {
      const { service, email } = deliveryRig({
        consent: () => ({ granted: false, withdrawnAt: new Date() }),
      });
      await service.handleOutboxEvent('contact.message.received', 'ContactMessage', 'm1', {
        code: 'EO-MSG-1',
        topic: 'CATERING',
        guestEmail: 'ada@example.com',
        name: 'Ada',
      });
      // Staff alert sent despite the withdrawn transactional record;
      // the guest acknowledgement is consent-gated and skipped.
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(email.send.mock.calls[0]![0]).toMatchObject({
        to: 'staff@example.com',
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

// ------------------------------------------------------- event-level fixes
describe('round16 event notification fixes (D1/D2/D3/D8)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-18T17:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('reservation.hold_created emails + texts the deposit due (D1)', async () => {
    const { service, prisma, email, sms } = deliveryRig();
    // Round 55B: recipient/code derive from the aggregate row.
    // Round 56B: party size + deposit-required derive too.
    (prisma.reservation as Rec).findUnique = jest.fn(async () => ({
      code: 'EO-RES-1001', guestName: 'Ada',
      guestEmail: 'ada@example.com', guestPhone: '+15551234567',
      userId: null, partySize: 2, depositRequiredCents: 2500,
      date: new Date('2026-12-20T00:00:00.000Z'), time: '19:00',
      startsAt: new Date('2026-12-20T19:00:00.000Z'),
      cancelReason: null,
    }));
    await service.handleOutboxEvent('reservation.hold_created', 'Reservation', 'r1', {
      reservationId: 'r1',
      code: 'EO-RES-1001',
      guestName: 'Ada',
      guestPhone: '+15551234567',
      guestEmail: 'ada@example.com',
      partySize: 2,
      date: '2026-12-20',
      time: '19:00',
      startsAt: '2026-12-20T19:00:00.000Z',
      depositRequiredCents: 2500,
    });
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledTimes(1);
    const text = (email.send.mock.calls[0]![0] as Rec).text as string;
    expect(text).toContain('$25.00');
    expect(text).toContain('EO-RES-1001');
    expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
  });

  it('event.booking.waitlisted emails position, no payment due (D8)', async () => {
    const { service, prisma, email } = deliveryRig();
    (prisma.eventBooking as Rec).findUnique = jest.fn(async () => ({
      code: 'EO-EVT-1001', guestName: 'Ada',
      guestEmail: 'ada@example.com', guestPhone: null, userId: null,
      holdExpiresAt: null, waitlistPosition: 3,
    }));
    await service.handleOutboxEvent('event.booking.waitlisted', 'EventBooking', 'b1', {
      bookingId: 'b1',
      code: 'EO-EVT-1001',
      email: 'ada@example.com',
      name: 'Ada',
      waitlistPosition: 3,
    });
    expect(email.send).toHaveBeenCalledTimes(1);
    const text = (email.send.mock.calls[0]![0] as Rec).text as string;
    expect(text).toContain('position 3');
  });

  it('payment.refunded reaches the reservation guest (D3)', async () => {
    const { service, prisma, email } = deliveryRig();
    (prisma.payment as Rec).findUnique = jest.fn(async () => ({
      id: 'p1',
      amountCents: 2500,
      order: null,
      eventBooking: null,
      enquiry: null,
      giftCard: null,
      reservation: {
        guestName: 'Ada',
        guestEmail: 'ada@example.com',
        guestPhone: '+15551234567',
        code: 'EO-RES-1001',
        userId: null,
      },
    }));
    await service.handleOutboxEvent('payment.refunded', 'Payment', 'p1', {
      paymentId: 'p1',
      purpose: 'RESERVATION_DEPOSIT',
      amountCents: 2500,
    });
    expect(email.send).toHaveBeenCalledTimes(1);
    const message = email.send.mock.calls[0]![0] as Rec;
    expect(message.to).toBe('ada@example.com');
    expect(message.text).toContain('$25.00');
    expect(message.text).toContain('EO-RES-1001');
  });

  it('provider-synced refund emits exactly one payment.refunded (D2)', async () => {
    const enqueued: Rec[] = [];
    const fresh = {
      id: 'p1',
      status: 'PAID',
      purpose: 'ORDER',
      amountCents: 4200,
      orderId: 'o1',
      reservationId: null,
      giftCardId: null,
      refunds: [],
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      payment: {
        findUniqueOrThrow: jest.fn(async () => fresh),
        update: jest.fn(async () => fresh),
      },
      refund: { create: jest.fn(async () => ({})) },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<void>) => cb(tx)),
    };
    const outbox = {
      enqueue: jest.fn(async (_tx: unknown, params: Rec) => {
        enqueued.push(params);
      }),
    };
    const ctx = new PaymentsContext(prisma as never, stub, configStub, outbox as never);
    const refunds = new PaymentsRefunds(ctx);
    await refunds.syncRefundFromProvider(
      fresh as never,
      { id: 'ch_1', amount_refunded: 4200 },
      'charge.refunded',
    );
    expect(enqueued.map((e) => e.eventType)).toEqual(['payment.refunded']);
    expect(enqueued[0]).toMatchObject({
      aggregateType: 'Payment',
      aggregateId: 'p1',
      payload: { amountCents: 4200, fullyRefunded: true },
    });

    // Gift-card sync: card-void event + the single refund email.
    enqueued.length = 0;
    const giftFresh = {
      ...fresh,
      purpose: 'GIFT_CARD_PURCHASE',
      orderId: null,
      giftCardId: 'g1',
    };
    (tx.payment as Rec).findUniqueOrThrow = jest.fn(async () => giftFresh);
    await refunds.syncRefundFromProvider(
      giftFresh as never,
      { id: 'ch_2', amount_refunded: 4200 },
      'charge.refunded',
    );
    expect(enqueued.map((e) => e.eventType)).toEqual([
      'gift-card.purchase.refunded',
      'payment.refunded',
    ]);
  });
});
