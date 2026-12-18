/**
 * Round-40B generic notification dedupe (no-schema subset).
 *
 * Generic EVENT_NOTIFICATIONS sends were at-least-once across
 * outbox redelivery: the facade dropped event.id, send() delivered
 * then logged, and NotificationLog has no dedupe column, so a
 * crash/timeout/reclaim after delivery re-sent on redelivery
 * (second email/SMS, or a second QUEUED row). Dedupe now claims
 * `<eventId>:<templateKey>:<channel>` on the existing
 * IdempotencyRecord unique (scope, key) before the provider call
 * and completes it in the log-row transaction. Migration 0008
 * spec (owner migration, not created here) is in
 * notifications-delivery.service.ts.
 */
import {
  DEDUPE_CLAIM_STALE_MS, NOTIFICATION_DEDUPE_SCOPE,
  NotificationsDeliveryService, notificationDedupeKey,
} from './notifications-delivery.service';
import { NotificationsOutboxService } from './notifications-outbox.service';

type Rec = Record<string, unknown>;

function rig() {
  const records = new Map<string, Rec>();
  const logs: Rec[] = [];
  let logSeq = 0;
  const flags = {
    failLogForChannel: null as string | null,
    templateThrowsOnce: false,
    claimInsertError: null as Error | null,
  };
  const matchRecord = (row: Rec, where: Rec): boolean => {
    if (where.id !== undefined && row.id !== where.id) return false;
    if (
      where.responseStatus !== undefined
      && row.responseStatus !== where.responseStatus
    ) return false;
    if (
      where.updatedAt !== undefined
      && (row.updatedAt as Date).getTime()
        !== (where.updatedAt as Date).getTime()
    ) return false;
    const exp = where.expiresAt as Rec | undefined;
    if (
      exp?.lte !== undefined
      && (row.expiresAt as Date).getTime() > (exp.lte as Date).getTime()
    ) return false;
    return true;
  };
  const prisma: Rec = {
    siteSetting: {
      findUnique: jest.fn(async () => ({
        value: {
          quietHours: { startHour: 0, endHour: 0, timezone: 'UTC' },
          staffEmail: 'staff@example.com',
        },
      })),
    },
    notificationTemplate: {
      findUnique: jest.fn(async () => {
        if (flags.templateThrowsOnce) {
          flags.templateThrowsOnce = false;
          throw new Error('db blip');
        }
        return null;
      }),
    },
    // Round 55B: recipient/code derive from the aggregate row;
    // the handler payloads below still carry legacy identity,
    // which is now ignored in favour of this row.
    reservation: {
      findUnique: jest.fn(async () => ({
        id: 'res-1', code: 'EO-1', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: '+15551234567',
        userId: null, partySize: 2,
        date: new Date('2026-12-20T00:00:00.000Z'), time: '19:00',
        cancelReason: null,
      })),
    },
    consentRecord: { findFirst: jest.fn(async () => null) },
    customerProfile: { findUnique: jest.fn(async () => null) },
    notificationLog: {
      create: jest.fn(async ({ data }: { data: Rec }) => {
        if (flags.failLogForChannel === data.channel) {
          flags.failLogForChannel = null;
          throw new Error('log insert failed');
        }
        const row = { id: `log-${++logSeq}`, ...data };
        logs.push(row);
        return row;
      }),
      findFirst: jest.fn(async () => null),
    },
    idempotencyRecord: {
      create: jest.fn(async ({ data }: { data: Rec }) => {
        if (flags.claimInsertError) throw flags.claimInsertError;
        const mapKey = `${data.scope as string}|${data.key as string}`;
        if (records.has(mapKey)) {
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        }
        const now = new Date();
        const row = {
          id: `rec-${records.size + 1}`,
          responseStatus: null, responseBody: null,
          resourceType: null, resourceId: null,
          createdAt: now, updatedAt: now, ...data,
        };
        records.set(mapKey, row);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: { where: Rec }) => {
        if (where.id) {
          return [...records.values()].find((r) => r.id === where.id) ?? null;
        }
        const sk = where.scope_key as Rec;
        return records.get(`${sk.scope as string}|${sk.key as string}`) ?? null;
      }),
      updateMany: jest.fn(async ({ where, data }: { where: Rec; data: Rec }) => {
        let count = 0;
        for (const row of records.values()) {
          if (!matchRecord(row, where)) continue;
          Object.assign(row, data);
          row.updatedAt = new Date(
            Math.max(Date.now(), (row.updatedAt as Date).getTime() + 1),
          );
          count++;
        }
        return { count };
      }),
      deleteMany: jest.fn(async ({ where }: { where: Rec }) => {
        let count = 0;
        for (const [mapKey, row] of [...records.entries()]) {
          if (matchRecord(row, where)) {
            records.delete(mapKey);
            count++;
          }
        }
        return { count };
      }),
    },
  };
  prisma.$transaction = jest.fn(
    async (fn: (tx: Rec) => Promise<unknown>) => fn(prisma),
  );
  const email = {
    send: jest.fn(async () => ({ stubbed: false, providerRef: 'e1' })),
  };
  const sms = {
    send: jest.fn(async () => ({ stubbed: false, providerRef: 's1' })),
  };
  const delivery = new NotificationsDeliveryService(
    prisma as never, email as never, sms as never,
  );
  const seedRecord = (key: string, over: Rec): Rec => {
    const now = new Date();
    const row: Rec = {
      id: `rec-seed-${records.size + 1}`,
      scope: NOTIFICATION_DEDUPE_SCOPE, key,
      requestHash: 'h', responseStatus: null, responseBody: null,
      resourceType: null, resourceId: null,
      expiresAt: new Date(now.getTime() + 90 * 24 * 3600 * 1000),
      createdAt: now, updatedAt: now, ...over,
    };
    records.set(`${NOTIFICATION_DEDUPE_SCOPE}|${key}`, row);
    return row;
  };
  return { prisma, email, sms, delivery, logs, records, flags, seedRecord };
}

const sendParams = (dedupeKey?: string) => ({
  templateKey: 'booking.confirm',
  channel: 'EMAIL' as const,
  to: 'ada@example.com',
  variables: { name: 'Ada', code: 'EO-1', guests: 2, date: '2026-12-20', time: '19:00' },
  relatedType: 'Reservation',
  relatedId: 'res-1',
  ...(dedupeKey ? { dedupeKey } : {}),
});

describe('round40B notification dedupe', () => {
  it('key is one per event + template + channel', () => {
    expect(notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL'))
      .toBe('evt-1:booking.confirm:EMAIL');
    expect(notificationDedupeKey('evt-1', 'booking.confirm', 'SMS'))
      .not.toBe(notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL'));
  });

  it('redelivery of the same event is suppressed, original result returned', async () => {
    const r = rig();
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    const first = await r.delivery.send(sendParams(key));
    const second = await r.delivery.send(sendParams(key));
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.logs).toHaveLength(1);
    expect(second).toEqual(first);
    expect(first.status).toBe('SENT');
  });

  it('a new event with identical recipient/body still sends (no fuzzy dedupe)', async () => {
    const r = rig();
    await r.delivery.send(sendParams(
      notificationDedupeKey('evt-1', 'payment.refunded', 'EMAIL'),
    ));
    await r.delivery.send(sendParams(
      notificationDedupeKey('evt-2', 'payment.refunded', 'EMAIL'),
    ));
    expect(r.email.send).toHaveBeenCalledTimes(2);
    expect(r.logs).toHaveLength(2);
  });

  it('without a dedupeKey every call sends (admin test-send repeats)', async () => {
    const r = rig();
    await r.delivery.send(sendParams());
    await r.delivery.send(sendParams());
    expect(r.email.send).toHaveBeenCalledTimes(2);
    expect(r.records.size).toBe(0);
  });

  it('fresh in-progress claim throws retryable and does not send', async () => {
    const r = rig();
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    r.seedRecord(key, {});
    await expect(r.delivery.send(sendParams(key)))
      .rejects.toThrow(/dedupe claim in progress/);
    expect(r.email.send).not.toHaveBeenCalled();
    expect(r.logs).toHaveLength(0);
  });

  it('stale in-progress claim (crashed sender) is reclaimed and sends once', async () => {
    const r = rig();
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    r.seedRecord(key, {
      updatedAt: new Date(Date.now() - DEDUPE_CLAIM_STALE_MS - 1000),
    });
    const result = await r.delivery.send(sendParams(key));
    expect(result.status).toBe('SENT');
    expect(r.email.send).toHaveBeenCalledTimes(1);
    // And the reclaimed claim completed: next redelivery suppresses.
    await r.delivery.send(sendParams(key));
    expect(r.email.send).toHaveBeenCalledTimes(1);
  });

  it('expired dedupe proof is reclaimed (TTL horizon)', async () => {
    const r = rig();
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    r.seedRecord(key, {
      responseStatus: 200,
      responseBody: { status: 'SENT', logId: 'log-old' },
      resourceType: 'NotificationLog', resourceId: 'log-old',
      expiresAt: new Date(Date.now() - 1000),
    });
    await r.delivery.send(sendParams(key));
    expect(r.email.send).toHaveBeenCalledTimes(1);
  });

  it('transient provider failure queues once; redelivery adds no second QUEUED row', async () => {
    const r = rig();
    r.email.send.mockRejectedValueOnce(
      Object.assign(new Error('smtp down'), { code: 'ECONNECTION' }),
    );
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    const first = await r.delivery.send(sendParams(key));
    expect(first.status).toBe('QUEUED');
    const second = await r.delivery.send(sendParams(key));
    expect(second).toEqual(first);
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]!.status).toBe('QUEUED');
  });

  it('provider accepted but log write failed: redelivery suppressed, no duplicate', async () => {
    const r = rig();
    r.flags.failLogForChannel = 'EMAIL';
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    await expect(r.delivery.send(sendParams(key)))
      .rejects.toThrow(/log insert failed/);
    expect(r.email.send).toHaveBeenCalledTimes(1);
    const second = await r.delivery.send(sendParams(key));
    expect(second.status).toBe('SENT');
    expect(r.email.send).toHaveBeenCalledTimes(1);
  });

  it('pre-provider failure releases the claim so retry sends promptly', async () => {
    const r = rig();
    r.flags.templateThrowsOnce = true;
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    await expect(r.delivery.send(sendParams(key))).rejects.toThrow(/db blip/);
    expect(r.records.size).toBe(0);
    const result = await r.delivery.send(sendParams(key));
    expect(result.status).toBe('SENT');
    expect(r.email.send).toHaveBeenCalledTimes(1);
  });

  it('claim insert failure propagates before any send (retryable, no loss)', async () => {
    const r = rig();
    r.flags.claimInsertError = new Error('db down');
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    await expect(r.delivery.send(sendParams(key))).rejects.toThrow(/db down/);
    expect(r.email.send).not.toHaveBeenCalled();
  });

  it('concurrent attempts with the same key send exactly once', async () => {
    const r = rig();
    let releaseSend!: () => void;
    r.email.send.mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseSend = () => resolve({ stubbed: false, providerRef: 'e1' });
      }),
    );
    const key = notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL');
    const first = r.delivery.send(sendParams(key));
    // Let the first attempt claim + reach the provider.
    await new Promise((resolve) => setImmediate(resolve));
    await expect(r.delivery.send(sendParams(key)))
      .rejects.toThrow(/dedupe claim in progress/);
    releaseSend();
    await expect(first).resolves.toMatchObject({ status: 'SENT' });
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.logs).toHaveLength(1);
  });

  it('deduped log() branch writes one row across redelivery', async () => {
    const r = rig();
    const params = {
      templateKey: 'booking.confirm', channel: 'EMAIL' as const,
      to: 'unconfigured', relatedType: 'Reservation', relatedId: 'res-1',
      dedupeKey: notificationDedupeKey('evt-1', 'booking.confirm', 'EMAIL'),
    };
    const first = await r.delivery.log(params, 'FAILED', null, '', 'no recipient');
    const second = await r.delivery.log(params, 'FAILED', null, '', 'no recipient');
    expect(r.logs).toHaveLength(1);
    expect(second.id).toBe(first.id);
  });

  it('outbox handler threads the event id: redelivery sends each channel once', async () => {
    const r = rig();
    const outbox = new NotificationsOutboxService(
      r.prisma as never, r.delivery,
    );
    const payload = {
      email: 'ada@example.com', phone: '+15551234567',
      guestName: 'Ada', code: 'EO-1', partySize: 2,
      startsAt: '2026-12-20T00:00:00.000Z', smsConsent: true,
    };
    await outbox.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res-1', payload, 'evt-1',
    );
    await outbox.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res-1', payload, 'evt-1',
    );
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.sms.send).toHaveBeenCalledTimes(1);
    expect(r.logs).toHaveLength(2);
    // A genuinely new event for the same reservation still notifies.
    await outbox.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res-1', payload, 'evt-2',
    );
    expect(r.email.send).toHaveBeenCalledTimes(2);
    expect(r.sms.send).toHaveBeenCalledTimes(2);
  });

  it('multi-channel partial failure: retry does not re-send the done channel', async () => {
    const r = rig();
    // Email succeeds + logs; SMS provider accepts but its log write
    // fails, so the handler throws and the event is redelivered.
    r.flags.failLogForChannel = 'SMS';
    const outbox = new NotificationsOutboxService(
      r.prisma as never, r.delivery,
    );
    const payload = {
      email: 'ada@example.com', phone: '+15551234567',
      guestName: 'Ada', code: 'EO-1', partySize: 2,
      startsAt: '2026-12-20T00:00:00.000Z', smsConsent: true,
    };
    await expect(outbox.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res-1', payload, 'evt-1',
    )).rejects.toThrow(/log insert failed/);
    await outbox.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res-1', payload, 'evt-1',
    );
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.sms.send).toHaveBeenCalledTimes(1);
  });
});
