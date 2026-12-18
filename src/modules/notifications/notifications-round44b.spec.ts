/**
 * Round 44B: notifications flush-queued job time-box + admin
 * synchronous-send cap.
 *
 * flushQueued processed up to 100 claimed rows sequentially at
 * the full provider budget (email ~121s worst case, SMS 10s),
 * outliving the 5m job stage cap and monopolising the tick
 * (the residual round 43C left in notifications). A row is now
 * claimed only inside its channel's send budget
 * (JOB_TIMEOUT_MS - channel worst case - DB margin), keeping
 * the full attempt budget per send — flush is the durable
 * retry the handler path defers to — and rows past the budget
 * are left completely untouched (QUEUED, retry stamp and
 * claim state preserved) for the next tick. Per-channel
 * budgets: an SMS row may start long after the email budget
 * is spent and still finish inside the cap.
 *
 * Admin retryFailedLog emailed inline at the full budget
 * (~121s), outliving the default 60s REQUEST_TIMEOUT_MS. It
 * is now single-attempt (~40s) with a transient failure
 * queued for flush (round 43C admin gift-card precedent).
 * testSend already went through the single-attempt
 * delivery.send path; pinned here so it stays that way.
 */
import { Logger } from '@nestjs/common';
import {
  JOB_TIMEOUT_MS, TICK_BUDGET_MS,
} from '../../common/jobs/jobs.service';
import {
  EMAIL_SEND_WORST_CASE_MS, EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS,
} from '../../integrations/email/email.service';
import { SMS_SEND_WORST_CASE_MS } from '../../integrations/sms/sms.service';
import { NotificationsAdminService } from './notifications-admin.service';
import {
  FLUSH_EMAIL_SEND_BUDGET_MS, FLUSH_JOB_DB_MARGIN_MS,
  FLUSH_SMS_SEND_BUDGET_MS, NotificationsDeliveryService,
  flushSendBudgetMs, parseRetryNotBefore,
} from './notifications-delivery.service';

type Rec = Record<string, unknown>;

/** REQUEST_TIMEOUT_MS default (src/config/env.schema.ts). */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const ANCHOR = new Date('2030-01-01T12:00:00Z');

describe('round44B flush budget arithmetic', () => {
  it('worst-case run fits exactly inside the stage cap, per channel', () => {
    expect(FLUSH_EMAIL_SEND_BUDGET_MS).toBe(148_750);
    expect(FLUSH_SMS_SEND_BUDGET_MS).toBe(260_000);
    expect(FLUSH_EMAIL_SEND_BUDGET_MS).toBe(
      JOB_TIMEOUT_MS - EMAIL_SEND_WORST_CASE_MS - FLUSH_JOB_DB_MARGIN_MS,
    );
    expect(FLUSH_SMS_SEND_BUDGET_MS).toBe(
      JOB_TIMEOUT_MS - SMS_SEND_WORST_CASE_MS - FLUSH_JOB_DB_MARGIN_MS,
    );
    // A row starting just inside its budget, taking a
    // full-budget worst case, plus DB margin, ends at the cap.
    expect(
      FLUSH_EMAIL_SEND_BUDGET_MS
      + EMAIL_SEND_WORST_CASE_MS
      + FLUSH_JOB_DB_MARGIN_MS,
    ).toBe(JOB_TIMEOUT_MS);
    expect(
      FLUSH_SMS_SEND_BUDGET_MS
      + SMS_SEND_WORST_CASE_MS
      + FLUSH_JOB_DB_MARGIN_MS,
    ).toBe(JOB_TIMEOUT_MS);
    expect(JOB_TIMEOUT_MS).toBeLessThan(TICK_BUDGET_MS);
    expect(flushSendBudgetMs('EMAIL')).toBe(FLUSH_EMAIL_SEND_BUDGET_MS);
    expect(flushSendBudgetMs('SMS')).toBe(FLUSH_SMS_SEND_BUDGET_MS);
  });

  it('full attempt budget per send is affordable; SMS window is wider', () => {
    // Both budgets are positive, so a first row can always
    // start; a second worst-case email still starts inside
    // its window and finishes inside the cap, a third cannot
    // start. Hence no maxAttempts cut in flush.
    expect(FLUSH_EMAIL_SEND_BUDGET_MS).toBeGreaterThan(0);
    expect(EMAIL_SEND_WORST_CASE_MS)
      .toBeLessThan(FLUSH_EMAIL_SEND_BUDGET_MS);
    expect(
      2 * EMAIL_SEND_WORST_CASE_MS + FLUSH_JOB_DB_MARGIN_MS,
    ).toBeLessThanOrEqual(JOB_TIMEOUT_MS);
    expect(2 * EMAIL_SEND_WORST_CASE_MS)
      .toBeGreaterThanOrEqual(FLUSH_EMAIL_SEND_BUDGET_MS);
    // Per-channel justification: budgeting SMS against the
    // email worst case would defer SMS rows ~111s early.
    expect(FLUSH_SMS_SEND_BUDGET_MS - FLUSH_EMAIL_SEND_BUDGET_MS)
      .toBe(EMAIL_SEND_WORST_CASE_MS - SMS_SEND_WORST_CASE_MS);
  });

  it('admin single attempt fits the default request timeout', () => {
    expect(EMAIL_SEND_WORST_CASE_MS)
      .toBeGreaterThan(DEFAULT_REQUEST_TIMEOUT_MS);
    expect(EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS)
      .toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MS);
    expect(SMS_SEND_WORST_CASE_MS)
      .toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MS);
  });
});

// ------------------------------------------------------------ flush rig
function flushRig(queued: Rec[]) {
  const updates: Rec[] = [];
  const setting = { quietHours: { startHour: 22, endHour: 8, timezone: 'UTC' } };
  const prisma: Rec = {
    siteSetting: {
      findUnique: jest.fn(async () => ({ value: setting })),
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
    send: jest.fn(
      async (..._args: unknown[]) => ({ stubbed: false, providerRef: 's1' }),
    ),
  };
  const delivery = new NotificationsDeliveryService(
    prisma as never, email as never, sms as never,
  );
  const updatedIds = (): unknown[] =>
    updates.map((u) => (u.where as Rec).id);
  return { delivery, email, sms, updates, updatedIds };
}

const row = (over: Rec): Rec => ({
  id: 'q1', channel: 'EMAIL', templateKey: 'booking.confirm',
  toAddress: 'ada@example.com', subject: 's', body: 'b',
  status: 'QUEUED', error: 'Quiet hours:transactional',
  relatedType: null, relatedId: null, ...over,
});

/**
 * Run `fn` with Date.now() frozen except that each provider
 * send advances it by the given step, simulating slow sends
 * without real waiting. The flush anchor stays ANCHOR.
 */
async function withSlowSends(
  rig: ReturnType<typeof flushRig>,
  steps: { emailMs?: number; smsMs?: number },
  fn: () => Promise<void>,
): Promise<void> {
  let fakeNowMs = 1_000_000;
  const dateNow = jest.spyOn(Date, 'now')
    .mockImplementation(() => fakeNowMs);
  if (steps.emailMs !== undefined) {
    rig.email.send.mockImplementation(async () => {
      fakeNowMs += steps.emailMs!;
      return { stubbed: false, providerRef: 'e1' };
    });
  }
  if (steps.smsMs !== undefined) {
    rig.sms.send.mockImplementation(async () => {
      fakeNowMs += steps.smsMs!;
      return { stubbed: false, providerRef: 's1' };
    });
  }
  try {
    await fn();
  } finally {
    dateNow.mockRestore();
  }
}

describe('round44B flush deferral behaviour', () => {
  it('slow email sends defer past the budget; deferred row untouched', async () => {
    const notBefore = ANCHOR.getTime() - 1_000;
    const deferredRow = row({
      id: 'q3',
      // Due retry row: deferral must not rewrite its stamp,
      // attempts or claim state.
      error: `retry:2::${notBefore}:reset`,
    });
    const rig = flushRig([row({ id: 'q1' }), row({ id: 'q2' }), deferredRow]);
    const warn = jest.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      // Worst-case sends: starts at 0s and ~121s are inside
      // the ~149s email budget; the third would start at
      // ~243s, past it.
      await withSlowSends(rig, { emailMs: EMAIL_SEND_WORST_CASE_MS }, async () => {
        await expect(rig.delivery.flushQueued(ANCHOR))
          .resolves.toEqual({ sent: 2, skipped: 0 });
      });
    } finally {
      const deferredLog = warn.mock.calls
        .map((call) => call[0] as Rec)
        .find((arg) => arg?.event === 'notifications.flush_budget_deferred');
      warn.mockRestore();
      expect(deferredLog).toMatchObject({ deferred: 1, scanStopped: false });
    }
    expect(rig.email.send).toHaveBeenCalledTimes(2);
    // Flush keeps the full SMTP attempt budget (no cap).
    expect(rig.email.send.mock.calls[0]![1]).toBeUndefined();
    // Deferred row: never claimed, never written — status,
    // retry stamp and attempts exactly as found.
    expect(rig.updatedIds()).not.toContain('q3');
    expect(deferredRow.status).toBe('QUEUED');
    expect(parseRetryNotBefore(deferredRow.error as string))
      .toBe(notBefore);
    // Next tick it is eligible immediately and sends.
    const nextTick = flushRig([deferredRow]);
    await expect(nextTick.delivery.flushQueued(ANCHOR))
      .resolves.toEqual({ sent: 1, skipped: 0 });
    expect(nextTick.email.send).toHaveBeenCalledTimes(1);
  });

  it('fast sends are not deferred: whole window drains, no warn', async () => {
    const rig = flushRig(
      [1, 2, 3, 4, 5].map((n) => row({ id: `q${n}` })),
    );
    const warn = jest.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      await withSlowSends(rig, { emailMs: 1_000 }, async () => {
        await expect(rig.delivery.flushQueued(ANCHOR))
          .resolves.toEqual({ sent: 5, skipped: 0 });
      });
      expect(warn.mock.calls
        .map((call) => call[0] as Rec)
        .filter((arg) => arg?.event === 'notifications.flush_budget_deferred'))
        .toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
    expect(rig.email.send).toHaveBeenCalledTimes(5);
  });

  it('per-channel: SMS rows still start after the email budget is spent', async () => {
    const rig = flushRig([
      row({ id: 'q1' }),
      row({ id: 'q2' }),
      row({ id: 'q3', channel: 'SMS', toAddress: '+15551234567' }),
      row({ id: 'q4', channel: 'SMS', toAddress: '+15551234567' }),
      row({ id: 'q5' }),
    ]);
    const warn = jest.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      // q1 email takes 200s: past the ~149s email budget (q2,
      // q5 defer untouched) but inside the 260s SMS budget,
      // so q3/q4 still send this tick.
      await withSlowSends(
        rig, { emailMs: 200_000, smsMs: SMS_SEND_WORST_CASE_MS },
        async () => {
          await expect(rig.delivery.flushQueued(ANCHOR))
            .resolves.toEqual({ sent: 3, skipped: 0 });
        },
      );
      const deferredLog = warn.mock.calls
        .map((call) => call[0] as Rec)
        .find((arg) => arg?.event === 'notifications.flush_budget_deferred');
      expect(deferredLog).toMatchObject({ deferred: 2, scanStopped: false });
    } finally {
      warn.mockRestore();
    }
    expect(rig.email.send).toHaveBeenCalledTimes(1);
    expect(rig.sms.send).toHaveBeenCalledTimes(2);
    expect(rig.updatedIds()).not.toContain('q2');
    expect(rig.updatedIds()).not.toContain('q5');
  });

  it('scan stops once even the SMS budget is spent', async () => {
    const rig = flushRig(
      [1, 2, 3, 4, 5].map((n) => row({
        id: `q${n}`, channel: 'SMS', toAddress: '+15551234567',
      })),
    );
    const warn = jest.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      // Pathological 100s sends (past the 10s SMS worst case,
      // e.g. a hung consent lookup): starts at 0/100/200s are
      // inside the 260s SMS budget; at 300s nothing can start
      // and the scan stops instead of paging the whole queue.
      await withSlowSends(rig, { smsMs: 100_000 }, async () => {
        await expect(rig.delivery.flushQueued(ANCHOR))
          .resolves.toEqual({ sent: 3, skipped: 0 });
      });
      const deferredLog = warn.mock.calls
        .map((call) => call[0] as Rec)
        .find((arg) => arg?.event === 'notifications.flush_budget_deferred');
      expect(deferredLog).toMatchObject({ deferred: 1, scanStopped: true });
    } finally {
      warn.mockRestore();
    }
    expect(rig.sms.send).toHaveBeenCalledTimes(3);
    expect(rig.updatedIds()).not.toContain('q4');
    expect(rig.updatedIds()).not.toContain('q5');
  });
});

// ------------------------------------------------------------ admin rig
function adminRig(entry: Rec) {
  const updates: Rec[] = [];
  const prisma: Rec = {
    siteSetting: { findUnique: jest.fn(async () => null) },
    notificationTemplate: { findUnique: jest.fn(async () => null) },
    notificationLog: {
      findUnique: jest.fn(async () => entry),
      updateMany: jest.fn(async (arg: Rec) => {
        updates.push(arg);
        return { count: 1 };
      }),
      create: jest.fn(async ({ data }: { data: Rec }) => ({ id: 'log-9', ...data })),
    },
    consentRecord: { findFirst: jest.fn(async () => null) },
    customerProfile: { findUnique: jest.fn(async () => null) },
    auditLog: { create: jest.fn(async () => ({})) },
    user: { findFirst: jest.fn(async () => ({ id: 'staff-1' })) },
  };
  const email = {
    send: jest.fn(
      async (..._args: unknown[]) => ({ stubbed: false, providerRef: 'e1' }),
    ),
  };
  const sms = {
    send: jest.fn(
      async (..._args: unknown[]) => ({ stubbed: false, providerRef: 's1' }),
    ),
  };
  const delivery = new NotificationsDeliveryService(
    prisma as never, email as never, sms as never,
  );
  const admin = new NotificationsAdminService(
    prisma as never, email as never, sms as never, delivery,
    { log: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
  );
  return { admin, email, sms, updates };
}

const failedRow = (over: Rec = {}): Rec => ({
  id: 'log-1', status: 'FAILED', channel: 'EMAIL',
  templateKey: 'booking.confirm', toAddress: 'ada@example.com',
  subject: 'Confirmed', body: 'See you soon', error: 'smtp down',
  relatedType: null, relatedId: null, ...over,
});

describe('round44B admin synchronous send cap', () => {
  it('retryFailedLog is single-attempt and marks SENT', async () => {
    const rig = adminRig(failedRow());
    await expect(rig.admin.retryFailedLog('log-1', 'admin-1'))
      .resolves.toEqual({ id: 'log-1', status: 'SENT' });
    expect(rig.email.send).toHaveBeenCalledTimes(1);
    expect(rig.email.send.mock.calls[0]![1]).toEqual({ maxAttempts: 1 });
  });

  it('transient retry failure queues for flush instead of parking FAILED', async () => {
    const rig = adminRig(failedRow());
    rig.email.send.mockRejectedValueOnce(
      Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
    );
    await expect(rig.admin.retryFailedLog('log-1', 'admin-1'))
      .resolves.toEqual({ id: 'log-1', status: 'QUEUED' });
    const final = rig.updates[rig.updates.length - 1]!.data as Rec;
    expect(final.status).toBe('QUEUED');
    // Retry marker with backoff: flush re-sends at full budget.
    expect(String(final.error)).toMatch(/^retry:1::\d{10,}:/);
    expect(parseRetryNotBefore(final.error as string))
      .toBeGreaterThan(Date.now());
    expect(final.sentAt).toBeNull();
  });

  it('definitive retry failure stays FAILED', async () => {
    const rig = adminRig(failedRow());
    rig.email.send.mockRejectedValueOnce(new Error('550 rejected'));
    await expect(rig.admin.retryFailedLog('log-1', 'admin-1'))
      .resolves.toEqual({ id: 'log-1', status: 'FAILED' });
    const final = rig.updates[rig.updates.length - 1]!.data as Rec;
    expect(final).toMatchObject({ status: 'FAILED', error: '550 rejected' });
  });

  it('testSend stays on the single-attempt delivery path', async () => {
    const rig = adminRig(failedRow());
    const result = await rig.admin.testSend(
      {
        templateKey: 'booking.confirm', channel: 'EMAIL',
        to: 'staff@example.com',
        variables: { name: 'Ada', code: 'EO-1', guests: 2, date: '2030-01-02', time: '19:00' },
      } as never,
      'admin-1',
    );
    expect(result.status).toBe('SENT');
    expect(rig.email.send).toHaveBeenCalledTimes(1);
    expect(rig.email.send.mock.calls[0]![1]).toEqual({ maxAttempts: 1 });
  });
});
