/**
 * Round-38B cleanupExpired batching regressions.
 *
 * cleanupExpired was one unbounded transaction of 11
 * deleteMany/updateMany statements. It now drains each table in
 * bounded id batches (select ids with `take`, apply by id with the
 * eligibility predicate re-checked), capped per table per tick,
 * stopping at a deadline, with per-table failure isolation.
 * Eligibility (predicates + lt/lte boundaries + fixed `now`) and
 * retention windows are unchanged — pinned below against an
 * in-memory fake that actually evaluates the where clauses.
 */
import {
  CLEANUP_BATCH_SIZE,
  CLEANUP_MAX_BATCHES_PER_TABLE,
  JobsService,
} from './jobs.service';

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

/** Evaluate the where shapes cleanup uses: equality, null,
 * { in }, { lt }, { lte }, { not: null }, and OR. */
function matches(row: Row, where: Rec): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') {
      return (cond as Rec[]).some((sub) => matches(row, sub));
    }
    const value = row[key];
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date) {
      return value instanceof Date && value.getTime() === cond.getTime();
    }
    if (typeof cond === 'object') {
      const c = cond as Rec;
      if (Array.isArray(c.in)) return c.in.includes(value);
      if ('not' in c) {
        // Round 46C: { not: null } (staffInvite acceptedAt).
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

interface Call {
  model: string;
  method: string;
  arg: Rec;
}

function rig(seed: Partial<Record<(typeof MODELS)[number], Row[]>> = {}) {
  const store = new Map<string, Row[]>();
  const calls: Call[] = [];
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
        calls.push({ model, method: 'findMany', arg });
        const rows = store
          .get(model)!
          .filter((row) => matches(row, arg.where as Rec));
        // Round 46C retention tasks select oldest-first.
        const orderBy = arg.orderBy as Rec | undefined;
        if (orderBy) {
          const [field, dir] = Object.entries(orderBy)[0] as [string, unknown];
          rows.sort((a, b) => {
            const av = (a[field] as Date).getTime();
            const bv = (b[field] as Date).getTime();
            return dir === 'desc' ? bv - av : av - bv;
          });
        }
        return rows.slice(0, arg.take as number).map((row) => ({ id: row.id }));
      }),
      deleteMany: jest.fn(async (arg: Rec) => {
        calls.push({ model, method: 'deleteMany', arg });
        const rows = store.get(model)!;
        const kept = rows.filter((row) => !matches(row, arg.where as Rec));
        store.set(model, kept);
        return { count: rows.length - kept.length };
      }),
      updateMany: jest.fn(async (arg: Rec) => {
        calls.push({ model, method: 'updateMany', arg });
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
  const drain = jest.fn(async () => ({ sent: 0, failed: 0, dead: 0 }));
  const jobs = new JobsService(
    { get: jest.fn(() => true) } as never,
    prisma as never,
    { drain } as never,
  );
  const logger = (
    jobs as unknown as {
      logger: { log: jest.Mock; warn: jest.Mock; error: jest.Mock };
    }
  ).logger;
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const error = jest
    .spyOn(logger, 'error')
    .mockImplementation(() => undefined);
  return { jobs, prisma, store, calls, warn, error };
}

function setCaps(jobs: JobsService, batchSize: number, maxBatches: number) {
  const j = jobs as unknown as Rec;
  j.cleanupBatchSize = batchSize;
  j.cleanupMaxBatchesPerTable = maxBatches;
}

function cleanup(jobs: JobsService, now: Date, deadlineMs = Date.now() + 60_000) {
  return (
    jobs as unknown as {
      cleanupExpired: (n: Date, d: number) => Promise<void>;
    }
  ).cleanupExpired(now, deadlineMs);
}

const ids = (store: Map<string, Row[]>, model: string) =>
  store.get(model)!.map((row) => row.id);

describe('round38B cleanup batching: cap + drain across ticks', () => {
  it('production caps are 500 x 10 batches per table', () => {
    expect(CLEANUP_BATCH_SIZE).toBe(500);
    expect(CLEANUP_MAX_BATCHES_PER_TABLE).toBe(10);
  });

  it('one tick deletes at most batchSize*maxBatches per table, other tables still run, next tick drains the rest', async () => {
    const past = new Date(Date.now() - 60_000);
    const { jobs, store, calls, warn } = rig({
      passwordResetToken: Array.from({ length: 10 }, (_, i) => ({
        id: `pw-${i}`,
        expiresAt: past,
      })),
      idempotencyRecord: [{ id: 'idem-1', expiresAt: past }],
    });
    setCaps(jobs, 2, 3);

    await expect(jobs.tick()).resolves.toBe('ran');
    // Capped at 2*3=6 of 10; the later table was not starved.
    expect(ids(store, 'passwordResetToken')).toHaveLength(4);
    expect(ids(store, 'idempotencyRecord')).toEqual([]);
    // Every batch was bounded.
    for (const call of calls) {
      if (call.method === 'findMany') expect(call.arg.take).toBe(2);
      if (call.method === 'deleteMany') {
        const where = call.arg.where as { id: { in: string[] } };
        expect(where.id.in.length).toBeLessThanOrEqual(2);
      }
    }
    expect(
      calls.filter(
        (c) => c.model === 'passwordResetToken' && c.method === 'findMany',
      ),
    ).toHaveLength(3);
    expect(JSON.stringify(warn.mock.calls)).toContain('jobs.cleanup_capped');
    expect(JSON.stringify(warn.mock.calls)).toContain('passwordResetToken');

    // Next tick drains the remainder; no cap warning once drained.
    warn.mockClear();
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(ids(store, 'passwordResetToken')).toEqual([]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      'jobs.cleanup_capped',
    );
  });

  it('deadline already passed: no batch starts, skipped tables logged', async () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const { jobs, store, calls, warn } = rig({
      passwordResetToken: [
        { id: 'pw-1', expiresAt: new Date(now.getTime() - 1) },
      ],
    });
    await cleanup(jobs, now, Date.now() - 1);
    expect(ids(store, 'passwordResetToken')).toEqual(['pw-1']);
    expect(calls).toEqual([]);
    expect(JSON.stringify(warn.mock.calls)).toContain('jobs.cleanup_deadline');
    expect(JSON.stringify(warn.mock.calls)).toContain('outboxEvent');
  });
});

describe('round38B cleanup eligibility unchanged (boundaries)', () => {
  it('every table keeps/deletes/flips exactly at the pre-38B boundaries', async () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const t = now.getTime();
    const day = 24 * 60 * 60 * 1000;
    const cutoff = t - 30 * day; // auth-session + outbox retention
    const stale = t - 60 * 60_000; // stale export threshold
    const { jobs, store } = rig({
      passwordResetToken: [
        { id: 'pw-at', expiresAt: new Date(t) },
        { id: 'pw-before', expiresAt: new Date(t - 1) },
        { id: 'pw-after', expiresAt: new Date(t + 1) },
      ],
      emailVerificationToken: [
        { id: 'em-at', expiresAt: new Date(t) },
        { id: 'em-before', expiresAt: new Date(t - 1) },
      ],
      idempotencyRecord: [
        { id: 'idem-at', expiresAt: new Date(t) },
        { id: 'idem-before', expiresAt: new Date(t - 1) },
      ],
      authSession: [
        { id: 'as-revoked-at', revokedAt: new Date(cutoff), expiresAt: new Date(t + day) },
        { id: 'as-revoked-before', revokedAt: new Date(cutoff - 1), expiresAt: new Date(t + day) },
        { id: 'as-expires-at', revokedAt: null, expiresAt: new Date(cutoff) },
        { id: 'as-expires-before', revokedAt: null, expiresAt: new Date(cutoff - 1) },
        { id: 'as-live', revokedAt: new Date(t - day), expiresAt: new Date(t + day) },
      ],
      exportJob: [
        { id: 'ex-expired', status: 'COMPLETED', expiresAt: new Date(t - 1), createdAt: new Date(stale - day), fileUrl: 'exports/a.csv' },
        { id: 'ex-at', status: 'COMPLETED', expiresAt: new Date(t), createdAt: new Date(stale - day), fileUrl: 'exports/b.csv' },
        { id: 'ex-stale-pending', status: 'PENDING', expiresAt: null, createdAt: new Date(stale - 1), fileUrl: null },
        { id: 'ex-stale-at', status: 'RUNNING', expiresAt: null, createdAt: new Date(stale), fileUrl: null },
        { id: 'ex-running', status: 'RUNNING', expiresAt: null, createdAt: new Date(t - 60_000), fileUrl: null },
      ],
      codeVerificationAttempt: [
        { id: 'cv-at', resetAt: new Date(t) },
        { id: 'cv-after', resetAt: new Date(t + 1) },
      ],
      refreshToken: [
        { id: 'rt-at', expiresAt: new Date(t) },
        { id: 'rt-before', expiresAt: new Date(t - 1) },
      ],
      invitation: [
        { id: 'inv-expired', status: 'PENDING', expiresAt: new Date(t - 1) },
        { id: 'inv-at', status: 'PENDING', expiresAt: new Date(t) },
        { id: 'inv-accepted', status: 'ACCEPTED', expiresAt: new Date(t - 1) },
      ],
      staffInvite: [
        { id: 'si-expired', expiresAt: new Date(t - 1), acceptedAt: null },
        { id: 'si-accepted', expiresAt: new Date(t - 1), acceptedAt: new Date(t - day) },
        { id: 'si-live', expiresAt: new Date(t + day), acceptedAt: null },
      ],
      outboxEvent: [
        { id: 'ob-old', status: 'SENT', processedAt: new Date(cutoff - 1) },
        { id: 'ob-at', status: 'SENT', processedAt: new Date(cutoff) },
        { id: 'ob-recent', status: 'SENT', processedAt: new Date(t - day) },
        { id: 'ob-dead', status: 'DEAD_LETTER', processedAt: new Date(cutoff - 1) },
        { id: 'ob-pending', status: 'PENDING', processedAt: null },
      ],
    });

    await cleanup(jobs, now);

    expect(ids(store, 'passwordResetToken')).toEqual(['pw-at', 'pw-after']);
    expect(ids(store, 'emailVerificationToken')).toEqual(['em-at']);
    expect(ids(store, 'idempotencyRecord')).toEqual(['idem-at']);
    expect(ids(store, 'authSession')).toEqual([
      'as-revoked-at',
      'as-expires-at',
      'as-live',
    ]);
    const exportsById = new Map(
      store.get('exportJob')!.map((row) => [row.id, row]),
    );
    // Flipped, fileUrl preserved for exports.purge-expired (round 15).
    expect(exportsById.get('ex-expired')).toMatchObject({
      status: 'EXPIRED',
      fileUrl: 'exports/a.csv',
    });
    expect(exportsById.get('ex-at')!.status).toBe('COMPLETED');
    expect(exportsById.get('ex-stale-pending')).toMatchObject({
      status: 'FAILED',
    });
    expect(exportsById.get('ex-stale-at')!.status).toBe('RUNNING');
    expect(exportsById.get('ex-running')!.status).toBe('RUNNING');
    // resetAt is lte: exactly-at is deleted (unlike the lt tables).
    expect(ids(store, 'codeVerificationAttempt')).toEqual(['cv-after']);
    expect(ids(store, 'refreshToken')).toEqual(['rt-at']);
    const invitations = new Map(
      store.get('invitation')!.map((row) => [row.id, row.status]),
    );
    expect(invitations.get('inv-expired')).toBe('EXPIRED');
    expect(invitations.get('inv-at')).toBe('PENDING');
    expect(invitations.get('inv-accepted')).toBe('ACCEPTED');
    expect(ids(store, 'staffInvite')).toEqual(['si-accepted', 'si-live']);
    expect(ids(store, 'outboxEvent')).toEqual([
      'ob-at',
      'ob-recent',
      'ob-dead',
      'ob-pending',
    ]);
  });

  it('predicate is re-checked on apply: a row changed after the id select is untouched', async () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const { jobs, prisma, store } = rig({
      invitation: [
        {
          id: 'inv-race',
          status: 'PENDING',
          expiresAt: new Date(now.getTime() - 1),
        },
      ],
    });
    // Invitation accepted between the id select and the update.
    const invitation = prisma.invitation as Rec;
    const findMany = invitation.findMany as jest.Mock;
    invitation.findMany = jest.fn(async (arg: Rec) => {
      const found = await findMany(arg);
      store.get('invitation')![0]!.status = 'ACCEPTED';
      return found;
    });
    await cleanup(jobs, now);
    expect(store.get('invitation')![0]!.status).toBe('ACCEPTED');
  });
});

describe('round38B cleanup partial failure isolation', () => {
  it('one table throwing does not abort the others', async () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const past = new Date(now.getTime() - 1);
    const { jobs, prisma, store, error } = rig({
      passwordResetToken: [{ id: 'pw-1', expiresAt: past }],
      emailVerificationToken: [{ id: 'em-1', expiresAt: past }],
      outboxEvent: [
        {
          id: 'ob-1',
          status: 'SENT',
          processedAt: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000),
        },
      ],
    });
    (prisma.emailVerificationToken as Rec).findMany = jest.fn(async () => {
      throw new Error('lock timeout');
    });
    await expect(cleanup(jobs, now)).resolves.toBeUndefined();
    expect(ids(store, 'passwordResetToken')).toEqual([]);
    expect(ids(store, 'emailVerificationToken')).toEqual(['em-1']);
    expect(ids(store, 'outboxEvent')).toEqual([]);
    expect(JSON.stringify(error.mock.calls)).toContain(
      'jobs.cleanup_table_failed',
    );
    expect(JSON.stringify(error.mock.calls)).toContain(
      'emailVerificationToken',
    );
  });

  it('failure mid-drain keeps applied batches and still runs later tables', async () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const past = new Date(now.getTime() - 1);
    const { jobs, prisma, store } = rig({
      passwordResetToken: Array.from({ length: 5 }, (_, i) => ({
        id: `pw-${i}`,
        expiresAt: past,
      })),
      idempotencyRecord: [{ id: 'idem-1', expiresAt: past }],
    });
    setCaps(jobs, 2, 10);
    const delegate = prisma.passwordResetToken as Rec;
    const deleteMany = delegate.deleteMany as jest.Mock;
    let applies = 0;
    delegate.deleteMany = jest.fn(async (arg: Rec) => {
      applies++;
      if (applies === 2) throw new Error('deadlock detected');
      return deleteMany(arg);
    });
    await expect(cleanup(jobs, now)).resolves.toBeUndefined();
    // First batch committed before the failure; rest retries next tick.
    expect(ids(store, 'passwordResetToken')).toHaveLength(3);
    expect(ids(store, 'idempotencyRecord')).toEqual([]);
  });
});
