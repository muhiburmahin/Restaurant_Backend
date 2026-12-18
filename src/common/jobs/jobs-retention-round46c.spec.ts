/**
 * Round-46C retention audit regressions.
 *
 * cleanupExpired gained bounded retention for the four clear
 * unbounded-operational tables: terminal NotificationLog rows,
 * terminal file-less ExportJob rows, EXPIRED/REVOKED Invitations,
 * and accepted legacy StaffInvites — all at 90d, the dedupe-proof
 * TTL precedent, so every window outlives its consumers' lookbacks
 * (dedupe claims, payment.alert body dedupe, refund reconciliation
 * 30d + 24h alert throttle, export file expiry 7d, outbox SENT
 * 30d). Rows a consumer can still act on (QUEUED/FAILED logs,
 * export rows still pointing at a file, PENDING/ACCEPTED invites)
 * are excluded by status/state, not just age — pinned below
 * against an in-memory fake that evaluates the where clauses.
 * StripeEvent / outbox DEAD_LETTER / AuditLog / UploadAsset /
 * ConsentRecord retention stays an owner decision (documented in
 * jobs.service.ts); nothing here deletes them.
 */
import {
  EXPORT_JOB_RETENTION_MS,
  INVITATION_RETENTION_MS,
  JobsService,
  NOTIFICATION_LOG_RETENTION_MS,
  OUTBOX_SENT_RETENTION_MS,
  STAFF_INVITE_RETENTION_MS,
} from './jobs.service';
import { DEDUPE_TTL_MS } from '../../modules/notifications/notifications-delivery.service';
import {
  RECONCILE_ALERT_THROTTLE_MS,
  RECONCILE_PAYMENT_WINDOW_MS,
} from '../../modules/payments/payments-reconciliation';
import { EXPORT_EXPIRY_DAYS } from '../../modules/exports/exports.service';

type Rec = Record<string, unknown>;
type Row = { id: string } & Rec;

const MODELS = [
  'passwordResetToken',
  'emailVerificationToken',
  'idempotencyRecord',
  'authSession',
  'exportJob',
  'codeVerificationAttempt',
  'refreshToken',
  'invitation',
  'staffInvite',
  'outboxEvent',
  'notificationLog',
] as const;

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-18T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

/** Evaluate the where shapes cleanup uses (see round-38B spec). */
function matches(row: Row, where: Rec): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') {
      return (cond as Rec[]).some((sub) => matches(row, sub));
    }
    const value = row[key];
    if (cond === null) return value === null || value === undefined;
    if (typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Rec;
      if (Array.isArray(c.in)) return c.in.includes(value);
      if ('not' in c) {
        return c.not === null
          ? value !== null && value !== undefined
          : value !== c.not;
      }
      if (c.lt instanceof Date) {
        return value instanceof Date && value.getTime() < c.lt.getTime();
      }
      if (c.lte instanceof Date) {
        return value instanceof Date && value.getTime() <= c.lte.getTime();
      }
      throw new Error(`unsupported condition ${JSON.stringify(c)}`);
    }
    return value === cond;
  });
}

function rig(seed: Partial<Record<(typeof MODELS)[number], Row[]>> = {}) {
  const store = new Map<string, Row[]>();
  const prisma: Rec = {
    $transaction: jest.fn(async (arg: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      return (arg as (tx: Rec) => Promise<void>)({
        $queryRaw: async () => [{ locked: true }],
      });
    }),
  };
  for (const model of MODELS) {
    store.set(model, [...(seed[model] ?? [])]);
    prisma[model] = {
      findMany: jest.fn(async (arg: Rec) => {
        const rows = store
          .get(model)!
          .filter((row) => matches(row, arg.where as Rec));
        const orderBy = arg.orderBy as Rec | undefined;
        if (orderBy) {
          const [field, dir] = Object.entries(orderBy)[0] as [string, unknown];
          rows.sort((a, b) => {
            const av = (a[field] as Date).getTime();
            const bv = (b[field] as Date).getTime();
            return dir === 'desc' ? bv - av : av - bv;
          });
        }
        return rows
          .slice(0, arg.take as number)
          .map((row) => ({ id: row.id }));
      }),
      deleteMany: jest.fn(async (arg: Rec) => {
        const rows = store.get(model)!;
        const kept = rows.filter((row) => !matches(row, arg.where as Rec));
        store.set(model, kept);
        return { count: rows.length - kept.length };
      }),
      updateMany: jest.fn(async (arg: Rec) => {
        let count = 0;
        for (const row of store.get(model)!) {
          if (matches(row, arg.where as Rec)) {
            Object.assign(row, arg.data as Rec);
            count++;
          }
        }
        return { count };
      }),
    };
  }
  const jobs = new JobsService(
    { get: jest.fn(() => true) } as never,
    prisma as never,
    { drain: jest.fn(async () => ({ sent: 0, failed: 0, dead: 0 })) } as never,
  );
  const logger = (
    jobs as unknown as {
      logger: { log: jest.Mock; warn: jest.Mock; error: jest.Mock };
    }
  ).logger;
  const log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const error = jest
    .spyOn(logger, 'error')
    .mockImplementation(() => undefined);
  return { jobs, prisma, store, log, warn, error };
}

function cleanup(
  jobs: JobsService,
  deadlineMs = Date.now() + 60_000,
): Promise<void> {
  return (
    jobs as unknown as {
      cleanupExpired: (n: Date, d: number) => Promise<void>;
    }
  ).cleanupExpired(NOW, deadlineMs);
}

const ids = (store: Map<string, Row[]>, model: string) =>
  store.get(model)!.map((row) => row.id);

describe('round46C retention windows vs consumer lookbacks', () => {
  it('every new window is 90d and outlives its consumers', () => {
    for (const window of [
      NOTIFICATION_LOG_RETENTION_MS,
      EXPORT_JOB_RETENTION_MS,
      INVITATION_RETENTION_MS,
      STAFF_INVITE_RETENTION_MS,
    ]) {
      expect(window).toBe(90 * DAY);
      // Dedupe claims / payment.alert log-body dedupe horizon.
      expect(window).toBeGreaterThanOrEqual(DEDUPE_TTL_MS);
      // Refund reconciliation lookback + its audit-log alert throttle.
      expect(window).toBeGreaterThan(
        RECONCILE_PAYMENT_WINDOW_MS + RECONCILE_ALERT_THROTTLE_MS,
      );
      // Outbox SENT correlation window and export file expiry.
      expect(window).toBeGreaterThan(OUTBOX_SENT_RETENTION_MS);
      expect(window).toBeGreaterThan(EXPORT_EXPIRY_DAYS * DAY);
    }
  });
});

describe('round46C notificationLog retention', () => {
  it('purges terminal rows past 90d; QUEUED/FAILED and in-window rows survive', async () => {
    const { jobs, store, log } = rig({
      notificationLog: [
        { id: 'sent-old', status: 'SENT', createdAt: daysAgo(91) },
        { id: 'stubbed-old', status: 'STUBBED', createdAt: daysAgo(120) },
        { id: 'skipped-old', status: 'SKIPPED_NO_CONSENT', createdAt: daysAgo(91) },
        // Boundary: exactly at the cutoff is not yet eligible (lt).
        { id: 'sent-boundary', status: 'SENT', createdAt: daysAgo(90) },
        { id: 'sent-recent', status: 'SENT', createdAt: daysAgo(89) },
        // Claim lease / retry markers live in QUEUED; FAILED is
        // admin-retryable diagnostics. Age never deletes either.
        { id: 'queued-ancient', status: 'QUEUED', createdAt: daysAgo(365) },
        { id: 'failed-ancient', status: 'FAILED', createdAt: daysAgo(365) },
      ],
    });
    await cleanup(jobs);
    expect(ids(store, 'notificationLog').sort()).toEqual([
      'failed-ancient',
      'queued-ancient',
      'sent-boundary',
      'sent-recent',
    ]);
    // Applied retention is logged with its count.
    expect(JSON.stringify(log.mock.calls)).toContain('jobs.cleanup_table');
    expect(JSON.stringify(log.mock.calls)).toContain('notificationLog');
  });
});

describe('round46C exportJob row retention', () => {
  it('purges old EXPIRED/FAILED rows only once fileUrl is null', async () => {
    const { jobs, store } = rig({
      exportJob: [
        { id: 'expired-old', status: 'EXPIRED', fileUrl: null, createdAt: daysAgo(91), expiresAt: daysAgo(84) },
        { id: 'failed-old', status: 'FAILED', fileUrl: null, createdAt: daysAgo(91), expiresAt: null },
        // Still points at a PII file: exports.purge-expired needs
        // the pointer; deleting the row would orphan the file.
        { id: 'expired-with-file', status: 'EXPIRED', fileUrl: '/exports/a.csv', createdAt: daysAgo(365), expiresAt: daysAgo(358) },
        { id: 'failed-with-file', status: 'FAILED', fileUrl: '/exports/b.csv', createdAt: daysAgo(365), expiresAt: null },
        { id: 'expired-recent', status: 'EXPIRED', fileUrl: null, createdAt: daysAgo(30), expiresAt: daysAgo(23) },
        // Live rows are never retention candidates.
        { id: 'running-old', status: 'RUNNING', fileUrl: null, createdAt: daysAgo(91), expiresAt: null },
      ],
    });
    await cleanup(jobs);
    // running-old: flipped to FAILED by the stale-running task
    // earlier in this same cleanup, then retention-eligible
    // (91d old, file-less) and deleted in the same pass.
    const remaining = ids(store, 'exportJob');
    expect(remaining).not.toContain('expired-old');
    expect(remaining).not.toContain('failed-old');
    expect(remaining.sort()).toEqual([
      'expired-recent',
      'expired-with-file',
      'failed-with-file',
    ]);
  });
});

describe('round46C invitation + staffInvite retention', () => {
  it('purges EXPIRED/REVOKED invitations 90d past last transition; PENDING/ACCEPTED survive', async () => {
    const { jobs, store } = rig({
      invitation: [
        { id: 'expired-old', status: 'EXPIRED', expiresAt: daysAgo(100), updatedAt: daysAgo(91) },
        { id: 'revoked-old', status: 'REVOKED', expiresAt: daysAgo(10), updatedAt: daysAgo(91) },
        { id: 'expired-recent', status: 'EXPIRED', expiresAt: daysAgo(20), updatedAt: daysAgo(20) },
        { id: 'accepted-ancient', status: 'ACCEPTED', expiresAt: daysAgo(365), updatedAt: daysAgo(365) },
        { id: 'pending-live', status: 'PENDING', expiresAt: daysAgo(-7), updatedAt: daysAgo(1) },
      ],
    });
    await cleanup(jobs);
    expect(ids(store, 'invitation').sort()).toEqual([
      'accepted-ancient',
      'expired-recent',
      'pending-live',
    ]);
  });

  it('purges accepted legacy staff invites 90d past expiry only', async () => {
    const { jobs, store } = rig({
      staffInvite: [
        { id: 'accepted-old', acceptedAt: daysAgo(120), expiresAt: daysAgo(91) },
        { id: 'accepted-recent-expiry', acceptedAt: daysAgo(100), expiresAt: daysAgo(30) },
        { id: 'accepted-unexpired', acceptedAt: daysAgo(1), expiresAt: daysAgo(-6) },
      ],
    });
    await cleanup(jobs);
    expect(ids(store, 'staffInvite').sort()).toEqual([
      'accepted-recent-expiry',
      'accepted-unexpired',
    ]);
  });
});

describe('round46C batching, deadline, isolation for new tables', () => {
  it('drains oldest-first within the per-tick cap and logs the cap', async () => {
    const { jobs, store, warn } = rig({
      notificationLog: [200, 150, 120, 100, 95].map((age, i) => ({
        id: `log-${i}-age${age}`,
        status: 'SENT',
        createdAt: daysAgo(age),
      })),
    });
    const j = jobs as unknown as Rec;
    j.cleanupBatchSize = 2;
    j.cleanupMaxBatchesPerTable = 2;
    await cleanup(jobs);
    // 2 batches x 2 = 4 oldest gone; the youngest eligible remains.
    expect(ids(store, 'notificationLog')).toEqual(['log-4-age95']);
    expect(JSON.stringify(warn.mock.calls)).toContain('jobs.cleanup_capped');
    await cleanup(jobs);
    expect(ids(store, 'notificationLog')).toEqual([]);
  });

  it('deadline already passed deletes nothing', async () => {
    const { jobs, store, warn } = rig({
      notificationLog: [
        { id: 'sent-old', status: 'SENT', createdAt: daysAgo(91) },
      ],
    });
    await cleanup(jobs, Date.now() - 1);
    expect(ids(store, 'notificationLog')).toEqual(['sent-old']);
    expect(JSON.stringify(warn.mock.calls)).toContain(
      'jobs.cleanup_deadline',
    );
  });

  it('one new table throwing does not block the others', async () => {
    const { jobs, prisma, store, error } = rig({
      notificationLog: [
        { id: 'sent-old', status: 'SENT', createdAt: daysAgo(91) },
      ],
      invitation: [
        { id: 'expired-old', status: 'EXPIRED', expiresAt: daysAgo(100), updatedAt: daysAgo(91) },
      ],
    });
    (prisma.notificationLog as Rec).findMany = jest.fn(async () => {
      throw new Error('lock timeout');
    });
    await expect(cleanup(jobs)).resolves.toBeUndefined();
    expect(ids(store, 'notificationLog')).toEqual(['sent-old']);
    expect(ids(store, 'invitation')).toEqual([]);
    expect(JSON.stringify(error.mock.calls)).toContain(
      'jobs.cleanup_table_failed',
    );
    expect(JSON.stringify(error.mock.calls)).toContain('notificationLog');
  });
});
