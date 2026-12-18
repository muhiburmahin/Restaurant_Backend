import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { redactString } from '../logging/json-logger';
import {
  getRequestId,
  OUTBOX_REQUEST_ID_KEY,
  runWithRequestId,
  splitOutboxPayload,
} from '../utils/request-context.util';
import { AppError } from '../errors/app-error';
import { buildPageMeta, type PageMeta } from '../dto/pagination.dto';

export type OutboxHandler = (event: {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  /** Originating HTTP request id, when the enqueue happened in one. */
  requestId?: string;
  /**
   * Round 53B: DB-domain "now" for handler time decisions (quiet
   * hours, stale-reminder drops, hold-expiry predicates) — the
   * claim stamp (DB now() at claim) advanced by real elapsed time
   * since the claim started, the same anchored-elapsed clock the
   * drain stamps processedAt/availableAt with (round 52C) and the
   * notifications flush reads via its nowAt() (round 41B). An
   * advancing function, not a snapshot: a handler may run ~120s
   * (notifications) and decide twice (second channel, post-lookup
   * re-check), and a claim-time snapshot would judge the later
   * decision on a clock frozen before the first send. Handlers
   * that ignore it are unaffected (extra field, registration
   * sites unchanged); a handler invoked directly outside drain()
   * receives no anchor from anywhere and must fall back to the
   * instance clock itself — drain() always supplies this.
   */
  nowAt: () => Date;
}) => Promise<void>;

const MAX_ATTEMPTS = 5;
/** A claimed (PROCESSING) event older than this is reclaimable (crashed worker). */
export const OUTBOX_CLAIM_STALE_MS = 10 * 60 * 1000;
/**
 * Default per-handler timeout so one stuck handler cannot stall
 * the drain. Round 41B: a handler whose provider worst case
 * legitimately exceeds this (notifications: bounded SMTP/SMS
 * sends) registers an explicit `timeoutMs` instead of being
 * abandoned mid-send — abandonment marks the event for retry
 * after the 1m backoff while the send is still running, which
 * only the handler's own dedupe/CAS then has to absorb.
 */
export const OUTBOX_HANDLER_TIMEOUT_MS = 30_000;

export function sanitizeOutboxError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactString(raw).slice(0, 500);
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms).unref(),
    ),
  ]);
}

/**
 * Transactional outbox (no Redis/queue): business code enqueues inside its
 * DB transaction; the in-process job drains with exponential backoff and
 * dead-letters after MAX_ATTEMPTS. Domain modules register handlers for
 * their event types (notifications, webhook side-effects).
 *
 * Delivery safety: events are claimed with a PENDING -> PROCESSING status
 * transition inside a `FOR UPDATE SKIP LOCKED` transaction, so concurrent
 * drainers (multiple instances / overlapping ticks) can never deliver the
 * same event twice. Stale PROCESSING claims (crashed worker) are reclaimed.
 *
 * Claim fencing (round2-C14): claiming bumps `updatedAt`, and that value
 * is the claim token — completion/failure updates CAS on
 * (id, status=PROCESSING, updatedAt=claim stamp). If a claim goes stale
 * and another drainer reclaims the event (bumping updatedAt again), the
 * original finisher's CAS matches nothing and cannot overwrite the new
 * owner's state. Events are also claimed one at a time, immediately
 * before delivery, so a long batch can never keep later events sitting
 * in PROCESSING past the stale window to be reclaimed and re-delivered.
 * A later claim always carries a strictly newer stamp: reclaim requires
 * the 10-minute stale window and retry requires the >=1-minute backoff.
 */
@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);
  private readonly handlers = new Map<
    string,
    Array<{ handler: OutboxHandler; timeoutMs?: number }>
  >();
  /** Overridable in tests; production value is OUTBOX_HANDLER_TIMEOUT_MS. */
  private handlerTimeoutMs = OUTBOX_HANDLER_TIMEOUT_MS;
  /**
   * Total delivery budget across ALL handlers for one event (round
   * 19C): each handler had its own 30s timeout, so >20 handlers (or
   * a future handler-count growth) could keep an event PROCESSING
   * past the 10-minute claim stale window and invite a second
   * drainer to reclaim and double-deliver mid-delivery. Bounded
   * safely inside the stale window. Overridable in tests.
   */
  private deliverBudgetMs = OUTBOX_CLAIM_STALE_MS - 60_000;

  constructor(private readonly prisma: PrismaService) {}

  registerHandler(
    eventType: string,
    handler: OutboxHandler,
    opts: { timeoutMs?: number } = {},
  ): void {
    const list = this.handlers.get(eventType) ?? [];
    // Round 12: registering the same handler twice (module re-init /
    // duplicate provider) delivered every event twice. Jobs register
    // by name (overwrite); outbox handlers dedupe by identity.
    if (!list.some((entry) => entry.handler === handler)) {
      // Round 41B: an explicit per-handler timeout (provider-bound
      // handlers) wins over the instance default; a malformed value
      // falls back to the default rather than disabling the bound.
      // The total deliver budget still caps it in drain().
      const timeoutMs =
        typeof opts.timeoutMs === 'number'
        && Number.isFinite(opts.timeoutMs)
        && opts.timeoutMs > 0
          ? opts.timeoutMs
          : undefined;
      list.push({ handler, timeoutMs });
    }
    this.handlers.set(eventType, list);
  }

  /** Event types with at least one handler (round 15 completeness). */
  registeredEventTypes(): string[] {
    return [...this.handlers.keys()].sort();
  }

  async enqueue(
    tx: Prisma.TransactionClient,
    params: {
      aggregateType: string;
      aggregateId: string;
      eventType: string;
      payload: Record<string, unknown>;
    },
  ): Promise<void> {
    const requestId = getRequestId();
    await tx.outboxEvent.create({
      data: {
        aggregateType: params.aggregateType,
        aggregateId: params.aggregateId,
        eventType: params.eventType,
        // Correlation: the originating request id rides in the payload
        // under a reserved key (stripped before handlers see it, and
        // never exposed by the admin dead-letter list).
        payload: (() => {
          // Round 19C: never let a caller-supplied reserved key ride
          // along (correlation spoofing / strict-parser breakage);
          // only the ambient request id, when there is one, is set.
          const { [OUTBOX_REQUEST_ID_KEY]: _caller, ...rest } = params.payload;
          return {
            ...rest,
            ...(requestId ? { [OUTBOX_REQUEST_ID_KEY]: requestId } : {}),
          };
        })() as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Atomically claim up to `batch` due events (SKIP LOCKED).
   * Round 55C index audit: (status, availableAt) serves the
   * PENDING branch and its order; the PROCESSING stale-reclaim
   * branch (status + updatedAt) has no serving index, so the OR
   * can seq-scan as SENT rows accumulate (30-day retention bounds
   * that). Migration 0008 (owner decision): OutboxEvent
   * (status, updatedAt), or a partial index WHERE
   * status = 'PROCESSING' on (updatedAt) — PROCESSING is the
   * smallest status set. Claim-one-at-a-time (3 statements per
   * event in drain) is deliberate handler isolation, not N+1.
   */
  private async claim(batch: number) {
    return this.prisma.$transaction(async (tx) => {
      // Clock-skew safety (round 12): due/stale comparisons and the
      // claim stamp use the DATABASE clock (now()), not this
      // instance's. An instance whose clock jumped forward previously
      // reclaimed in-flight PROCESSING events as "stale" and delivered
      // them a second time; a clock behind delayed retries/reclaims.
      // availableAt defaults and updatedAt stamps from other instances
      // are all compared against the one DB clock now.
      const rows = await tx.$queryRaw<Array<{ id: string; dbNow: Date }>>`
        SELECT id, now() AS "dbNow" FROM "OutboxEvent"
        WHERE (status = 'PENDING' AND "availableAt" <= now())
           OR (status = 'PROCESSING'
               AND "updatedAt" <= now() - (${OUTBOX_CLAIM_STALE_MS} * INTERVAL '1 millisecond'))
        ORDER BY "availableAt" ASC
        LIMIT ${batch}
        FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return [];
      const ids = rows.map((r) => r.id);
      const dbNow =
        rows[0]?.dbNow instanceof Date ? rows[0].dbNow : new Date();
      // Bump updatedAt explicitly: the value read back below is this
      // claim's fencing token (see class doc).
      await tx.outboxEvent.updateMany({
        where: { id: { in: ids } },
        data: { status: 'PROCESSING', updatedAt: dbNow },
      });
      return tx.outboxEvent.findMany({ where: { id: { in: ids } } });
    });
  }

  /**
   * Drain up to `batch` due events. Returns counts for job logging/metrics.
   * `deadlineMs` (epoch, INSTANCE clock — the jobs tick computes it from
   * Date.now()) bounds claiming: the tick passes its budget so a full
   * batch of slow handlers can never outlive the advisory-lock
   * transaction and let another instance start an overlapping tick.
   * Handler budgets below are likewise instance-elapsed durations.
   * Only the persisted stamps (processedAt / retry availableAt) live
   * in the DB clock domain, because claim due/stale compares them
   * against DB now() — those use anchored elapsed (round 52C).
   */
  async drain(
    batch = 50,
    deadlineMs?: number,
  ): Promise<{ sent: number; failed: number; dead: number }> {
    if (!Number.isFinite(batch) || batch < 1) {
      return { sent: 0, failed: 0, dead: 0 };
    }
    batch = Math.min(Math.floor(batch), 500);
    let sent = 0;
    let failed = 0;
    let dead = 0;
    // Claim one event at a time, right before delivering it: claiming
    // the whole batch up front left later events PROCESSING for the
    // sum of all earlier handler times (50 x 30s > stale window),
    // inviting a second drainer to reclaim and double-deliver them.
    for (let claimedCount = 0; claimedCount < batch; claimedCount++) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      const claimStartedRealMs = Date.now();
      const [event] = await this.claim(1);
      if (!event) break;
      // Round 52C anchored elapsed: event.updatedAt is the DB claim
      // stamp, so DB-domain "now" at completion/failure is that stamp
      // plus real elapsed time since the claim started (the tickNow /
      // flush nowAt pattern). The old Math.max(Date.now(), claimStamp)
      // mixed domains: with the DB ahead of this instance and a
      // handler that ran longer than the backoff, availableAt landed
      // in the DB's past and the retry backoff was skipped entirely;
      // with the instance ahead, backoff was extended by the skew and
      // processedAt was stamped in the DB's future. A missing/invalid
      // claim stamp (partial mocks) falls back to the instance clock.
      const claimStampMs =
        event.updatedAt instanceof Date
          ? event.updatedAt.getTime()
          : Number.NaN;
      const anchoredNowMs = (): number =>
        Number.isFinite(claimStampMs)
          ? claimStampMs + (Date.now() - claimStartedRealMs)
          : Date.now();
      const eventHandlers = this.handlers.get(event.eventType);
      try {
        if (!eventHandlers || eventHandlers.length === 0) {
          throw new Error(`No outbox handler registered for ${event.eventType}`);
        }
        const { payload, requestId } = splitOutboxPayload(event.payload);
        const deliver = async (): Promise<void> => {
          const deliverDeadline = Date.now() + this.deliverBudgetMs;
          for (const entry of eventHandlers) {
            const remainingMs = deliverDeadline - Date.now();
            if (remainingMs <= 0) {
              throw new Error(
                `Outbox delivery for ${event.eventType} exceeded its total budget`,
              );
            }
            await withTimeout(
              entry.handler({
                id: event.id,
                aggregateType: event.aggregateType,
                aggregateId: event.aggregateId,
                eventType: event.eventType,
                payload,
                requestId,
                // Round 53B: every handler for this event shares
                // the one claim anchor (above), so sequential
                // handlers decide on the same DB-domain clock the
                // completion/failure stamps use. The anchor
                // overstates DB now by at most the claim
                // transaction's duration (claimStartedRealMs
                // precedes the claim query), as in round 52C.
                nowAt: () => new Date(anchoredNowMs()),
              }),
              Math.min(entry.timeoutMs ?? this.handlerTimeoutMs, remainingMs),
              `Outbox handler for ${event.eventType}`,
            );
          }
        };
        // Re-open the originating request's correlation scope so handler
        // logs/audit/follow-up outbox rows carry the same request id.
        if (requestId) await runWithRequestId(requestId, deliver);
        else await deliver();
        // Fenced to this claim: if the event was reclaimed while the
        // handler ran, updatedAt has moved on and this matches nothing.
        // Bookkeeping failure (round 12) must not abort the batch or be
        // mistaken for a handler failure: the event stays PROCESSING
        // and is reclaimed/redelivered after the stale window
        // (at-least-once; handlers are idempotent).
        try {
          const done = await this.prisma.outboxEvent.updateMany({
            where: { id: event.id, status: 'PROCESSING', updatedAt: event.updatedAt },
            data: {
              status: 'SENT',
              // DB-domain completion instant (round 52C anchored
              // elapsed, above): never before the claim, and the
              // SENT retention purge compares it against anchored
              // tick now, so it must not carry instance skew.
              processedAt: new Date(anchoredNowMs()),
              attempts: event.attempts + 1,
              lastError: null,
            },
          });
          if (done.count === 1) {
            sent++;
          } else {
            this.logger.warn({
              event: 'outbox.reclaimed',
              outboxEventId: event.id,
              eventType: event.eventType,
              phase: 'completion',
            });
          }
        } catch (bookErr) {
          this.logger.error({
            event: 'outbox.bookkeeping_failed',
            outboxEventId: event.id,
            eventType: event.eventType,
            phase: 'completion',
            error: sanitizeOutboxError(bookErr),
          });
        }
      } catch (err) {
        const attempts = event.attempts + 1;
        const isDead = attempts >= MAX_ATTEMPTS;
        let done: { count: number };
        try {
          done = await this.prisma.outboxEvent.updateMany({
            where: { id: event.id, status: 'PROCESSING', updatedAt: event.updatedAt },
            data: {
              attempts,
              status: isDead ? 'DEAD_LETTER' : 'PENDING',
              lastError: sanitizeOutboxError(err),
              // Exponential backoff: 1m, 2m, 4m, 8m... from the
              // DB-domain failure instant (round 52C anchored
              // elapsed, above): claiming compares availableAt
              // against DB now(), so the backoff must be measured
              // in that domain or skew silently eats/extends it.
              availableAt: new Date(
                anchoredNowMs() + 60_000 * 2 ** (attempts - 1),
              ),
            },
          });
        } catch (bookErr) {
          // Same isolation as completion: log and move to the next
          // event; this one is reclaimed after the stale window.
          this.logger.error({
            event: 'outbox.bookkeeping_failed',
            outboxEventId: event.id,
            eventType: event.eventType,
            phase: 'failure',
            error: sanitizeOutboxError(bookErr),
          });
          continue;
        }
        if (done.count !== 1) {
          // Reclaimed mid-delivery; the new owner decides retry/dead-letter.
          this.logger.warn({
            event: 'outbox.reclaimed',
            outboxEventId: event.id,
            eventType: event.eventType,
            phase: 'failure',
          });
        } else if (isDead) {
          dead++;
          this.logger.error({
            event: 'outbox.dead_letter',
            outboxEventId: event.id,
            eventType: event.eventType,
            aggregateType: event.aggregateType,
            attempts,
          });
        } else {
          failed++;
        }
      }
    }
    return { sent, failed, dead };
  }

  /** Counts by status for the admin metrics/dead-letter views. */
  async statusCounts(): Promise<Record<string, number>> {
    const rows = await this.prisma.outboxEvent.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const counts: Record<string, number> = {
      PENDING: 0,
      PROCESSING: 0,
      SENT: 0,
      FAILED: 0,
      DEAD_LETTER: 0,
    };
    for (const row of rows) counts[row.status] = row._count._all;
    return counts;
  }

  /**
   * Dead-letter visibility (admin): newest first, payload deliberately
   * NOT returned — payloads can carry guest contact details and one-time
   * tokens (e.g. staff invites). The originating request id is surfaced
   * for log correlation; lastError was sanitised at write time.
   */
  async listDeadLetters(limit = 50): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    meta: PageMeta;
  }> {
    const take = Number.isFinite(limit)
      ? Math.min(Math.max(Math.floor(limit), 1), 100)
      : 50;
    const [rows, total] = await Promise.all([
      this.prisma.outboxEvent.findMany({
        where: { status: 'DEAD_LETTER' },
        orderBy: { updatedAt: 'desc' },
        take,
      }),
      this.prisma.outboxEvent.count({ where: { status: 'DEAD_LETTER' } }),
    ]);
    return {
      total,
      // Standard pagination meta (round 15); this view is newest-first
      // with a limit only, so it is always page 1.
      meta: buildPageMeta(1, take, total),
      items: rows.map((row) => ({
        id: row.id,
        eventType: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        attempts: row.attempts,
        lastError: row.lastError,
        requestId: splitOutboxPayload(row.payload).requestId ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
    };
  }

  /**
   * Admin retry of a dead-lettered event: DEAD_LETTER -> PENDING with
   * attempts reset (otherwise the next failure would re-dead-letter
   * instantly), due immediately for the next jobs tick. CAS on status so
   * a concurrent retry/drain cannot double-queue it. The retry itself is
   * audit-logged with the actor and the current request id, in the same
   * transaction. Delivery is at-least-once: handlers must stay idempotent
   * (they already are — reclaim/retry can re-deliver).
   * Clock (round 52C audit, bounded): availableAt below is the
   * instance clock while claiming compares against DB now(), so an
   * instance running ahead delays the retry by at most the skew
   * (warned hourly past CLOCK_SKEW_WARN_MS); behind is due at once.
   * No safety property depends on it, unlike the drain backoff.
   */
  async retryDeadLetter(
    id: string,
    actorId: string,
  ): Promise<{ id: string; status: string; eventType: string }> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.outboxEvent.findUnique({ where: { id } });
      if (!existing) throw AppError.notFound('Outbox event');
      if (existing.status !== 'DEAD_LETTER') {
        throw AppError.conflict(
          `Outbox event is ${existing.status}, not DEAD_LETTER; only dead-lettered events can be retried.`,
        );
      }
      const updated = await tx.outboxEvent.updateMany({
        where: { id, status: 'DEAD_LETTER' },
        data: {
          status: 'PENDING',
          attempts: 0,
          availableAt: new Date(),
          processedAt: null,
          // lastError kept until a successful delivery clears it, so the
          // admin can still see why it dead-lettered after queueing retry.
        },
      });
      if (updated.count !== 1) {
        throw AppError.conflict(
          'Outbox event changed state concurrently; refresh and retry.',
        );
      }
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'outbox.dead_letter.retry',
          entityType: 'OutboxEvent',
          entityId: id,
          before: {
            status: 'DEAD_LETTER',
            attempts: existing.attempts,
            eventType: existing.eventType,
          },
          after: {
            status: 'PENDING',
            attempts: 0,
            eventType: existing.eventType,
            requestId: getRequestId() ?? null,
            originRequestId:
              splitOutboxPayload(existing.payload).requestId ?? null,
          },
        },
      });
      this.logger.log({
        event: 'outbox.dead_letter.retry_queued',
        outboxEventId: id,
        eventType: existing.eventType,
        actorId,
      });
      return { id, status: 'PENDING', eventType: existing.eventType };
    });
  }
}
