/**
 * Round-41B: notifications flush DB-clock adoption + handler
 * timeout alignment.
 *
 * 1. flush-queued was the last job ignoring the tick's DB-anchored
 *    now (round 40C threaded the other 10): its claim-lease,
 *    quiet-hours, stale-reminder and retry decisions ran on the
 *    instance clock. The closure now forwards tickNow, and
 *    flushQueued reads an advancing anchored clock (anchor +
 *    elapsed) so claim tokens are stamped at claim time, not
 *    tick-start — a >10m flush previously claimed late rows with
 *    an already-expired lease token another flusher could steal.
 * 2. SMTP 3 attempts worst-case ~121s outlived the 30s outbox
 *    handler timeout (round 37C flag): the drainer abandoned the
 *    handler mid-send, marked the event for retry after the 1m
 *    backoff, and only round-40B dedupe (generic events) / the
 *    payment.succeeded CAS absorbed the duplicate. Now the
 *    handler path makes one SMTP attempt (transient failure
 *    logs a QUEUED retry row; flush re-sends with the full
 *    budget under its 10m lease) and notification handlers
 *    register a 120s timeout covering the worst invocation
 *    (2 emails + SMS + DB margin), inside the outbox deliver
 *    budget and the jobs tick budget.
 */
import {
  JOB_TIMEOUT_MS, TICK_BUDGET_MS,
} from '../../common/jobs/jobs.service';
import {
  OUTBOX_CLAIM_STALE_MS, OUTBOX_HANDLER_TIMEOUT_MS, OutboxService,
} from '../../common/outbox/outbox.service';
import {
  EMAIL_SEND_WORST_CASE_MS, EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS,
  EmailService,
} from '../../integrations/email/email.service';
import { SMS_SEND_WORST_CASE_MS } from '../../integrations/sms/sms.service';
import {
  DEDUPE_CLAIM_STALE_MS, FLUSH_CLAIM_LEASE_MS,
  NotificationsDeliveryService, parseClaimedAtMs,
  parseRetryNotBefore,
} from './notifications-delivery.service';
import {
  NOTIFICATION_HANDLER_TIMEOUT_MS, NotificationsService,
} from './notifications.facade';
import { EVENT_NOTIFICATIONS } from './notifications.types';

type Rec = Record<string, unknown>;

// ------------------------------------------------------------ flush rig
function flushRig(queued: Rec[], setting: Rec | null = null) {
  const updates: Rec[] = [];
  const prisma: Rec = {
    siteSetting: {
      findUnique: jest.fn(async () => (setting ? { value: setting } : null)),
    },
    notificationLog: {
      findMany: jest.fn(async (arg: Rec) => {
        const cursor = arg.cursor as Rec | undefined;
        if (!cursor) return queued.slice(0, 100);
        const start = queued.findIndex((q) => q.id === cursor.id) + 1;
        return queued.slice(start, start + 100);
      }),
      updateMany: jest.fn(async (arg: Rec) => {
        updates.push(arg);
        return { count: 1 };
      }),
      create: jest.fn(async ({ data }: { data: Rec }) => ({ id: 'log-1', ...data })),
    },
    consentRecord: { findFirst: jest.fn(async () => null) },
    customerProfile: { findUnique: jest.fn(async () => null) },
  };
  const email = {
    send: jest.fn(
      async (..._args: unknown[]) => ({ stubbed: false, providerRef: 'e1' }),
    ),
  };
  const sms = {
    send: jest.fn(async () => ({ stubbed: false, providerRef: 's1' })),
  };
  const delivery = new NotificationsDeliveryService(
    prisma as never, email as never, sms as never,
  );
  return { delivery, email, sms, updates };
}

const row = (over: Rec): Rec => ({
  id: 'q1', channel: 'EMAIL', templateKey: 'booking.confirm',
  toAddress: 'ada@example.com', subject: 's', body: 'b',
  status: 'QUEUED', error: 'Quiet hours:transactional',
  relatedType: null, relatedId: null, ...over,
});

describe('round41B flush DB-clock adoption', () => {
  it('the flush-queued job closure forwards the tick now verbatim', async () => {
    const register = jest.fn();
    const registerHandler = jest.fn();
    const service = new NotificationsService(
      {} as never, {} as never, {} as never,
      { registerHandler } as never, { register } as never,
    );
    const flushSpy = jest.spyOn(service, 'flushQueued')
      .mockResolvedValue({ sent: 0, skipped: 0 });
    service.onModuleInit();
    const job = register.mock.calls.find(
      (call) => call[0] === 'notifications.flush-queued',
    );
    expect(job).toBeDefined();
    const tickNow = new Date('2030-01-01T00:00:00Z');
    await (job![1] as (now: Date) => Promise<void>)(tickNow);
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy.mock.calls[0]![0]).toBe(tickNow);
  });

  it('claim lease is judged against the passed now, not the wall clock', async () => {
    // Anchor years ahead of the wall clock: a wall-clock flush
    // would see both claim tokens as future-dated and skip both.
    const now = new Date('2030-01-01T12:00:00Z');
    const fresh = flushRig([row({
      error: `claimed:${new Date(now.getTime() - 60_000).toISOString()}:a1::uuid-1`,
    })]);
    await expect(fresh.delivery.flushQueued(now))
      .resolves.toEqual({ sent: 0, skipped: 0 });
    expect(fresh.email.send).not.toHaveBeenCalled();

    const stale = flushRig([row({
      error: `claimed:${new Date(now.getTime() - 11 * 60_000).toISOString()}:a1::uuid-1`,
    })]);
    await expect(stale.delivery.flushQueued(now))
      .resolves.toEqual({ sent: 1, skipped: 0 });
    expect(stale.email.send).toHaveBeenCalledTimes(1);
    // Flush keeps the full SMTP attempt budget (no maxAttempts cap).
    expect(stale.email.send.mock.calls[0]![1]).toBeUndefined();
  });

  it('quiet hours are judged against the passed now', async () => {
    const setting = {
      quietHours: { startHour: 22, endHour: 8, timezone: 'UTC' },
    };
    const smsRow = row({ channel: 'SMS', toAddress: '+15551234567' });
    const night = flushRig([smsRow], setting);
    await expect(
      night.delivery.flushQueued(new Date('2030-06-01T23:00:00Z')),
    ).resolves.toEqual({ sent: 0, skipped: 0 });
    expect(night.sms.send).not.toHaveBeenCalled();

    const day = flushRig([smsRow], setting);
    await expect(
      day.delivery.flushQueued(new Date('2030-06-01T12:00:00Z')),
    ).resolves.toEqual({ sent: 1, skipped: 0 });
    expect(day.sms.send).toHaveBeenCalledTimes(1);
  });

  it('claim tokens and sentAt advance with elapsed time on the anchored clock', async () => {
    const anchor = new Date('2030-01-01T00:00:00Z');
    const rigged = flushRig([row({ id: 'q1' }), row({ id: 'q2' })]);
    let fakeNowMs = 1_000_000;
    const dateNow = jest.spyOn(Date, 'now')
      .mockImplementation(() => fakeNowMs);
    try {
      // First send takes 2 minutes (slow SMTP): the second row
      // must be claimed with a token stamped 2m after the anchor,
      // not with the tick-start snapshot. (Was 11m before round
      // 44B time-boxed flush starts to the job stage cap; a send
      // that slow now defers the next row to the next tick —
      // pinned in notifications-round44b.spec.ts.)
      rigged.email.send.mockImplementationOnce(async () => {
        fakeNowMs += 2 * 60_000;
        return { stubbed: false, providerRef: 'e1' };
      });
      await expect(rigged.delivery.flushQueued(anchor))
        .resolves.toEqual({ sent: 2, skipped: 0 });
    } finally {
      dateNow.mockRestore();
    }
    const claimTokens = rigged.updates
      .map((u) => (u.data as Rec).error)
      .filter((e): e is string =>
        typeof e === 'string' && e.startsWith('claimed:'));
    expect(claimTokens).toHaveLength(2);
    expect(parseClaimedAtMs(claimTokens[0]!)).toBe(anchor.getTime());
    expect(parseClaimedAtMs(claimTokens[1]!))
      .toBe(anchor.getTime() + 2 * 60_000);
    const sentAts = rigged.updates
      .map((u) => (u.data as Rec).sentAt)
      .filter((d): d is Date => d instanceof Date);
    expect(sentAts[0]!.getTime()).toBe(anchor.getTime() + 2 * 60_000);
  });

  it('retry scheduling is anchored to the passed now', async () => {
    const anchor = new Date('2030-01-01T12:00:00Z');
    const rigged = flushRig([row({})]);
    rigged.email.send.mockRejectedValueOnce(
      Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
    );
    await expect(rigged.delivery.flushQueued(anchor))
      .resolves.toEqual({ sent: 0, skipped: 0 });
    const marker = rigged.updates
      .map((u) => (u.data as Rec).error)
      .find((e): e is string =>
        typeof e === 'string' && e.startsWith('retry:'));
    expect(marker).toBeDefined();
    // First retry backoff is 1m from the (anchored) failure time.
    const notBefore = parseRetryNotBefore(marker!);
    expect(notBefore).toBeGreaterThanOrEqual(anchor.getTime() + 60_000);
    expect(notBefore).toBeLessThan(anchor.getTime() + 65_000);
  });
});

// ------------------------------------------------------- timeout alignment
describe('round41B handler timeout alignment', () => {
  it('provider worst cases and the notification timeout are pinned', () => {
    expect(EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS).toBe(40_000);
    expect(EMAIL_SEND_WORST_CASE_MS).toBe(121_250);
    expect(SMS_SEND_WORST_CASE_MS).toBe(10_000);
    // The old misalignment, stated: full SMTP retries and even a
    // two-message single-attempt invocation outlived 30s.
    expect(EMAIL_SEND_WORST_CASE_MS).toBeGreaterThan(OUTBOX_HANDLER_TIMEOUT_MS);
    expect(2 * EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS)
      .toBeGreaterThan(OUTBOX_HANDLER_TIMEOUT_MS);
    // Max sends per invocation: generic events are email+SMS at
    // most; the two-email special cases (contact, payment
    // succeeded) are covered by the 2x email term.
    for (const mapping of Object.values(EVENT_NOTIFICATIONS)) {
      expect(mapping.channels.length).toBeLessThanOrEqual(2);
    }
    expect(NOTIFICATION_HANDLER_TIMEOUT_MS).toBe(120_000);
    expect(NOTIFICATION_HANDLER_TIMEOUT_MS).toBeGreaterThanOrEqual(
      2 * EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS + SMS_SEND_WORST_CASE_MS,
    );
    // Inside the outbox deliver budget (claim stale - 1m) so a
    // handler can never be reclaimed mid-send, and the outbox
    // stage cap + one handler overshoot stays inside the tick.
    expect(NOTIFICATION_HANDLER_TIMEOUT_MS)
      .toBeLessThan(OUTBOX_CLAIM_STALE_MS - 60_000);
    expect(JOB_TIMEOUT_MS + NOTIFICATION_HANDLER_TIMEOUT_MS)
      .toBeLessThanOrEqual(TICK_BUDGET_MS);
    // Dedupe in-progress claims outlive the handler timeout, so a
    // trickling-SMTP redelivery is absorbed, not reclaimed; the
    // flush lease outlives the full 3-attempt SMTP budget.
    expect(DEDUPE_CLAIM_STALE_MS)
      .toBeGreaterThan(NOTIFICATION_HANDLER_TIMEOUT_MS);
    expect(FLUSH_CLAIM_LEASE_MS).toBeGreaterThan(EMAIL_SEND_WORST_CASE_MS);
  });

  it('every notification handler registers the aligned timeout', () => {
    const registerHandler = jest.fn();
    const service = new NotificationsService(
      {} as never, {} as never, {} as never,
      { registerHandler } as never, { register: jest.fn() } as never,
    );
    service.onModuleInit();
    // EVENT_NOTIFICATIONS + payment.succeeded + order.status_changed.
    expect(registerHandler.mock.calls).toHaveLength(
      Object.keys(EVENT_NOTIFICATIONS).length + 2,
    );
    for (const call of registerHandler.mock.calls) {
      expect(call[2]).toEqual({
        timeoutMs: NOTIFICATION_HANDLER_TIMEOUT_MS,
      });
    }
  });

  it('handler-path send makes one SMTP attempt and queues transient failures for flush', async () => {
    const logs: Rec[] = [];
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      notificationTemplate: { findUnique: jest.fn(async () => null) },
      consentRecord: { findFirst: jest.fn(async () => null) },
      customerProfile: { findUnique: jest.fn(async () => null) },
      notificationLog: {
        create: jest.fn(async ({ data }: { data: Rec }) => {
          logs.push(data);
          return { id: 'log-1', ...data };
        }),
      },
    };
    const email = {
      send: jest.fn(async (..._args: unknown[]) => {
        throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
      }),
    };
    const delivery = new NotificationsDeliveryService(
      prisma as never, email as never, { send: jest.fn() } as never,
    );
    const result = await delivery.send({
      templateKey: 'booking.confirm', channel: 'EMAIL',
      to: 'ada@example.com',
      variables: { name: 'Ada', code: 'EO-1', guests: 2, date: '2030-01-02', time: '19:00' },
    });
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0]![1]).toEqual({ maxAttempts: 1 });
    // Transient failure is not lost: QUEUED retry row for flush.
    expect(result.status).toBe('QUEUED');
    expect(logs[0]!.status).toBe('QUEUED');
    expect(String(logs[0]!.error)).toMatch(/^retry:1:/);
  });

  it('EmailService honours and clamps maxAttempts', async () => {
    const config = {
      get: (key: string) => ({
        SMTP_HOST: 'smtp.example.com', SMTP_PORT: 587,
        SMTP_SECURE: false, MAIL_FROM: 'no-reply@example.com',
        NODE_ENV: 'production',
      })[key],
    };
    const service = new EmailService(config as never);
    const sendMail = jest.fn(async () => {
      throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    });
    (service as unknown as Rec).transporter = { sendMail };
    const message = { to: 'ada@example.com', subject: 's', text: 'b' };

    await expect(service.send(message, { maxAttempts: 1 }))
      .rejects.toThrow('reset');
    expect(sendMail).toHaveBeenCalledTimes(1);

    sendMail.mockClear();
    await expect(service.send(message, { maxAttempts: 0 }))
      .rejects.toThrow('reset');
    expect(sendMail).toHaveBeenCalledTimes(1);

    // Default (and over-ceiling requests) keep 3 attempts.
    jest.useFakeTimers();
    try {
      sendMail.mockClear();
      const pending = service.send(message, { maxAttempts: 99 });
      const assertion = expect(pending).rejects.toThrow('reset');
      await jest.advanceTimersByTimeAsync(2_000);
      await assertion;
      expect(sendMail).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('outbox per-handler timeout overrides the default; malformed falls back', async () => {
    const drainWith = async (opts?: { timeoutMs?: number }) => {
      const dbNow = new Date();
      const tx: Rec = {
        $queryRaw: jest.fn(async () => [{ id: 'e1', dbNow }]),
        outboxEvent: {
          updateMany: jest.fn(async () => ({ count: 1 })),
          findMany: jest.fn(async () => [{
            id: 'e1', eventType: 'x.y', aggregateType: 'A',
            aggregateId: 'a1', payload: {}, attempts: 0,
            updatedAt: dbNow,
          }]),
        },
      };
      const service = new OutboxService({
        $transaction: jest.fn(
          async (cb: (t: unknown) => unknown) => cb(tx),
        ),
        outboxEvent: { updateMany: jest.fn(async () => ({ count: 1 })) },
      } as never);
      (service as unknown as Rec).handlerTimeoutMs = 20;
      service.registerHandler('x.y', async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      }, opts);
      return service.drain(1);
    };
    // 60ms handler, 20ms default: abandoned without an override...
    await expect(drainWith()).resolves.toEqual(
      { sent: 0, failed: 1, dead: 0 },
    );
    // ...completes with an explicit per-handler timeout...
    await expect(drainWith({ timeoutMs: 500 })).resolves.toEqual(
      { sent: 1, failed: 0, dead: 0 },
    );
    // ...and a malformed timeout cannot disable the bound.
    await expect(drainWith({ timeoutMs: Number.NaN })).resolves.toEqual(
      { sent: 0, failed: 1, dead: 0 },
    );
  });
});
