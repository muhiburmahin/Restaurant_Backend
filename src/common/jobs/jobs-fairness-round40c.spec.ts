/**
 * Round-40C job-order fairness + clock source regressions.
 *
 * Fairness: the old fixed order (outbox until the whole 8m tick
 * budget was gone, then cleanup up to 5m, then domain jobs in
 * registration order at up to 5m each) starved tail domain jobs
 * indefinitely under sustained load. Now the outbox is capped at
 * one job-timeout, cleanup is the last stage of the base list, and
 * domain jobs + cleanup rotate their start offset by one per
 * lock-holding tick.
 *
 * Clock: DB now() rides the advisory-lock query; domain jobs and
 * cleanup receive a DB-anchored `now`, and instance-vs-DB skew
 * beyond CLOCK_SKEW_WARN_MS warns (hourly at most).
 */
import { CLOCK_SKEW_WARN_MS, JobsService } from './jobs.service';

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

type Rec = Record<string, unknown>;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function rig(opts: { skewMs?: number; cleanupSleepMs?: number } = {}) {
  const order: string[] = [];
  const cleanupWheres: Rec[] = [];
  const prisma: Rec = {
    $transaction: jest.fn(async (arg: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      return (arg as (tx: Rec) => Promise<void>)({
        $queryRaw: async () => [
          { locked: true, dbNow: new Date(Date.now() + (opts.skewMs ?? 0)) },
        ],
      });
    }),
  };
  for (const model of MODELS) {
    prisma[model] = {
      findMany: jest.fn(async (arg: Rec) => {
        if (model === 'passwordResetToken') {
          order.push('cleanup');
          cleanupWheres.push(arg.where as Rec);
          if (opts.cleanupSleepMs) await sleep(opts.cleanupSleepMs);
        }
        return [];
      }),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      updateMany: jest.fn(async () => ({ count: 0 })),
    };
  }
  const drain = jest.fn(
    async (_batch: number, _deadlineMs: number) => ({
      sent: 0,
      failed: 0,
      dead: 0,
    }),
  );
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
  jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  return { jobs, drain, order, cleanupWheres, warn };
}

function setCaps(jobs: JobsService, tickBudgetMs: number, jobTimeoutMs: number) {
  const j = jobs as unknown as Rec;
  j.tickBudgetMs = tickBudgetMs;
  j.jobTimeoutMs = jobTimeoutMs;
}

async function runTick(jobs: JobsService, advanceMs: number) {
  const ticking = jobs.tick();
  await jest.advanceTimersByTimeAsync(advanceMs);
  await expect(ticking).resolves.toBe('ran');
}

describe('round40C fairness: rotation under exhausted budget', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('every domain job and cleanup starts within N ticks even when every stage consumes its cap', async () => {
    // 4 domain jobs + cleanup = 5 stages. Budget 100, per-job cap
    // 60, every stage sleeps 55: each tick fits one full stage and
    // abandons the second at the budget edge, skipping the rest --
    // the sustained-load case that starved tail jobs before.
    const { jobs, order, warn } = rig({ cleanupSleepMs: 55 });
    setCaps(jobs, 100, 60);
    for (const name of ['a', 'b', 'c', 'd']) {
      jobs.register(name, async () => {
        order.push(name);
        await sleep(55);
      });
    }

    for (let tick = 0; tick < 5; tick++) {
      await runTick(jobs, 100);
    }

    // Budget really was exhausted (stages skipped) ...
    expect(JSON.stringify(warn.mock.calls)).toContain(
      'jobs.tick_budget_exhausted',
    );
    // ... yet every stage started at least once within 5 ticks,
    // including tail job d and cleanup.
    for (const name of ['a', 'b', 'c', 'd', 'cleanup']) {
      expect(order).toContain(name);
    }
  });

  it('cleanup runs after domain jobs in the base order, not before them', async () => {
    const { jobs, order } = rig();
    setCaps(jobs, 100, 60);
    jobs.register('a', async () => {
      order.push('a');
    });
    jobs.register('b', async () => {
      order.push('b');
    });

    await runTick(jobs, 0);
    expect(order).toEqual(['a', 'b', 'cleanup']);
  });

  it('outbox drain is capped at one job-timeout, leaving budget for domain jobs', async () => {
    const { jobs, drain, order } = rig();
    setCaps(jobs, 100, 60);
    const startedAt = Date.now();
    let drainDeadlineMs = 0;
    drain.mockImplementation(async (_batch: number, deadlineMs: number) => {
      drainDeadlineMs = deadlineMs;
      // Sustained backlog: drain consumes everything it is given.
      await sleep(Math.max(0, deadlineMs - Date.now()));
      return { sent: 50, failed: 0, dead: 0 };
    });
    jobs.register('a', async () => {
      order.push('a');
    });

    await runTick(jobs, 100);
    // Capped at startedAt + jobTimeout (60), not the tick budget (100).
    expect(drainDeadlineMs - startedAt).toBe(60);
    // The remaining budget still reached the domain job.
    expect(order).toContain('a');
  });
});

describe('round40C clock: DB-anchored now + skew warning', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('skew beyond the threshold warns once (throttled) and jobs/cleanup get DB time', async () => {
    const skewMs = 60_000;
    expect(skewMs).toBeGreaterThan(CLOCK_SKEW_WARN_MS);
    const { jobs, cleanupWheres, warn } = rig({ skewMs });
    const received: Date[] = [];
    jobs.register('a', async (now) => {
      received.push(now);
    });

    const instanceBefore = Date.now();
    await runTick(jobs, 0);
    const skewWarns = warn.mock.calls.filter((call) =>
      JSON.stringify(call).includes('jobs.clock_skew'),
    );
    expect(skewWarns).toHaveLength(1);
    expect(JSON.stringify(skewWarns)).toContain('"skewMs":60000');
    // Domain job decided against DB time, not instance time.
    expect(received[0]!.getTime() - instanceBefore).toBeGreaterThanOrEqual(
      skewMs - 1_000,
    );
    expect(received[0]!.getTime() - instanceBefore).toBeLessThanOrEqual(
      skewMs + 1_000,
    );
    // Cleanup eligibility `now` is DB-anchored too.
    const lt = (cleanupWheres[0]!.expiresAt as { lt: Date }).lt;
    expect(lt.getTime() - instanceBefore).toBeGreaterThanOrEqual(
      skewMs - 1_000,
    );

    // Still skewed next tick: warning is throttled, not repeated.
    await runTick(jobs, 0);
    expect(
      warn.mock.calls.filter((call) =>
        JSON.stringify(call).includes('jobs.clock_skew'),
      ),
    ).toHaveLength(1);
  });

  it('skew within the threshold does not warn', async () => {
    const { jobs, warn } = rig({ skewMs: CLOCK_SKEW_WARN_MS - 1_000 });
    jobs.register('a', async () => undefined);
    await runTick(jobs, 0);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('jobs.clock_skew');
  });

  it('missing dbNow (partial mock) falls back to instance time, no warning', async () => {
    const { jobs, warn } = rig();
    // Rebuild with a lock row that has no dbNow, like older harnesses.
    const prisma = (jobs as unknown as Rec).prisma as Rec;
    prisma.$transaction = jest.fn(async (arg: unknown) =>
      (arg as (tx: Rec) => Promise<void>)({
        $queryRaw: async () => [{ locked: true }],
      }),
    );
    const received: Date[] = [];
    jobs.register('a', async (now) => {
      received.push(now);
    });
    const before = Date.now();
    await runTick(jobs, 0);
    expect(received[0]!.getTime()).toBeGreaterThanOrEqual(before);
    expect(received[0]!.getTime()).toBeLessThanOrEqual(before + 1_000);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('jobs.clock_skew');
  });
});
