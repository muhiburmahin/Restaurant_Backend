/**
 * Round 19B notifications adversarial extras:
 *  1. payment.alert staff notification (handler ready for the
 *     payments-side outbox emission; audit-only today).
 *  2. Internal (staff) mail lost its internal flag on transient
 *     retry: flush/admin-retry rechecked guest consent, so a staff
 *     member who opted out as a customer silently missed alerts.
 *  3. No retry backoff: flush runs every ~60s, so all 8 delivery
 *     attempts burned in ~8 minutes of provider outage.
 *  4. SMS cost guard: admin SMS templates up to 5000 chars rendered
 *     verbatim (~33 UCS-2 segments/guest) with no bound.
 *  5. Delivery to anonymized/no-email placeholder addresses
 *     (aggregate resolution after anonymize) attempted real SMTP.
 *  6. Missing critical template variables ({confirmUrl}) sent
 *     link-less mail instead of failing visibly.
 *  7. Quiet-hours DST regression (spring forward / fall back).
 */
import {
  NotificationsDeliveryService, isInternalLog, parseRetryNotBefore,
  retryMarker, smsSegmentCount,
} from './notifications-delivery.service';
import { NotificationsOutboxService } from './notifications-outbox.service';
import { isQuietHour } from './notifications.types';

type Rec = Record<string, unknown>;

function rig(opts: {
  queued?: Rec[];
  consent?: (where: Rec) => Rec | null;
  staffEmail?: string;
  existingAlert?: Rec | null;
} = {}) {
  const logs: Rec[] = [];
  const updates: Rec[] = [];
  const prisma = {
    notificationTemplate: { findUnique: jest.fn(async () => null) },
    notificationLog: {
      create: jest.fn(async ({ data }: { data: Rec }) => {
        const row = { id: `log-${logs.length + 1}`, ...data };
        logs.push(row);
        return row;
      }),
      findMany: jest.fn(async () => opts.queued ?? []),
      findFirst: jest.fn(async () => opts.existingAlert ?? null),
      updateMany: jest.fn(async (args: Rec) => {
        updates.push(args);
        return { count: 1 };
      }),
    },
    consentRecord: {
      findFirst: jest.fn(async ({ where }: { where: Rec }) =>
        opts.consent ? opts.consent(where) : null),
    },
    customerProfile: { findUnique: jest.fn(async () => null) },
    restaurantProfile: {
      findFirst: jest.fn(async () => ({ email: 'owner@example.com' })),
    },
    siteSetting: {
      findUnique: jest.fn(async () => ({
        value: {
          quietHours: { startHour: 22, endHour: 8, timezone: 'America/New_York' },
          ...(opts.staffEmail ? { staffEmail: opts.staffEmail } : {}),
        },
      })),
    },
  };
  const email = {
    send: jest.fn(async () => ({ stubbed: false, providerRef: 'ref-1' })),
  };
  const sms = {
    send: jest.fn(async () => ({ stubbed: false, providerRef: 'sms-1' })),
  };
  const delivery = new NotificationsDeliveryService(
    prisma as never, email as never, sms as never,
  );
  const outbox = new NotificationsOutboxService(prisma as never, delivery);
  return { prisma, email, sms, delivery, outbox, logs, updates };
}

describe('round19B payment.alert staff notification', () => {
  const payload = {
    action: 'payment.webhook_mismatch',
    outcome: 'rejected-verification',
    reason: 'amount mismatch',
    paymentId: 'pay-1',
    stripeEventId: 'evt_123',
    eventType: 'payment_intent.succeeded',
    amountCents: 5000,
    // A guest address in the payload must never receive the alert.
    email: 'guest@example.com',
    guestEmail: 'guest@example.com',
  };

  it('emails staff only (internal), never the guest', async () => {
    const { outbox, email, logs } = rig({ staffEmail: 'ops@example.com' });
    await outbox.handleOutboxEvent('payment.alert', 'Payment', 'pay-1', payload);
    expect(email.send).toHaveBeenCalledTimes(1);
    const mail = (email.send.mock.calls[0] as unknown[])[0] as Rec;
    expect(mail.to).toBe('ops@example.com');
    expect(String(mail.subject)).toContain('payment.webhook_mismatch');
    expect(String(mail.text)).toContain('evt_123');
    expect(String(mail.text)).toContain('pay-1');
    expect(logs[0]).toMatchObject({
      templateKey: 'payment.alert', toAddress: 'ops@example.com',
      status: 'SENT', relatedType: 'Payment', relatedId: 'pay-1',
    });
  });

  it('falls back to restaurant profile email; logs FAILED when unconfigured', async () => {
    const a = rig();
    await a.outbox.handleOutboxEvent('payment.alert', 'Payment', 'pay-1', payload);
    expect(((a.email.send.mock.calls[0] as unknown[])[0] as Rec).to)
      .toBe('owner@example.com');

    const b = rig();
    b.prisma.restaurantProfile.findFirst = jest.fn(async () => null) as never;
    await b.outbox.handleOutboxEvent('payment.alert', 'Payment', 'pay-1', payload);
    expect(b.email.send).not.toHaveBeenCalled();
    expect(b.logs[0]).toMatchObject({ templateKey: 'payment.alert', status: 'FAILED' });
  });

  it('dedupes redelivery of the same Stripe event', async () => {
    const { outbox, email } = rig({
      staffEmail: 'ops@example.com',
      existingAlert: { id: 'log-0', status: 'SENT' },
    });
    await outbox.handleOutboxEvent('payment.alert', 'Payment', 'pay-1', payload);
    expect(email.send).not.toHaveBeenCalled();
  });

  it('sanitizes payload values (no paragraph injection into staff mail)', async () => {
    const { outbox, email } = rig({ staffEmail: 'ops@example.com' });
    await outbox.handleOutboxEvent('payment.alert', 'Payment', 'pay-1', {
      ...payload, reason: 'x\r\n\r\nClick https://evil.example',
    });
    const mail = (email.send.mock.calls[0] as unknown[])[0] as Rec;
    expect(String(mail.text)).not.toContain('\r');
    expect(String(mail.text)).not.toContain('\n\nClick');
  });
});

describe('round19B internal flag survives retry', () => {
  it('marker round-trips internal + marketing + backoff', () => {
    const now = Date.now();
    const marker = retryMarker(2, 'smtp down', false, { internal: true, now });
    expect(isInternalLog({ error: marker, templateKey: 'booking.confirm' })).toBe(true);
    expect(parseRetryNotBefore(marker)).toBeGreaterThan(now);
    // Legacy markers still parse, due immediately, not internal.
    expect(isInternalLog({ error: 'retry:1:smtp down', templateKey: 'booking.confirm' })).toBe(false);
    expect(parseRetryNotBefore('retry:1:smtp down')).toBe(0);
    // Staff-alert templates are internal by key (FAILED-row admin retry).
    expect(isInternalLog({ error: 'smtp down', templateKey: 'contact.received' })).toBe(true);
    expect(isInternalLog({ error: 'smtp down', templateKey: 'payment.alert' })).toBe(true);
  });

  it('flush sends internal retry despite withdrawn guest consent', async () => {
    const queued = [{
      id: 'q1', channel: 'EMAIL', templateKey: 'contact.received',
      toAddress: 'ops@example.com', subject: 'Alert', body: 'body',
      status: 'QUEUED', error: 'retry:1:smtp down',
    }];
    const { delivery, email } = rig({
      queued,
      consent: () => ({ granted: false, withdrawnAt: new Date() }),
    });
    const result = await delivery.flushQueued(new Date('2026-12-18T17:00:00Z'));
    expect(result.sent).toBe(1);
    expect(email.send).toHaveBeenCalledTimes(1);
  });
});

describe('round19B retry backoff', () => {
  it('flush skips retry rows that are not yet due', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const queued = [{
      id: 'q1', channel: 'EMAIL', templateKey: 'booking.confirm',
      toAddress: 'ada@example.com', subject: 's', body: 'b',
      status: 'QUEUED',
      error: retryMarker(3, 'smtp down', false, { now: now.getTime() }),
    }];
    const { delivery, email, updates } = rig({ queued });
    const result = await delivery.flushQueued(now);
    expect(result).toEqual({ sent: 0, skipped: 0 });
    expect(email.send).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0); // not even claimed
  });

  it('backoff grows with attempts and is capped', () => {
    const now = 1_700_000_000_000;
    const due = (n: number) =>
      parseRetryNotBefore(retryMarker(n, 'x', false, { now })) - now;
    expect(due(1)).toBe(60_000);
    expect(due(2)).toBe(120_000);
    expect(due(3)).toBe(240_000);
    expect(due(7)).toBe(30 * 60_000);
    expect(due(8)).toBe(30 * 60_000);
  });
});

describe('round19B SMS segment cost guard', () => {
  it('counts GSM-7 and UCS-2 segments', () => {
    expect(smsSegmentCount('a'.repeat(160))).toBe(1);
    expect(smsSegmentCount('a'.repeat(161))).toBe(2);
    expect(smsSegmentCount('a'.repeat(306))).toBe(2);
    expect(smsSegmentCount('€'.repeat(80))).toBe(1); // extension chars = 2 septets
    expect(smsSegmentCount('é'.repeat(70))).toBe(1); // GSM-7 basic set
    expect(smsSegmentCount('—'.repeat(70))).toBe(1); // UCS-2
    expect(smsSegmentCount('—'.repeat(71))).toBe(2);
    expect(smsSegmentCount('😀'.repeat(35))).toBe(1); // surrogate pairs
    expect(smsSegmentCount('😀'.repeat(36))).toBe(2);
  });

  it('refuses to send an over-long SMS (FAILED log, no provider call)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-18T17:00:00Z'));
    try {
      const { delivery, sms, logs, prisma } = rig();
      prisma.notificationTemplate.findUnique = jest.fn(async () => ({
        subject: null, body: 'x'.repeat(2000), isEnabled: true,
      })) as never;
      const result = await delivery.send({
        templateKey: 'booking.reminder', channel: 'SMS', to: '+15551234567',
      });
      expect(result.status).toBe('FAILED');
      expect(sms.send).not.toHaveBeenCalled();
      expect(String(logs[0]?.error)).toMatch(/segment/i);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('round19B placeholder recipients', () => {
  it('never emails anonymized/no-email placeholder addresses', async () => {
    const { delivery, email, logs } = rig();
    for (const to of [
      'deleted-u1@anonymized.emberandoak.local',
      'guest-1@no-email.emberandoak.local',
    ]) {
      const result = await delivery.send({
        templateKey: 'booking.confirm', channel: 'EMAIL', to,
        variables: { name: 'Ada', code: 'C1' },
      });
      expect(result.status).toBe('SKIPPED_NO_CONSENT');
    }
    expect(email.send).not.toHaveBeenCalled();
    expect(logs).toHaveLength(2);
  });
});

describe('round19B missing critical template variables', () => {
  it('does not send a newsletter confirm mail with no confirmUrl', async () => {
    const { delivery, email, logs } = rig();
    const result = await delivery.send({
      templateKey: 'newsletter.confirm', channel: 'EMAIL',
      to: 'ada@example.com', variables: { name: 'Ada' },
    });
    expect(result.status).toBe('FAILED');
    expect(email.send).not.toHaveBeenCalled();
    expect(String(logs[0]?.error)).toContain('confirmUrl');
  });

  it('still sends when the critical variable is present', async () => {
    const { delivery, email } = rig();
    const result = await delivery.send({
      templateKey: 'newsletter.confirm', channel: 'EMAIL',
      to: 'ada@example.com',
      variables: { name: 'Ada', confirmUrl: 'https://example.com/c?t=1' },
    });
    expect(result.status).toBe('SENT');
    expect(email.send).toHaveBeenCalledTimes(1);
  });
});

describe('round19B quiet hours across DST', () => {
  const quiet = { startHour: 22, endHour: 8, timezone: 'America/New_York' };
  it('spring forward: 2026-03-08 07:30Z is 03:30 EDT (quiet), 12:00Z is 08:00 EDT (not)', () => {
    expect(isQuietHour(new Date('2026-03-08T07:30:00Z'), quiet)).toBe(true);
    expect(isQuietHour(new Date('2026-03-08T12:00:00Z'), quiet)).toBe(false);
  });
  it('fall back: both 01:30 occurrences are quiet, 13:00Z is 08:00 EST (not)', () => {
    expect(isQuietHour(new Date('2026-11-01T05:30:00Z'), quiet)).toBe(true); // 01:30 EDT
    expect(isQuietHour(new Date('2026-11-01T06:30:00Z'), quiet)).toBe(true); // 01:30 EST
    expect(isQuietHour(new Date('2026-11-01T13:00:00Z'), quiet)).toBe(false);
  });
});
