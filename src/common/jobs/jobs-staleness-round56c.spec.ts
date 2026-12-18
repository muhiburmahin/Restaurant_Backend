/**
 * Round 56C: staleness surfacing on JobsStatus.
 *
 * Round 42C exposed intervalSeconds + lastSuccessfulTickFinishedAt
 * so an external monitor could judge staleness, but nothing in the
 * payload said "overdue", and per-job success was not tracked at
 * all: a domain job throwing on every tick was invisible because
 * stage failures are isolated and the tick still counts as 'ran'.
 * status() now computes secondsSinceLastSuccessfulTick /
 * staleThresholdSeconds / stale for the tick and a jobStatuses
 * entry (registered jobs + outbox.drain + cleanup.expired) each.
 * Threshold: max(3x interval, interval + 8m tick budget + 120s
 * handler overshoot) — at the default 60s interval, 660s, so a
 * legitimately long tick (209s reconcile-class job, capped 5m
 * outbox drain + overshoot) never reads stale mid-flight.
 * Never-succeeded reads stale=null (unknown) inside the threshold
 * and true past it — never a fake-fresh false / 0 seconds.
 */
import { JobsService, staleThresholdSeconds } from './jobs.service';

type Rec = Record<string, unknown>;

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

function rig() {
  const prisma: Rec = {
    $transaction: jest.fn(async (arg: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      return (arg as (tx: Rec) => Promise<void>)({
        $queryRaw: async () => [{ locked: true, dbNow: new Date() }],
      });
    }),
  };
  for (const model of MODELS) {
    prisma[model] = {
      findMany: jest.fn(async () => []),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      updateMany: jest.fn(async () => ({ count: 0 })),
    };
  }
  const jobs = new JobsService(
    {
      get: jest.fn((key: string) =>
        key === 'JOBS_INTERVAL_SECONDS' ? 60 : true),
    } as never,
    prisma as never,
    {
      drain: jest.fn(async () => ({ sent: 0, failed: 0, dead: 0 })),
    } as never,
  );
  const logger = (
    jobs as unknown as {
      logger: { log: jest.Mock; warn: jest.Mock; error: jest.Mock };
    }
  ).logger;
  jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  return { jobs };
}

const T0 = new Date('2026-12-18T12:00:00.000Z');
const at = (secondsAfterT0: number) =>
  new Date(T0.getTime() + secondsAfterT0 * 1000);

describe('round56C jobs staleness', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: T0 });
  });
  afterEach(() => jest.useRealTimers());

  it('threshold formula: floor covers a long tick, 3x binds at large intervals', () => {
    // Default 60s: 60 + 480 tick budget + 120 overshoot.
    expect(staleThresholdSeconds(60)).toBe(660);
    // Minimum interval 10s: floor still dominates.
    expect(staleThresholdSeconds(10)).toBe(610);
    // Maximum interval 3600s: 3 intervals dominates.
    expect(staleThresholdSeconds(3600)).toBe(10_800);
  });

  it('fresh tick and jobs are not stale; built-in stages are listed', async () => {
    const { jobs } = rig();
    jobs.register('payments.reconcile-stale', async () => undefined);
    jobs.onModuleInit();
    await expect(jobs.tick()).resolves.toBe('ran');

    const status = jobs.status();
    expect(status.stale).toBe(false);
    expect(status.staleThresholdSeconds).toBe(660);
    expect(status.secondsSinceLastSuccessfulTick).toBe(0);
    expect(status.jobStatuses.map((j) => j.name)).toEqual([
      'cleanup.expired',
      'outbox.drain',
      'payments.reconcile-stale',
    ]);
    for (const job of status.jobStatuses) {
      expect(job.stale).toBe(false);
      expect(job.secondsSinceLastSuccess).toBe(0);
      expect(job.lastSucceededAt).not.toBeNull();
      expect(job.lastFailedAt).toBeNull();
      expect(job.running).toBe(false);
    }
    await jobs.onModuleDestroy();
  });

  it('overdue tick and job read stale with honest ages', async () => {
    const { jobs } = rig();
    jobs.register('orders.expire-unpaid', async () => undefined);
    jobs.onModuleInit();
    await jobs.tick();

    jest.setSystemTime(at(661));
    const status = jobs.status();
    expect(status.stale).toBe(true);
    expect(status.secondsSinceLastSuccessfulTick).toBe(661);
    const job = status.jobStatuses.find(
      (j) => j.name === 'orders.expire-unpaid',
    )!;
    expect(job.stale).toBe(true);
    expect(job.secondsSinceLastSuccess).toBe(661);
    await jobs.onModuleDestroy();
  });

  it('never-run is unknown inside the threshold, stale past it, never fake-fresh', async () => {
    const { jobs } = rig();
    jobs.register('loyalty.birthday-rewards', async () => undefined);

    // Before init: disabled, nothing judgeable.
    expect(jobs.status().stale).toBeNull();
    expect(jobs.status().staleThresholdSeconds).toBeNull();
    expect(jobs.status().secondsSinceLastSuccessfulTick).toBeNull();

    jobs.onModuleInit();
    const fresh = jobs.status();
    expect(fresh.stale).toBeNull();
    expect(fresh.secondsSinceLastSuccessfulTick).toBeNull();
    const job = fresh.jobStatuses.find(
      (j) => j.name === 'loyalty.birthday-rewards',
    )!;
    expect(job.stale).toBeNull();
    expect(job.secondsSinceLastSuccess).toBeNull();
    expect(job.lastSucceededAt).toBeNull();

    jest.setSystemTime(at(661));
    const overdue = jobs.status();
    expect(overdue.stale).toBe(true);
    expect(overdue.secondsSinceLastSuccessfulTick).toBeNull();
    expect(
      overdue.jobStatuses.find((j) => j.name === 'loyalty.birthday-rewards')!
        .stale,
    ).toBe(true);

    await jobs.onModuleDestroy();
    expect(jobs.status().stale).toBeNull();
    expect(jobs.status().staleThresholdSeconds).toBeNull();
  });

  it('a long-budget job inside its budget does not read stale', async () => {
    const { jobs } = rig();
    // 209s reconcile-class budget: last success 400s ago is past
    // 3x the 60s interval (180s) but inside the 660s floor that
    // covers interval + tick budget + overshoot.
    jobs.register('payments.reconcile-stale', async () => undefined);
    jobs.onModuleInit();
    await jobs.tick();
    jest.setSystemTime(at(400));
    const status = jobs.status();
    expect(status.stale).toBe(false);
    expect(
      status.jobStatuses.find((j) => j.name === 'payments.reconcile-stale')!
        .stale,
    ).toBe(false);
    await jobs.onModuleDestroy();
  });

  it('a job mid-long-tick is running and not stale', async () => {
    const { jobs } = rig();
    let release!: () => void;
    jobs.register(
      'payments.reconcile-stale',
      () => new Promise<void>((resolve) => { release = resolve; }),
    );
    jobs.onModuleInit();
    const ticking = jobs.tick();
    // Let the tick reach the hanging job.
    await Promise.resolve();
    await Promise.resolve();
    jest.setSystemTime(at(209));
    const mid = jobs.status();
    const job = mid.jobStatuses.find(
      (j) => j.name === 'payments.reconcile-stale',
    )!;
    expect(job.running).toBe(true);
    expect(job.lastStartedAt).not.toBeNull();
    expect(job.stale).toBeNull(); // never succeeded, inside threshold
    expect(mid.stale).toBeNull();
    expect(mid.running).toBe(true);

    release();
    await expect(ticking).resolves.toBe('ran');
    const done = jobs.status();
    expect(done.stale).toBe(false);
    expect(
      done.jobStatuses.find((j) => j.name === 'payments.reconcile-stale')!
        .stale,
    ).toBe(false);
    await jobs.onModuleDestroy();
  });

  it('a job failing every tick is visible even though the tick ran', async () => {
    const { jobs } = rig();
    jobs.register('exports.purge-expired', async () => {
      throw new Error('disk gone');
    });
    jobs.onModuleInit();
    await expect(jobs.tick()).resolves.toBe('ran');

    const status = jobs.status();
    expect(status.stale).toBe(false); // tick itself succeeded
    const job = status.jobStatuses.find(
      (j) => j.name === 'exports.purge-expired',
    )!;
    expect(job.lastFailedAt).not.toBeNull();
    expect(job.lastSucceededAt).toBeNull();
    expect(job.secondsSinceLastSuccess).toBeNull();

    jest.setSystemTime(at(661));
    expect(
      jobs.status().jobStatuses.find(
        (j) => j.name === 'exports.purge-expired',
      )!.stale,
    ).toBe(true);
    await jobs.onModuleDestroy();
  });
});
