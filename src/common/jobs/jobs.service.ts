import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../outbox/outbox.service';
import { redactString } from '../logging/json-logger';
import type { Env } from '../../config/env.schema';

const ADVISORY_LOCK_KEY = 727001;
/** Hard cap per registered job so one stuck job cannot stall the tick. */
export const JOB_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * Whole-tick budget (round-6). The advisory lock is transaction-scoped:
 * if the tick outlives the lock transaction's timeout, Postgres aborts
 * it, the lock is released, and another instance can start an
 * overlapping tick while this one is still running. Worst case before
 * this budget: outbox 50 events x 30s handler timeout = 25 minutes.
 * So claiming/starting work stops at the budget, per-job timeouts are
 * clamped to the remaining budget, and the lock transaction timeout
 * sits safely above it.
 */
export const TICK_BUDGET_MS = 8 * 60 * 1000;
const LOCK_TX_TIMEOUT_MS = 10 * 60 * 1000;
/** Shutdown waits at most this long for an in-flight tick to finish. */
const SHUTDOWN_TICK_WAIT_MS = 20_000;
/** Retention: revoked/expired auth sessions are purged after this window. */
const AUTH_SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** SENT outbox rows (payloads carry guest PII / invite tokens) purge. */
export const OUTBOX_SENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * Terminal-row retention (round 46C retention audit). All four
 * windows below are 90d, deliberately the longest defensible
 * precedent already in code: the notification dedupe-proof TTL
 * (DEDUPE_TTL_MS, notifications-delivery) that covers an admin
 * dead-letter retry long after the 30d SENT-outbox purge. Each
 * window therefore outlives every consumer lookback that touches
 * its table: dedupe claims (90d), refund reconciliation (30d
 * payment window + 24h alert throttle, payments-reconciliation),
 * outbox SENT correlation (30d), export file expiry (7d). Nothing
 * shorter is justified by an existing constant, so nothing shorter
 * is used. Rows a consumer can still act on are excluded by status,
 * not just age (see each task): QUEUED/FAILED notification logs
 * (flush claim / admin retry), export rows still pointing at a
 * file (the purge job needs the pointer), PENDING/ACCEPTED
 * invitations (live invite / staff provenance).
 */
export const NOTIFICATION_LOG_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const EXPORT_JOB_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const INVITATION_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const STAFF_INVITE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** First tick after boot: due reminders/holds must not wait a full
 * (possibly 1h) interval after a deploy/restart (round 15). */
const INITIAL_TICK_DELAY_MS = 1_000;
/** Dead letters already in the table re-warn at most this often. */
const DEAD_LETTER_WARN_INTERVAL_MS = 60 * 60 * 1000;
/**
 * Cleanup batching (round 38B). cleanupExpired was ONE unbounded
 * transaction of 11 deleteMany/updateMany statements: after downtime
 * or a token/idempotency surge it could lock/delete an arbitrary
 * number of rows in a single statement and hold row locks for the
 * whole tick. Now each table is drained in id batches (Prisma
 * deleteMany/updateMany have no LIMIT, so: select ids with `take`,
 * then apply by id with the eligibility predicate re-checked), each
 * batch its own short statement/transaction, capped per table per
 * tick so a backlog drains over successive ticks instead of stalling
 * one. 500 matches the exports/careers purge batch size. Worst case
 * per tick: 15 tasks x 10 batches x 500 = 75,000 rows, and cleanup
 * additionally stops starting batches at its deadline (the smaller
 * of the remaining tick budget and the per-job timeout, set by the
 * tick) so domain jobs keep their share of the tick.
 */
export const CLEANUP_BATCH_SIZE = 500;
export const CLEANUP_MAX_BATCHES_PER_TABLE = 10;
/**
 * Clock-skew warning threshold (round 40C). Domain-job expiry and
 * scheduled-time decisions now use a DB-anchored `now` (see tick()),
 * matching the outbox claim clock; this threshold only decides when
 * the instance-vs-DB divergence itself is worth an operator warning.
 * 5s is far above NTP-disciplined drift (<1s) and far below every
 * expiry TTL the jobs enforce (minutes), so a warning means a real
 * clock fault, not noise. Re-warned at most hourly, like dead letters.
 */
export const CLOCK_SKEW_WARN_MS = 5_000;
const CLOCK_SKEW_WARN_INTERVAL_MS = 60 * 60 * 1000;
/** Name of the built-in cleanup stage in the rotated stage list. */
const CLEANUP_STAGE_NAME = 'cleanup.expired';
/** Name of the built-in outbox stage (runs first, not rotated). */
const OUTBOX_STAGE_NAME = 'outbox.drain';
/**
 * Staleness overshoot allowance (round 56C). The longest handler
 * timeout is 120s (notification handlers, round 41B): an outbox
 * event claimed just before the drain deadline can legitimately
 * finish that long after it, and a domain job with a long internal
 * budget (payments reconcile / orders expire-unpaid, 209s) runs
 * inside the 5m job cap within the tick. The threshold floor below
 * must cover both so a job legitimately mid-long-tick never reads
 * stale.
 */
export const STALE_OVERSHOOT_SECONDS = 120;

/**
 * Round 56C: seconds without a success after which the tick (and
 * each job/stage) reads stale in JobsStatus. Formula:
 * max(3 x interval, interval + tick budget + overshoot).
 * - 3 intervals is the normal alert bound (two missed ticks of
 *   slack for deploys / a locked-out stretch).
 * - The floor covers the legitimate worst case at the default 60s
 *   interval: next tick starts up to one interval after the last
 *   success and may run the full 8m tick budget (capped 5m outbox
 *   drain + 120s handler overshoot, 209s reconcile-class jobs
 *   inside their 5m cap), so anything tighter would flag a healthy
 *   long tick. At 60s the threshold is 660s; the 3x term only binds
 *   once the interval exceeds ~5 minutes.
 * Stale means overdue against this bound, not proven broken: under
 * sustained load the fairness rotation (round 40C) can legitimately
 * start a given job only once per N ticks, and a locked-out
 * instance never succeeds while another instance runs the jobs
 * (per-process status — alert on ALL instances stale, as with
 * lastSuccessfulTickFinishedAt).
 */
export function staleThresholdSeconds(
  intervalSeconds: number,
  tickBudgetMs: number = TICK_BUDGET_MS,
): number {
  return Math.max(
    3 * intervalSeconds,
    intervalSeconds + tickBudgetMs / 1000 + STALE_OVERSHOOT_SECONDS,
  );
}

function withTimeout(p: Promise<void>, ms: number, label: string): Promise<void> {
  return Promise.race([
    p,
    new Promise<void>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms).unref(),
    ),
  ]);
}

export type TickOutcome =
  | 'ran'
  | 'locked-out'
  | 'skipped-running'
  | 'stopping'
  | 'error';

export interface JobsStatus {
  enabled: boolean;
  running: boolean;
  /**
   * Configured tick interval (JOBS_INTERVAL_SECONDS) while the
   * scheduler is running, else null (round 42C). Together with
   * lastSuccessfulTickFinishedAt this lets a monitor judge tick
   * staleness (e.g. alert when the last successful tick is several
   * intervals old) without hard-coding the deployment's interval.
   */
  intervalSeconds: number | null;
  lastTickStartedAt: string | null;
  lastTickFinishedAt: string | null;
  /**
   * Round 42C: finish time of the last tick that held the advisory
   * lock and ran its stages (outcome 'ran'). lastTickFinishedAt
   * alone masks a stall: it advances on 'error' ticks (e.g. DB
   * down) and 'locked-out' ticks too, so a process whose ticks
   * keep failing looked freshly ticked. Null until the first
   * successful tick. Per-process: in a multi-instance deployment a
   * locked-out instance legitimately has an old/null value while
   * another instance runs the jobs — alert on ALL instances stale,
   * not one. A dead process serves no status at all; that still
   * needs an external uptime check.
   */
  lastSuccessfulTickFinishedAt: string | null;
  lastTickOutcome: TickOutcome | null;
  ticksRan: number;
  ticksLockedOut: number;
  ticksErrored: number;
  /** Domain jobs registered via `register`, sorted (round 15: a job
   * that never registered is invisible without this). */
  registeredJobs: string[];
  /**
   * Round 56C staleness surfacing (computed at status() time; the
   * raw stamps above stay for monitors that judge for themselves).
   * secondsSinceLastSuccessfulTick is null until the first
   * successful tick — never a fake 0. staleThresholdSeconds is
   * null while the scheduler is disabled/stopped (no interval to
   * judge against). stale is null when it cannot be judged yet:
   * scheduler disabled, or enabled but never succeeded and still
   * inside the threshold since enable — unknown, not fresh. It
   * turns true once the last success (or, if none, the enable
   * time) is older than the threshold. Per-process, like
   * lastSuccessfulTickFinishedAt: a locked-out instance reads
   * stale while another instance runs the jobs.
   */
  secondsSinceLastSuccessfulTick: number | null;
  staleThresholdSeconds: number | null;
  stale: boolean | null;
  /**
   * Round 56C: per-job/stage success tracking, sorted by name —
   * every registered domain job plus the two built-in stages
   * (outbox.drain, cleanup.expired), which registeredJobs never
   * listed. Before this, a domain job throwing on every tick was
   * invisible in status: stage failures are isolated, so the tick
   * still counted as 'ran' and lastSuccessfulTickFinishedAt kept
   * advancing. Success = the invocation settled fulfilled (an
   * abandoned over-timeout invocation that later fulfils stamps
   * then; one that never settles leaves running=true and goes
   * stale). Same stale semantics as the tick fields above, judged
   * from registration/enable time until the first success.
   */
  jobStatuses: JobStatus[];
}

/** One job/stage entry of JobsStatus.jobStatuses (round 56C). */
export interface JobStatus {
  name: string;
  /** An invocation is in flight right now (incl. abandoned ones). */
  running: boolean;
  lastStartedAt: string | null;
  lastSucceededAt: string | null;
  lastFailedAt: string | null;
  /** Null until the first success — never a fake 0. */
  secondsSinceLastSuccess: number | null;
  staleThresholdSeconds: number | null;
  /** Null = not judgeable yet (disabled, or never ran inside the
   * threshold); true = overdue; false = succeeded inside it. */
  stale: boolean | null;
}

/** One batched cleanup table/task (round 38B). */
interface CleanupTask {
  name: string;
  findIds: (limit: number) => Promise<string[]>;
  apply: (ids: string[]) => Promise<number>;
}

interface CleanupTaskResult {
  processed: number;
  /** Hit the per-tick batch cap with a full last batch. */
  capped: boolean;
  /** Deadline passed before the table drained. */
  deadlineHit: boolean;
}

/**
 * In-process scheduled jobs (no Redis): outbox drain, expired-token
 * cleanup, export expiry. A Postgres transaction-scoped advisory lock
 * (pg_try_advisory_xact_lock, held for the whole tick transaction on ONE
 * pooled connection) makes the tick safe across multiple instances —
 * unlike a session lock taken/released through the pool, which can land
 * on different connections and silently not exclude anyone.
 * Domain jobs (hold/waitlist expiry, reminders) register via `register`.
 * Note: registered jobs run inside the lock transaction's lifetime but use
 * their own connections; the lock only excludes other ticks. The tick
 * budget (above) keeps that lifetime inside the lock transaction.
 *
 * Shutdown (round-6): onModuleDestroy clears the timer, refuses new
 * ticks, and waits (bounded) for an in-flight tick so the outbox drain
 * is not cut mid-delivery by Prisma disconnecting underneath it. A tick
 * that exceeds the wait is abandoned — claimed outbox events are
 * reclaimed after the stale window by whichever instance runs next.
 */
@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private timer: NodeJS.Timeout | null = null;
  private initialTimer: NodeJS.Timeout | null = null;
  /** Cleanup abandoned by its timeout must not overlap itself. */
  private cleanupInFlight = false;
  private running = false;
  private stopping = false;
  private currentTick: Promise<TickOutcome> | null = null;
  private enabled = false;
  private intervalSeconds: number | null = null;
  /** When the scheduler last transitioned to enabled (round 56C:
   * the never-succeeded staleness epoch). */
  private enabledAt: Date | null = null;
  /** Per-job/stage stamps (round 56C; see JobsStatus.jobStatuses). */
  private readonly jobStats = new Map<
    string,
    {
      registeredAt: Date;
      lastStartedAt: Date | null;
      lastSucceededAt: Date | null;
      lastFailedAt: Date | null;
    }
  >();
  private outboxInFlight = false;
  private lastTickStartedAt: Date | null = null;
  private lastTickFinishedAt: Date | null = null;
  private lastSuccessfulTickFinishedAt: Date | null = null;
  private lastTickOutcome: TickOutcome | null = null;
  private ticksRan = 0;
  private ticksLockedOut = 0;
  private ticksErrored = 0;
  private readonly extraJobs = new Map<
    string,
    (now: Date) => Promise<void>
  >();
  /**
   * Fairness rotation (round 40C): index into the stage list
   * (domain jobs in registration order, cleanup last) that starts
   * the next tick. Advances by one per lock-holding tick.
   */
  private rotationOffset = 0;
  private lastClockSkewWarnAtMs = 0;
  /**
   * Jobs whose previous invocation is still running (round 12). A job
   * that exceeds its timeout is abandoned by the tick but keeps
   * running in the background; without this guard the next tick
   * started the same job again, overlapping two invocations of e.g.
   * the gift-card resend / hold-expiry sweep. The guard clears when
   * the abandoned invocation finally settles.
   */
  private readonly inFlightJobs = new Set<string>();
  private lastDeadLetterWarnAtMs = 0;
  /** Overridable in tests; production values are the constants above. */
  private jobTimeoutMs = JOB_TIMEOUT_MS;
  private tickBudgetMs = TICK_BUDGET_MS;
  private cleanupBatchSize = CLEANUP_BATCH_SIZE;
  private cleanupMaxBatchesPerTable = CLEANUP_MAX_BATCHES_PER_TABLE;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {
    // Built-in stages get status entries from construction, so
    // jobStatuses is complete even before the first tick (56C).
    this.ensureJobStats(OUTBOX_STAGE_NAME);
    this.ensureJobStats(CLEANUP_STAGE_NAME);
  }

  /**
   * Register a domain job. The tick passes a DB-anchored `now`
   * (round 40C): jobs making expiry/scheduled-time decisions should
   * use it instead of `new Date()` so every instance decides against
   * the one DB clock, the same clock outbox claiming uses. Jobs that
   * ignore the argument keep the instance clock.
   */
  register(name: string, job: (now: Date) => Promise<void>): void {
    const existing = this.extraJobs.get(name);
    if (existing && existing !== job) {
      // Re-init re-registering the same closure is fine; a DIFFERENT
      // job under an existing name silently loses one of the two.
      this.logger.warn({
        event: 'jobs.register_overwrite',
        job: name,
      });
    }
    this.extraJobs.set(name, job);
    this.ensureJobStats(name);
  }

  /** Stats entry for a job/stage, created on first sight (round
   * 56C). Re-registration keeps the existing stamps. */
  private ensureJobStats(name: string) {
    let stats = this.jobStats.get(name);
    if (!stats) {
      stats = {
        registeredAt: new Date(),
        lastStartedAt: null,
        lastSucceededAt: null,
        lastFailedAt: null,
      };
      this.jobStats.set(name, stats);
    }
    return stats;
  }

  registeredJobNames(): string[] {
    return [...this.extraJobs.keys()].sort();
  }

  onModuleInit(): void {
    if (!this.config.get('JOBS_ENABLED', { infer: true })) {
      this.logger.log('Scheduled jobs disabled (JOBS_ENABLED=false).');
      return;
    }
    // Idempotent re-init (round 15): a second init previously leaked
    // the first interval (timer overwritten, never cleared) and a
    // destroy->init cycle left `stopping` set so no tick ever ran.
    this.stopping = false;
    if (!this.enabled) this.enabledAt = new Date();
    this.enabled = true;
    if (this.timer) clearInterval(this.timer);
    if (this.initialTimer) clearTimeout(this.initialTimer);
    const intervalMs =
      this.config.get('JOBS_INTERVAL_SECONDS', { infer: true }) * 1000;
    this.intervalSeconds = intervalMs / 1000;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
    this.initialTimer = setTimeout(
      () => void this.tick(),
      INITIAL_TICK_DELAY_MS,
    );
    this.initialTimer.unref();
    this.logger.log(`Scheduled jobs every ${intervalMs / 1000}s.`);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.enabled = false;
    this.intervalSeconds = null;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.currentTick) {
      const outcome = await Promise.race([
        this.currentTick.then(() => 'finished' as const),
        new Promise<'timeout'>((resolve) =>
          setTimeout(() => resolve('timeout'), SHUTDOWN_TICK_WAIT_MS).unref(),
        ),
      ]);
      this.logger.log({
        event: 'jobs.shutdown_wait',
        outcome,
        waitedUpToMs: SHUTDOWN_TICK_WAIT_MS,
      });
    }
  }

  status(): JobsStatus {
    const nowMs = Date.now();
    const threshold =
      this.enabled && this.intervalSeconds !== null
        ? staleThresholdSeconds(this.intervalSeconds, this.tickBudgetMs)
        : null;
    const secondsSince = (at: Date | null): number | null =>
      at === null
        ? null
        : Math.max(0, Math.floor((nowMs - at.getTime()) / 1000));
    // Round 56C: judge staleness from the last success; before the
    // first success judge from the epoch (enable/registration) but
    // report null — unknown — until the threshold passes, never a
    // fake-fresh false.
    const judgeStale = (
      lastSucceededAt: Date | null,
      epoch: Date | null,
    ): boolean | null => {
      if (threshold === null) return null;
      if (lastSucceededAt !== null) {
        return nowMs - lastSucceededAt.getTime() > threshold * 1000;
      }
      if (epoch !== null && nowMs - epoch.getTime() > threshold * 1000) {
        return true;
      }
      return null;
    };
    const jobStatuses: JobStatus[] = [...this.jobStats.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, stats]) => ({
        name,
        running:
          this.inFlightJobs.has(name) ||
          (name === CLEANUP_STAGE_NAME && this.cleanupInFlight) ||
          (name === OUTBOX_STAGE_NAME && this.outboxInFlight),
        lastStartedAt: stats.lastStartedAt?.toISOString() ?? null,
        lastSucceededAt: stats.lastSucceededAt?.toISOString() ?? null,
        lastFailedAt: stats.lastFailedAt?.toISOString() ?? null,
        secondsSinceLastSuccess: secondsSince(stats.lastSucceededAt),
        staleThresholdSeconds: threshold,
        stale: judgeStale(
          stats.lastSucceededAt,
          // A job registered before the scheduler enabled has not
          // had a chance to run until enable; one registered after
          // counts from registration.
          this.enabledAt !== null &&
            this.enabledAt.getTime() > stats.registeredAt.getTime()
            ? this.enabledAt
            : stats.registeredAt,
        ),
      }));
    return {
      enabled: this.enabled,
      running: this.running,
      intervalSeconds: this.intervalSeconds,
      lastTickStartedAt: this.lastTickStartedAt?.toISOString() ?? null,
      lastTickFinishedAt: this.lastTickFinishedAt?.toISOString() ?? null,
      lastSuccessfulTickFinishedAt:
        this.lastSuccessfulTickFinishedAt?.toISOString() ?? null,
      lastTickOutcome: this.lastTickOutcome,
      ticksRan: this.ticksRan,
      ticksLockedOut: this.ticksLockedOut,
      ticksErrored: this.ticksErrored,
      registeredJobs: this.registeredJobNames(),
      secondsSinceLastSuccessfulTick: secondsSince(
        this.lastSuccessfulTickFinishedAt,
      ),
      staleThresholdSeconds: threshold,
      stale: judgeStale(this.lastSuccessfulTickFinishedAt, this.enabledAt),
      jobStatuses,
    };
  }

  async tick(): Promise<TickOutcome> {
    if (this.stopping) return 'stopping';
    if (this.running) return 'skipped-running';
    this.running = true;
    this.lastTickStartedAt = new Date();
    const deadlineMs = Date.now() + this.tickBudgetMs;
    const run = (async (): Promise<TickOutcome> => {
      try {
        // Assigned inside the transaction closure; widen past narrowing.
        let outcome: TickOutcome = 'ran' as TickOutcome;
        await this.prisma.$transaction(
          async (tx) => {
            // Round 40C clock source: DB now() rides the lock query
            // (no extra round trip). tickNow() anchors that DB instant
            // to elapsed instance time, so domain jobs and cleanup
            // decide expiry/scheduled times against the DB clock --
            // the clock outbox claiming already used -- without the
            // value going stale over a multi-minute tick. Before this,
            // a skewed instance expired holds/orders early or late by
            // its skew, and instances disagreed with each other.
            // Residual instance-clock uses inside job bodies (stamps
            // like cancelledAt, nested new Date() checks) shift only
            // those stamps, not the selection predicates threaded
            // with tickNow(). A missing/invalid dbNow (partial mocks)
            // falls back to the instance clock with no warning.
            //
            // Round 52C anchored-clock audit — bounded residuals,
            // deliberately not "fixed" to one domain: (1) TTL/expiry
            // instants written by request paths on the instance
            // clock (idempotency + dedupe expiresAt, auth/staff
            // tokens, sessions, invitations, code-attempt resetAt,
            // export expiresAt, media deletedAt, hold deadlines)
            // are read back on the instance clock by those paths
            // but purged/flipped here against anchored now, so
            // purge/flip timing shifts by exactly the instance/DB
            // skew — the same skew that already shifts the
            // instance-side decision; windows are minutes-to-days
            // against NTP discipline plus the 5s skew warning
            // below. (2) In-memory durations (tick/job/outbox
            // deadlines and budgets, warn throttles, public cache
            // TTL) are instance-elapsed on both sides and never
            // compared to an anchored instant. (3) Claim leases
            // whose stamp is writer-instance time (gift delivery
            // PENDING, webhook processingStartedAt, idempotency /
            // dedupe in-progress updatedAt) are aged on the
            // instance clock so an anchored reader can never steal
            // a fresh claim by the skew. What was NOT bounded —
            // anchored selection followed by a nested instance
            // decision, and DB-domain stamps computed from raw
            // Date.now() — is fixed in gift-cards/events/outbox/
            // payments (round 52C).
            const instanceBeforeMs = Date.now();
            const rows = await tx.$queryRaw<
              Array<{ locked: boolean; dbNow?: Date | string }>
            >`
              SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCK_KEY}) AS locked,
                     now() AS "dbNow"`;
            const instanceAfterMs = Date.now();
            if (rows[0]?.locked !== true) {
              // Another instance holds the tick lock: do no work at all.
              outcome = 'locked-out';
              return;
            }
            const dbNowMs =
              rows[0]?.dbNow instanceof Date
                ? rows[0].dbNow.getTime()
                : typeof rows[0]?.dbNow === 'string'
                  ? Date.parse(rows[0].dbNow)
                  : Number.NaN;
            const instanceMidMs = (instanceBeforeMs + instanceAfterMs) / 2;
            const clockOffsetMs = Number.isFinite(dbNowMs)
              ? dbNowMs - instanceMidMs
              : 0;
            const tickNow = (): Date => new Date(Date.now() + clockOffsetMs);
            if (
              Number.isFinite(dbNowMs) &&
              Math.abs(clockOffsetMs) > CLOCK_SKEW_WARN_MS &&
              Date.now() - this.lastClockSkewWarnAtMs >=
                CLOCK_SKEW_WARN_INTERVAL_MS
            ) {
              this.lastClockSkewWarnAtMs = Date.now();
              this.logger.warn({
                event: 'jobs.clock_skew',
                skewMs: Math.round(clockOffsetMs),
                dbNow: new Date(dbNowMs).toISOString(),
                instanceNow: new Date(instanceMidMs).toISOString(),
              });
            }
            // Each stage is isolated: a failing outbox drain must not
            // skip cleanup/domain jobs for the whole interval (and vice
            // versa). Failures are logged; the next tick retries.
            try {
              // Round 40C fairness: the outbox keeps its first slot
              // (existing priority: guest/staff notifications) but is
              // capped at one job-timeout of the tick, like cleanup
              // (round 38B) and every registered job. Before this it
              // could claim until the whole tick budget was gone, so
              // a sustained backlog starved cleanup and every domain
              // job on every tick. drain() checks the deadline before
              // claiming each event, so overshoot is at most one
              // in-flight event's delivery (one handler timeout:
              // 30s default, 120s for notification handlers since
              // round 41B — 5m stage cap + 120s overshoot stays
              // inside the 8m tick budget).
              const outboxDeadlineMs = Math.min(
                deadlineMs,
                Date.now() + this.jobTimeoutMs,
              );
              const outboxStats = this.ensureJobStats(OUTBOX_STAGE_NAME);
              outboxStats.lastStartedAt = new Date();
              this.outboxInFlight = true;
              const outbox = await this.outbox.drain(50, outboxDeadlineMs);
              // Per-event failures are counted inside drain(); the
              // stage succeeds when the drain itself completes (56C).
              outboxStats.lastSucceededAt = new Date();
              if (outbox.sent || outbox.failed || outbox.dead) {
                this.logger.log({ event: 'jobs.outbox_drain', ...outbox });
              }
              // Round 37C: dead-letter alerting. The transition logs
              // once (outbox.dead_letter) and the admin metrics view
              // shows the count only if someone polls it, so letters
              // dead before a restart were invisible. Re-warn hourly
              // while any sit unretried. Best-effort: a counts query
              // failure must not fail the drain stage.
              if (
                Date.now() - this.lastDeadLetterWarnAtMs >=
                DEAD_LETTER_WARN_INTERVAL_MS
              ) {
                this.lastDeadLetterWarnAtMs = Date.now();
                const counts =
                  typeof this.outbox.statusCounts === 'function'
                    ? await this.outbox.statusCounts().catch(() => null)
                    : null;
                const deadLetters = counts?.DEAD_LETTER ?? 0;
                if (deadLetters > 0) {
                  this.logger.warn({
                    event: 'jobs.outbox_dead_letters_pending',
                    deadLetters,
                  });
                }
              }
            } catch (err) {
              this.ensureJobStats(OUTBOX_STAGE_NAME).lastFailedAt =
                new Date();
              this.logger.error({
                event: 'jobs.outbox_drain_failed',
                error: redactString(
                  err instanceof Error ? err.message : String(err),
                ),
              });
            } finally {
              this.outboxInFlight = false;
            }
            // Fairness (round 40C). Worst case per stage from the
            // caps: outbox one job-timeout (5m, above), cleanup one
            // job-timeout (5m), each domain job one job-timeout (5m)
            // -- with 12 domain jobs (round 47B added media purge
            // to round 42's 11) that is 70m of capped work for
            // an 8m tick budget, so under sustained load only the
            // first one or two stages after the outbox start. The
            // old fixed order (outbox, cleanup, domain jobs in
            // registration order) therefore starved tail jobs
            // indefinitely, and cleanup -- pure retention work --
            // ran ahead of every domain job.
            //
            // Now cleanup is the last stage of the base list and the
            // whole list (domain jobs + cleanup) rotates its start
            // offset by one per lock-holding tick. Ordering
            // guarantee: the outbox stage is capped at one
            // job-timeout, leaving tickBudget - jobTimeout (3m at
            // production caps) so at least the first rotated stage
            // always starts (unless it is still running from an
            // abandoned invocation, in which case it is not starved
            // -- it is running -- and the next stage starts).
            // The first slot cycles through the whole list, so in
            // every window of (number of stages) lock-holding ticks
            // each domain job and cleanup either starts or is still
            // running from a start inside the window, even if every
            // stage consumes its full cap every tick; stages that
            // finish early only let more stages run sooner. Per-job
            // timeouts (clamped to remaining budget) and the
            // in-flight overlap guards are unchanged. Jobs must not
            // depend on running before/after another job in the same
            // tick -- they already could not, since budget exhaustion
            // could skip the later one entirely.
            const stages: Array<{
              name: string;
              run: (remainingMs: number) => Promise<void>;
            }> = [
              ...[...this.extraJobs].map(([name, job]) => ({
                name,
                run: async (remainingMs: number): Promise<void> => {
                  if (this.inFlightJobs.has(name)) {
                    this.logger.warn({
                      event: 'jobs.job_still_running',
                      job: name,
                    });
                    return;
                  }
                  this.inFlightJobs.add(name);
                  const stats = this.ensureJobStats(name);
                  stats.lastStartedAt = new Date();
                  // Round 15: a job that throws synchronously (before
                  // returning its promise) previously escaped the
                  // per-job try, aborted the tick transaction and
                  // skipped every later job.
                  let invocation: Promise<void>;
                  try {
                    invocation = job(tickNow());
                  } catch (err) {
                    invocation = Promise.reject(
                      err instanceof Error ? err : new Error(String(err)),
                    );
                  }
                  // Round 56C: stamp the settle, not the timeout
                  // race — an abandoned invocation that later
                  // fulfils is a (late) success, one that rejects
                  // is a failure, one that never settles stays
                  // running and goes stale.
                  void invocation.then(
                    () => {
                      stats.lastSucceededAt = new Date();
                    },
                    () => {
                      stats.lastFailedAt = new Date();
                    },
                  );
                  void invocation
                    .catch(() => undefined)
                    .finally(() => this.inFlightJobs.delete(name));
                  try {
                    await withTimeout(
                      invocation,
                      Math.min(this.jobTimeoutMs, remainingMs),
                      `Job "${name}"`,
                    );
                  } catch (err) {
                    this.logger.error({
                      event: 'jobs.job_failed',
                      job: name,
                      error: redactString(
                        err instanceof Error ? err.message : String(err),
                      ),
                    });
                  }
                },
              })),
              {
                name: CLEANUP_STAGE_NAME,
                run: async (remainingMs: number): Promise<void> => {
                  // Round 15: an abandoned (timed-out) cleanup kept
                  // running, and the next tick started a second one
                  // over the same predicates -- the domain-job guard,
                  // applied to the built-in stage too.
                  if (this.cleanupInFlight) {
                    this.logger.warn({
                      event: 'jobs.job_still_running',
                      job: CLEANUP_STAGE_NAME,
                    });
                    return;
                  }
                  try {
                    // Bounded by the tick budget (round 12): cleanup
                    // was the one stage with no timeout, so a hung
                    // cleanup could outlive the advisory-lock
                    // transaction and let another instance start an
                    // overlapping tick. The deletes are idempotent,
                    // so abandoning a slow cleanup is safe.
                    // Round 38B: cleanup gets at most one
                    // job-timeout of the tick (like every registered
                    // job), not the whole remaining budget, and is
                    // told its deadline so the batch loop stops
                    // starting batches there instead of only being
                    // abandoned by the timeout race.
                    const cleanupTimeoutMs = Math.min(
                      remainingMs,
                      this.jobTimeoutMs,
                    );
                    this.cleanupInFlight = true;
                    const cleanupStats =
                      this.ensureJobStats(CLEANUP_STAGE_NAME);
                    cleanupStats.lastStartedAt = new Date();
                    const cleanup = this.cleanupExpired(
                      tickNow(),
                      Date.now() + cleanupTimeoutMs,
                    );
                    // Round 56C settle stamps, as for domain jobs.
                    // Per-table failures are isolated inside
                    // cleanupExpired, so fulfilment = sweep done.
                    void cleanup.then(
                      () => {
                        cleanupStats.lastSucceededAt = new Date();
                      },
                      () => {
                        cleanupStats.lastFailedAt = new Date();
                      },
                    );
                    void cleanup
                      .catch(() => undefined)
                      .finally(() => {
                        this.cleanupInFlight = false;
                      });
                    await withTimeout(cleanup, cleanupTimeoutMs, 'Cleanup');
                  } catch (err) {
                    this.logger.error({
                      event: 'jobs.cleanup_failed',
                      error: redactString(
                        err instanceof Error ? err.message : String(err),
                      ),
                    });
                  }
                },
              },
            ];
            const offset = this.rotationOffset % stages.length;
            this.rotationOffset = (offset + 1) % stages.length;
            const rotated = [
              ...stages.slice(offset),
              ...stages.slice(0, offset),
            ];
            for (const [index, stage] of rotated.entries()) {
              const remainingMs = deadlineMs - Date.now();
              if (remainingMs <= 0) {
                this.logger.warn({
                  event: 'jobs.tick_budget_exhausted',
                  skippedJob: stage.name,
                  skippedJobs: rotated.slice(index).map((s) => s.name),
                });
                break;
              }
              await stage.run(remainingMs);
            }
          },
          // Lock transaction only holds the advisory lock; its timeout
          // sits above TICK_BUDGET_MS so the lock cannot lapse mid-tick.
          { timeout: LOCK_TX_TIMEOUT_MS, maxWait: 10_000 },
        );
        if (outcome === 'locked-out') this.ticksLockedOut++;
        else this.ticksRan++;
        return outcome;
      } catch (err) {
        // DB down etc.: log and retry next tick; never crash the process.
        this.ticksErrored++;
        this.logger.warn({
          event: 'jobs.tick_skipped',
          error: redactString(err instanceof Error ? err.message : String(err)),
        });
        return 'error';
      }
    })();
    this.currentTick = run;
    let outcome: TickOutcome | null = null;
    try {
      outcome = await run;
      this.lastTickOutcome = outcome;
      return outcome;
    } finally {
      this.running = false;
      this.lastTickFinishedAt = new Date();
      // Round 42C: only a lock-holding completed tick counts as
      // successful; 'error'/'locked-out' finishes must not mask a
      // stall (see JobsStatus.lastSuccessfulTickFinishedAt).
      if (outcome === 'ran') {
        this.lastSuccessfulTickFinishedAt = this.lastTickFinishedAt;
      }
      if (this.currentTick === run) this.currentTick = null;
    }
  }

  /**
   * Expired-row cleanup, batched per table (round 38B; see the
   * CLEANUP_* constants). Eligibility is EXACTLY the pre-38B
   * predicates against one fixed `now` captured by the caller: rows
   * expiring mid-cleanup wait for the next tick, boundary comparisons
   * (lt vs lte) are unchanged, and the predicate is re-checked in the
   * apply statement so a row that changed between the id select and
   * the delete/update (e.g. an invitation accepted in between) is
   * never touched. There is no cross-table atomicity to preserve:
   * the statements touch disjoint tables/statuses (the ExportJob
   * flips and the round-46C export-row retention key on disjoint
   * statuses/fileUrl states; likewise the Invitation flip vs
   * retention and the two StaffInvite deletes), so each batch
   * commits on its own and a failure on one table no longer rolls
   * back — or blocks — the others; the next tick retries it.
   *
   * Batching bounds rows locked/deleted per statement, NOT scan
   * cost: several predicates still have no usable index and seq-scan
   * until migration 0008 (owner decision; not created here). The
   * unindexed predicates, with the index each wants:
   *   - PasswordResetToken   expiresAt < now          -> (expiresAt)
   *   - EmailVerificationToken expiresAt < now        -> (expiresAt)
   *   - AuthSession revokedAt < cutoff OR expiresAt < cutoff
   *     (existing (userId, revokedAt) cannot serve either branch)
   *                                                   -> (revokedAt) + (expiresAt)
   *   - RefreshToken         expiresAt < now          -> (expiresAt)
   *     (existing (userId, expiresAt): expiresAt not leading)
   *   - Invitation  status = PENDING AND expiresAt < now
   *                                                   -> (status, expiresAt)
   *   - StaffInvite expiresAt < now AND acceptedAt IS NULL
   *                                                   -> (expiresAt)
   *   - OutboxEvent status = SENT AND processedAt < cutoff
   *                                                   -> (status, processedAt)
   *   - NotificationLog status IN (SENT, STUBBED, SKIPPED_NO_CONSENT)
   *     AND createdAt < cutoff (existing (channel, status, createdAt):
   *     channel not in predicate)                     -> (status, createdAt)
   *   - Invitation status IN (EXPIRED, REVOKED) AND updatedAt < cutoff
   *     (existing (email, status) cannot serve it)    -> (status, updatedAt)
   *   - StaffInvite acceptedAt NOT NULL AND expiresAt < cutoff
   *                                                   -> (expiresAt)
   * Already indexed, no 0008 entry needed: IdempotencyRecord
   * (expiresAt), ExportJob (expiresAt) and (status, createdAt) —
   * the round-46C export-row retention rides the latter —
   * CodeVerificationAttempt (resetAt).
   * Same 0008 bucket, outside cleanupExpired: the round-47B media
   * purge selects UploadAsset deletedAt < cutoff ORDER BY deletedAt
   * with no index on the table at all -> (deletedAt).
   *
   * Round 46C retention audit — deliberately NOT deleted here
   * (owner policy decision required before any window is set):
   *   - StripeEvent (processed): the row IS the webhook replay
   *     guard (stripeEventId unique; redelivery of a processed
   *     event is a no-op). Deleting it re-opens reprocessing of a
   *     redelivered/resent event — payment CASes mostly absorb it,
   *     but mismatch alerts would re-fire. A >=90d window (past
   *     Stripe's own retry/resend horizon and the dedupe TTL)
   *     would be the safe shape IF the owner accepts that a
   *     >90d manual resend reprocesses; payload also carries
   *     guest PII, so indefinite keep is a privacy cost too.
   *   - OutboxEvent DEAD_LETTER / FAILED: admin retry + diagnostics
   *     (hourly dead-letter warning counts them); payload PII.
   *     Safe shape if owner agrees: DEAD_LETTER older than the
   *     90d dedupe TTL, never FAILED (retry-scheduled).
   *   - NotificationLog FAILED / QUEUED: admin-retryable /
   *     flush-claimed (see task below); FAILED is the notification
   *     dead letter, same owner call as outbox DEAD_LETTER.
   *   - AuditLog: business/legal record AND the reconciliation
   *     alert-throttle store (24h lookback). Any window is an
   *     owner/legal retention policy, not an operational one.
   *   - UploadAsset unattached (live rows): "unattached" cannot be
   *     proven (URLs are copied into content), so live rows are
   *     never deleted here or anywhere. Soft-deleted rows are
   *     handled since round 47B by the media module's
   *     media.purge-deleted-assets job: past a 24h grace it retries
   *     the file delete and hard-deletes the row only once the
   *     file is confirmed gone, so the publicId pointer is never
   *     dropped ahead of the file.
   *   - ConsentRecord: latest row per identity IS the consent
   *     state; deleting history breaks withdrawal proof.
   *   - Business/legal history (orders, reservations, waitlist,
   *     enquiries, contact messages, newsletter, reviews, event
   *     bookings, payments/refunds/attempts, gift-card + loyalty
   *     ledgers, reservation history/notes, job applications):
   *     kept; anonymize/careers-resume/exports-file purges already
   *     bound their PII. Login attempts are counters on User
   *     (failedLoginCount/lockedUntil), not rows — nothing grows.
   */
  private async cleanupExpired(
    now: Date,
    deadlineMs: number,
  ): Promise<void> {
    const sessionCutoff = new Date(now.getTime() - AUTH_SESSION_RETENTION_MS);
    const staleExportCutoff = new Date(now.getTime() - 60 * 60_000);
    const outboxCutoff = new Date(now.getTime() - OUTBOX_SENT_RETENTION_MS);
    const notificationLogCutoff = new Date(
      now.getTime() - NOTIFICATION_LOG_RETENTION_MS,
    );
    const exportJobCutoff = new Date(now.getTime() - EXPORT_JOB_RETENTION_MS);
    const invitationCutoff = new Date(now.getTime() - INVITATION_RETENTION_MS);
    const staffInviteCutoff = new Date(
      now.getTime() - STAFF_INVITE_RETENTION_MS,
    );
    const prisma = this.prisma;
    // Each task: select one batch of eligible ids, then apply to
    // those ids with the same predicate re-checked. Task order is
    // the pre-38B statement order.
    const tasks: CleanupTask[] = [
      {
        name: 'passwordResetToken',
        findIds: async (limit) =>
          (
            await prisma.passwordResetToken.findMany({
              where: { expiresAt: { lt: now } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.passwordResetToken.deleteMany({
              where: { id: { in: ids }, expiresAt: { lt: now } },
            })
          ).count,
      },
      {
        name: 'emailVerificationToken',
        findIds: async (limit) =>
          (
            await prisma.emailVerificationToken.findMany({
              where: { expiresAt: { lt: now } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.emailVerificationToken.deleteMany({
              where: { id: { in: ids }, expiresAt: { lt: now } },
            })
          ).count,
      },
      {
        name: 'idempotencyRecord',
        findIds: async (limit) =>
          (
            await prisma.idempotencyRecord.findMany({
              where: { expiresAt: { lt: now } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.idempotencyRecord.deleteMany({
              where: { id: { in: ids }, expiresAt: { lt: now } },
            })
          ).count,
      },
      {
        // AuthSession retention purge: long-revoked / long-expired
        // sessions. Recently revoked rows are kept for refresh-reuse
        // detection.
        name: 'authSession',
        findIds: async (limit) =>
          (
            await prisma.authSession.findMany({
              where: {
                OR: [
                  { revokedAt: { lt: sessionCutoff } },
                  { expiresAt: { lt: sessionCutoff } },
                ],
              },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.authSession.deleteMany({
              where: {
                id: { in: ids },
                OR: [
                  { revokedAt: { lt: sessionCutoff } },
                  { expiresAt: { lt: sessionCutoff } },
                ],
              },
            })
          ).count,
      },
      {
        // Round 15: flip status only, KEEP fileUrl: nulling fileUrl
        // here hid the file from exports.purge-expired (which keys
        // on fileUrl) and the PII export file was orphaned on disk
        // forever. The purge job deletes the file, then nulls the
        // pointer. Round 40C: cleanup rotates with the domain jobs,
        // so either order occurs; purge also matches COMPLETED rows,
        // so it finds the file whether or not this flip ran first.
        name: 'exportJob.completed-expired',
        findIds: async (limit) =>
          (
            await prisma.exportJob.findMany({
              where: { status: 'COMPLETED', expiresAt: { lt: now } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.exportJob.updateMany({
              where: {
                id: { in: ids },
                status: 'COMPLETED',
                expiresAt: { lt: now },
              },
              data: { status: 'EXPIRED' },
            })
          ).count,
      },
      {
        // Export generation is synchronous: PENDING/RUNNING older
        // than an hour is a crashed process, never a live job.
        name: 'exportJob.stale-running',
        findIds: async (limit) =>
          (
            await prisma.exportJob.findMany({
              where: {
                status: { in: ['PENDING', 'RUNNING'] },
                createdAt: { lt: staleExportCutoff },
              },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.exportJob.updateMany({
              where: {
                id: { in: ids },
                status: { in: ['PENDING', 'RUNNING'] },
                createdAt: { lt: staleExportCutoff },
              },
              data: {
                status: 'FAILED',
                error: 'Export generation did not finish (stale RUNNING job).',
              },
            })
          ).count,
      },
      {
        // Round 15 completeness: expired code-verification buckets
        // were only cleaned opportunistically on a later failure for
        // a different bucket; a quiet table kept hashed phone/code
        // buckets forever.
        name: 'codeVerificationAttempt',
        findIds: async (limit) =>
          (
            await prisma.codeVerificationAttempt.findMany({
              where: { resetAt: { lte: now } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.codeVerificationAttempt.deleteMany({
              where: { id: { in: ids }, resetAt: { lte: now } },
            })
          ).count,
      },
      {
        // Legacy refresh-token rows (superseded by AuthSession).
        name: 'refreshToken',
        findIds: async (limit) =>
          (
            await prisma.refreshToken.findMany({
              where: { expiresAt: { lt: now } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.refreshToken.deleteMany({
              where: { id: { in: ids }, expiresAt: { lt: now } },
            })
          ).count,
      },
      {
        // Staff invitations: PENDING past expiry must reach the
        // EXPIRED state the enum/admin list expect, not sit PENDING.
        name: 'invitation',
        findIds: async (limit) =>
          (
            await prisma.invitation.findMany({
              where: { status: 'PENDING', expiresAt: { lt: now } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.invitation.updateMany({
              where: {
                id: { in: ids },
                status: 'PENDING',
                expiresAt: { lt: now },
              },
              data: { status: 'EXPIRED' },
            })
          ).count,
      },
      {
        // Round 37C: legacy StaffInvite rows (superseded by
        // Invitation, written by no current path) kept invitee email
        // + token hash forever; expired rows are purgeable.
        name: 'staffInvite',
        findIds: async (limit) =>
          (
            await prisma.staffInvite.findMany({
              where: { expiresAt: { lt: now }, acceptedAt: null },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.staffInvite.deleteMany({
              where: {
                id: { in: ids },
                expiresAt: { lt: now },
                acceptedAt: null,
              },
            })
          ).count,
      },
      {
        // SENT outbox payloads carry guest contact details and staff
        // invite tokens; retain 30d for correlation, then purge.
        // DEAD_LETTER rows are kept for admin visibility/retry.
        name: 'outboxEvent',
        findIds: async (limit) =>
          (
            await prisma.outboxEvent.findMany({
              where: { status: 'SENT', processedAt: { lt: outboxCutoff } },
              select: { id: true },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.outboxEvent.deleteMany({
              where: {
                id: { in: ids },
                status: 'SENT',
                processedAt: { lt: outboxCutoff },
              },
            })
          ).count,
      },
      {
        // Round 46C: terminal notification logs (recipient + full
        // body PII) grew unbounded. SENT/STUBBED/SKIPPED_NO_CONSENT
        // older than 90d purge — aligned with the dedupe-proof TTL,
        // so a dead-letter retry inside its dedupe window still
        // finds both the claim and (for payment.alert, whose dedupe
        // also scans SENT/STUBBED log bodies for the Stripe event
        // id) the log proof. QUEUED is never touched (flush claim
        // lease + retry markers live in the row) and FAILED is
        // kept: it is admin-retryable diagnostics, the notification
        // dead letter (owner call, see audit note above).
        name: 'notificationLog',
        findIds: async (limit) =>
          (
            await prisma.notificationLog.findMany({
              where: {
                status: { in: ['SENT', 'STUBBED', 'SKIPPED_NO_CONSENT'] },
                createdAt: { lt: notificationLogCutoff },
              },
              select: { id: true },
              orderBy: { createdAt: 'asc' },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.notificationLog.deleteMany({
              where: {
                id: { in: ids },
                status: { in: ['SENT', 'STUBBED', 'SKIPPED_NO_CONSENT'] },
                createdAt: { lt: notificationLogCutoff },
              },
            })
          ).count,
      },
      {
        // Round 46C: export FILES already purge at expiry (7d), but
        // the ExportJob rows (filters, requester) grew unbounded.
        // Terminal rows older than 90d purge ONLY once fileUrl is
        // null: a non-null pointer is exports.purge-expired's sole
        // handle on the PII file, so deleting the row first would
        // orphan the file on disk forever. COMPLETED rows are
        // excluded outright (file still downloadable / purge
        // pending); the flip tasks above move them to EXPIRED.
        name: 'exportJob.retention',
        findIds: async (limit) =>
          (
            await prisma.exportJob.findMany({
              where: {
                status: { in: ['EXPIRED', 'FAILED'] },
                fileUrl: null,
                createdAt: { lt: exportJobCutoff },
              },
              select: { id: true },
              orderBy: { createdAt: 'asc' },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.exportJob.deleteMany({
              where: {
                id: { in: ids },
                status: { in: ['EXPIRED', 'FAILED'] },
                fileUrl: null,
                createdAt: { lt: exportJobCutoff },
              },
            })
          ).count,
      },
      {
        // Round 46C: EXPIRED/REVOKED invitations (invitee email +
        // token hash) accumulated forever; every consumer reads
        // PENDING only (accept flow, staff list/detail pending
        // lookup) and invite actions are audit-logged, so terminal
        // rows 90d past their last transition (updatedAt stamps the
        // expire flip / revoke) are purgeable. ACCEPTED is kept as
        // staff provenance (owner policy if that ever changes).
        name: 'invitation.retention',
        findIds: async (limit) =>
          (
            await prisma.invitation.findMany({
              where: {
                status: { in: ['EXPIRED', 'REVOKED'] },
                updatedAt: { lt: invitationCutoff },
              },
              select: { id: true },
              orderBy: { updatedAt: 'asc' },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.invitation.deleteMany({
              where: {
                id: { in: ids },
                status: { in: ['EXPIRED', 'REVOKED'] },
                updatedAt: { lt: invitationCutoff },
              },
            })
          ).count,
      },
      {
        // Round 46C: legacy StaffInvite rows that WERE accepted
        // survived the expired-unaccepted purge above forever
        // (invitee email + token hash; no current code reads the
        // table at all). Accepted rows 90d past expiry purge;
        // accepted-but-unexpired rows are untouched.
        name: 'staffInvite.accepted-retention',
        findIds: async (limit) =>
          (
            await prisma.staffInvite.findMany({
              where: {
                acceptedAt: { not: null },
                expiresAt: { lt: staffInviteCutoff },
              },
              select: { id: true },
              orderBy: { expiresAt: 'asc' },
              take: limit,
            })
          ).map((row) => row.id),
        apply: async (ids) =>
          (
            await prisma.staffInvite.deleteMany({
              where: {
                id: { in: ids },
                acceptedAt: { not: null },
                expiresAt: { lt: staffInviteCutoff },
              },
            })
          ).count,
      },
    ];

    for (const [index, task] of tasks.entries()) {
      let result: CleanupTaskResult;
      try {
        result = await this.runCleanupTask(task, deadlineMs);
      } catch (err) {
        // Per-table isolation (round 38B): one table's failure
        // (lock timeout, poison row, missing delegate in a partial
        // mock) must not abort the remaining tables. Batches already
        // applied for this table stay applied; next tick retries.
        this.logger.error({
          event: 'jobs.cleanup_table_failed',
          table: task.name,
          error: redactString(
            err instanceof Error ? err.message : String(err),
          ),
        });
        continue;
      }
      if (result.processed > 0) {
        // Round 46C: retention actually applied is logged per table
        // (previously only capped/deadline/failed were visible, so
        // a purge deleting real rows left no trace).
        this.logger.log({
          event: 'jobs.cleanup_table',
          table: task.name,
          processed: result.processed,
        });
      }
      if (result.capped) {
        // Backlog remains by design; it drains on later ticks. Log
        // so a permanently-capped table (inflow > drain rate, or a
        // predicate that never empties) is visible, not silent.
        this.logger.warn({
          event: 'jobs.cleanup_capped',
          table: task.name,
          processed: result.processed,
          batchSize: this.cleanupBatchSize,
          maxBatchesPerTable: this.cleanupMaxBatchesPerTable,
        });
      }
      if (result.deadlineHit) {
        this.logger.warn({
          event: 'jobs.cleanup_deadline',
          table: task.name,
          processed: result.processed,
          skippedTables: tasks.slice(index + 1).map((t) => t.name),
        });
        break;
      }
    }
  }

  /**
   * Drain one cleanup task in bounded batches: at most
   * cleanupMaxBatchesPerTable batches of cleanupBatchSize ids, and
   * no new batch once the deadline has passed (a batch already in
   * flight is one short statement; the tick's timeout race +
   * cleanupInFlight guard cover a hung one). Stops early when a
   * batch comes back short/empty — the table is drained. No ORDER
   * BY on the id select: eligibility order does not matter, and
   * ordering would force sorting every match (or an index scan over
   * all of them) where an unordered LIMIT can stop at the first
   * batch of matches.
   */
  private async runCleanupTask(
    task: CleanupTask,
    deadlineMs: number,
  ): Promise<CleanupTaskResult> {
    const batchSize = Math.max(1, Math.floor(this.cleanupBatchSize));
    const maxBatches = Math.max(
      1,
      Math.floor(this.cleanupMaxBatchesPerTable),
    );
    let processed = 0;
    for (let batch = 0; batch < maxBatches; batch++) {
      if (Date.now() >= deadlineMs) {
        return { processed, capped: false, deadlineHit: true };
      }
      const ids = await task.findIds(batchSize);
      if (ids.length === 0) {
        return { processed, capped: false, deadlineHit: false };
      }
      processed += await task.apply(ids);
      if (ids.length < batchSize) {
        return { processed, capped: false, deadlineHit: false };
      }
    }
    // Every allowed batch was full: assume backlog remains.
    return { processed, capped: true, deadlineHit: false };
  }
}
