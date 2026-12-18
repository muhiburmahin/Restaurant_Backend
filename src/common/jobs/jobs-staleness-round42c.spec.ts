/**
 * Round 42C: tick-staleness visibility.
 *
 * JobsStatus already exposed lastTickStartedAt/lastTickFinishedAt
 * (admin metrics), but lastTickFinishedAt advances on 'error' and
 * 'locked-out' ticks too, so a process whose ticks keep failing
 * (DB down) looked freshly ticked, and nothing said what interval
 * to judge staleness against. status() now also carries
 * intervalSeconds (configured JOBS_INTERVAL_SECONDS while running)
 * and lastSuccessfulTickFinishedAt (last outcome-'ran' tick only).
 */
import { JobsService } from './jobs.service';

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
  const state: { locked: boolean; txThrows: boolean } = {
    locked: true,
    txThrows: false,
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (arg: unknown) => {
      if (state.txThrows) throw new Error('db down');
      if (Array.isArray(arg)) return Promise.all(arg);
      return (arg as (tx: Rec) => Promise<void>)({
        $queryRaw: async () => [
          { locked: state.locked, dbNow: new Date() },
        ],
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
  return { jobs, state };
}

describe('round42C tick staleness status', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-18T12:00:00.000Z') });
  });
  afterEach(() => jest.useRealTimers());

  it('intervalSeconds is null before init / after destroy, configured while running', async () => {
    const { jobs } = rig();
    expect(jobs.status().intervalSeconds).toBeNull();
    expect(jobs.status().lastSuccessfulTickFinishedAt).toBeNull();

    jobs.onModuleInit();
    expect(jobs.status().enabled).toBe(true);
    expect(jobs.status().intervalSeconds).toBe(60);

    await jobs.onModuleDestroy();
    expect(jobs.status().enabled).toBe(false);
    expect(jobs.status().intervalSeconds).toBeNull();
  });

  it('only a ran tick advances lastSuccessfulTickFinishedAt', async () => {
    const { jobs, state } = rig();

    await expect(jobs.tick()).resolves.toBe('ran');
    const afterRan = jobs.status();
    expect(afterRan.lastTickOutcome).toBe('ran');
    expect(afterRan.lastSuccessfulTickFinishedAt).not.toBeNull();
    expect(afterRan.lastSuccessfulTickFinishedAt)
      .toBe(afterRan.lastTickFinishedAt);

    // Locked-out 10 minutes later: finished advances, success does not.
    jest.setSystemTime(new Date('2026-12-18T12:10:00.000Z'));
    state.locked = false;
    await expect(jobs.tick()).resolves.toBe('locked-out');
    const afterLockedOut = jobs.status();
    expect(afterLockedOut.lastTickFinishedAt)
      .not.toBe(afterRan.lastTickFinishedAt);
    expect(afterLockedOut.lastSuccessfulTickFinishedAt)
      .toBe(afterRan.lastSuccessfulTickFinishedAt);

    // Error tick (DB down) 10 minutes after that: same masking guard.
    jest.setSystemTime(new Date('2026-12-18T12:20:00.000Z'));
    state.locked = true;
    state.txThrows = true;
    await expect(jobs.tick()).resolves.toBe('error');
    const afterError = jobs.status();
    expect(afterError.lastTickOutcome).toBe('error');
    expect(afterError.lastTickFinishedAt)
      .not.toBe(afterLockedOut.lastTickFinishedAt);
    expect(afterError.lastSuccessfulTickFinishedAt)
      .toBe(afterRan.lastSuccessfulTickFinishedAt);
    expect(afterError.ticksRan).toBe(1);
    expect(afterError.ticksLockedOut).toBe(1);
    expect(afterError.ticksErrored).toBe(1);

    // Recovery: the next ran tick moves the success stamp again.
    jest.setSystemTime(new Date('2026-12-18T12:21:00.000Z'));
    state.txThrows = false;
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(jobs.status().lastSuccessfulTickFinishedAt)
      .not.toBe(afterRan.lastSuccessfulTickFinishedAt);
  });
});
