/**
 * Notifications delivery service — decides if a message may be sent
 * (consent, quiet hours) and sends email/SMS, logging every attempt.
 */
import { Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import type {
  ConsentType, NotificationChannel, NotificationStatus,
} from '@prisma/client';
import { JOB_TIMEOUT_MS } from '../../common/jobs/jobs.service';
import {
  isValidTimezone, restaurantName, restaurantTimezone,
} from '../../config/brand';
import { PrismaService } from '../../database/prisma.service';
import {
  EMAIL_SEND_WORST_CASE_MS, EmailService,
} from '../../integrations/email/email.service';
import {
  SMS_SEND_WORST_CASE_MS, isTransientDeliveryError,
  SmsService,
} from '../../integrations/sms/sms.service';

/**
 * Automatic delivery retries (round 12): a transient provider failure
 * (SMTP down, SMS 5xx) used to log FAILED and stop — the outbox event
 * was marked SENT, so the notification was lost until an admin noticed
 * and manually retried. Now it is logged QUEUED with a `retry:<n>:`
 * marker in `error` and the flush-queued job re-sends it (consent and
 * quiet hours rechecked), up to MAX_DELIVERY_ATTEMPTS, then FAILED for
 * the existing admin retry. Definitive failures still log FAILED at
 * once. The stored subject/body make every retry exact.
 */
export const MAX_DELIVERY_ATTEMPTS = 8;

/**
 * Round 19B retry backoff: the flush job ticks every ~60s, so
 * without a not-before stamp all 8 attempts burned in ~8 minutes
 * of provider outage and the message FAILED long before a typical
 * SMTP/Twilio incident cleared. 1m doubling, capped at 30m
 * (~91 minutes of coverage across the 8 attempts).
 */
export function retryBackoffMs(attempts: number): number {
  return Math.min(2 ** Math.max(0, attempts - 1), 30) * 60_000;
}

export function retryMarker(
  attempts: number,
  message: string,
  marketing = false,
  opts: { internal?: boolean; now?: number } = {},
): string {
  // Round 16: the marketing flag rides in the marker. A transiently
  // failed marketing send otherwise lost it, so the flush rechecked
  // consent as transactional and ignored quiet hours. Round 19B:
  // the internal flag and the backoff not-before stamp ride along
  // too (a transiently failed staff alert otherwise hit the guest
  // consent recheck at flush). Format:
  // retry:<attempts>:<flags>:<notBeforeEpochMs>:<message>
  // flags is '', 'marketing', 'internal' or 'marketing+internal'.
  // Legacy markers (retry:<n>:<message>, retry:<n>:marketing:<msg>)
  // still parse below and are due immediately.
  const flags = [
    ...(marketing ? ['marketing'] : []),
    ...(opts.internal ? ['internal'] : []),
  ].join('+');
  const notBefore = (opts.now ?? Date.now()) + retryBackoffMs(attempts);
  return `retry:${attempts}:${flags}:${notBefore}:${message}`
    .slice(0, 500);
}

/** Marketing determination for a stored QUEUED/FAILED log row. */
export function isMarketingLog(entry: {
  error: string | null;
  templateKey: string | null;
}): boolean {
  return entry.error === 'Quiet hours:marketing'
    || /^retry:\d+:(?:marketing|marketing\+internal):/.test(entry.error ?? '')
    || /:a\d+:(?:marketing|marketing\+internal):/.test(entry.error ?? '')
    || (entry.templateKey !== null
      && MARKETING_TEMPLATE_KEYS.has(entry.templateKey));
}

/**
 * Round 19B: internal (staff) determination for a stored row —
 * marker flag, or a template key that is always staff mail.
 */
export function isInternalLog(entry: {
  error: string | null;
  templateKey: string | null;
}): boolean {
  return /^retry:\d+:(?:internal|marketing\+internal):/.test(entry.error ?? '')
    || /:a\d+:(?:internal|marketing\+internal):/.test(entry.error ?? '')
    || (entry.templateKey !== null
      && INTERNAL_TEMPLATE_KEYS.has(entry.templateKey));
}

export function parseRetryAttempts(error: string | null): number {
  const match = error?.match(/^retry:(\d+):/);
  return match ? Number(match[1]) : parseClaimAttempts(error);
}

/** Backoff not-before stamp (epoch ms); 0 = due now (legacy rows). */
export function parseRetryNotBefore(error: string | null): number {
  const match = error?.match(
    /^retry:\d+:(?:marketing|internal|marketing\+internal)?:(\d{10,}):/,
  );
  return match ? Number(match[1]) : 0;
}

/**
 * Round 37C flush claim lease. Claiming only rewrote `error` to a
 * claim token and left status QUEUED, so a second flusher scanning
 * AFTER the claim saw the row as ordinary QUEUED, CAS-matched the
 * token it had just read, and double-sent alongside the first
 * (reachable when a flush outlived the jobs tick/advisory lock, and
 * via admin retryFailedLog, which claims FAILED -> QUEUED with a
 * `retry-claimed:` token the flush then stole). A fresh claim is
 * now a lease: other flushers skip it; a claim older than the
 * lease (crashed flusher) is reclaimable. Attempts/flags ride in
 * the token so a reclaim does not reset the retry budget or lose
 * marketing/internal handling.
 */
export const FLUSH_CLAIM_LEASE_MS = 10 * 60 * 1000;

/**
 * Round 44B flush job stage-cap alignment (same accounting as
 * round 43C gift-card jobs). flushQueued processed up to 100
 * claimed rows sequentially at the full provider budget (email
 * ~121s worst case, SMS 10s), so one run could monopolise a
 * tick for hours of provider time: the jobs runner abandoned
 * the stage at its 5m cap (JOB_TIMEOUT_MS, clamped to the
 * remaining tick budget) while the invocation kept running —
 * the claim lease absorbed overlap, but stage rotation starved.
 *
 * A row is now started (claimed) only inside its channel's
 * send budget of the run starting, so the run's worst case is
 * budget + one full-budget send + DB margin = exactly the 5m
 * stage cap. The full 3-attempt email budget is kept per send:
 * flush IS the durable retry the handler path defers to
 * (round 41B), so there is no queue behind it to absorb a
 * single-attempt failure. Per-channel budgets rather than one
 * budget against the larger (email) worst case: an SMS row
 * starting at, say, 200s still finishes its 10s worst case
 * inside the cap, so deferring it at the email budget (~149s)
 * would waste ~111s of every tick for no safety gain. The
 * loop therefore continues past a deferred email row looking
 * for SMS rows that still fit — queue-jumping of that kind is
 * already the loop's behaviour for not-yet-due retry rows and
 * fresh claim leases — and stops scanning entirely once even
 * the SMS budget is spent, since nothing can then start.
 *
 * Rows past their budget are simply not started — not claimed,
 * `error` untouched — so they stay exactly as eligible next
 * tick: status stays QUEUED, a retry row's not-before stamp
 * (already due, or it would not have been considered) needs
 * no change, and no claim lease is taken or extended. The
 * oldest-first scan means a deferred row is at the head of
 * the next run, where it starts at ~0 elapsed. Rows that
 * would have resolved without a provider call (quiet-hours
 * release, consent skip) are deferred the same way and
 * resolve next tick; the gate is deliberately channel-only,
 * checked before claiming, so deferral can never strand a
 * claim.
 *
 * Residuals, as for every domain job: a stage starting late
 * in a tick gets an effective cap of min(JOB_TIMEOUT_MS,
 * remaining tick budget), which the job cannot see (the
 * register contract passes only `now`), so a late start can
 * still be abandoned near the tick deadline — bounded now
 * (~270s worst case, not 100 x 121s), with the claim lease
 * absorbing overlap. SMTP socketTimeout is inactivity-based,
 * so a trickling server can exceed any finite bound; the
 * 10m lease is the fence there (round 40B W2).
 */
/** Config read, scan batches, per-row claim/consent/final writes. */
export const FLUSH_JOB_DB_MARGIN_MS = 30_000;
export const FLUSH_EMAIL_SEND_BUDGET_MS =
  JOB_TIMEOUT_MS
  - EMAIL_SEND_WORST_CASE_MS
  - FLUSH_JOB_DB_MARGIN_MS;
export const FLUSH_SMS_SEND_BUDGET_MS =
  JOB_TIMEOUT_MS
  - SMS_SEND_WORST_CASE_MS
  - FLUSH_JOB_DB_MARGIN_MS;

/** Latest elapsed time at which a row of this channel may start. */
export function flushSendBudgetMs(channel: NotificationChannel): number {
  return channel === 'EMAIL'
    ? FLUSH_EMAIL_SEND_BUDGET_MS
    : FLUSH_SMS_SEND_BUDGET_MS;
}

export function parseClaimedAtMs(error: string | null): number | null {
  const match = error?.match(
    /^(?:retry-)?claimed:(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/,
  );
  if (!match) return null;
  const at = Date.parse(match[1]!);
  return Number.isFinite(at) ? at : null;
}

export function parseClaimAttempts(error: string | null): number {
  const match = error?.match(
    /:a(\d+):(?:marketing\+internal|marketing|internal)?:/,
  );
  return match ? Number(match[1]) : 0;
}

export function flushClaimToken(
  now: Date,
  attempts: number,
  marketing: boolean,
  internal: boolean,
): string {
  const flags = [
    ...(marketing ? ['marketing'] : []),
    ...(internal ? ['internal'] : []),
  ].join('+');
  return `claimed:${now.toISOString()}:a${attempts}:${flags}:${randomUUID()}`;
}

/**
 * Round 19B SMS cost guard. Admin SMS templates may be 5000 chars;
 * rendered verbatim that is ~33 UCS-2 segments per guest per event
 * (and past Twilio's 1600-char limit, a definitive failure). Count
 * real segments — GSM-7 (160 single / 153 concatenated, extension
 * chars cost 2 septets) vs UCS-2 (70 / 67, surrogate pairs cost 2
 * code units) — and refuse sends over MAX_SMS_SEGMENTS with a
 * visible FAILED log instead of a surprise bill. Transactional
 * templates here render to 1–3 segments; 6 leaves generous room.
 */
export const MAX_SMS_SEGMENTS = 6;

const GSM7_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡'
  + 'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
const GSM7_EXTENSION = new Set('^{}\\[~]|€\f');

export function smsSegmentCount(body: string): number {
  let septets = 0;
  for (const ch of body) {
    if (GSM7_BASIC.has(ch)) septets += 1;
    else if (GSM7_EXTENSION.has(ch)) septets += 2;
    else {
      // UCS-2: UTF-16 code units (body.length), 70 single / 67 concat.
      return body.length <= 70 ? 1 : Math.ceil(body.length / 67);
    }
  }
  return septets <= 160 ? 1 : Math.ceil(septets / 153);
}

/**
 * Round 19B: anonymized / no-email placeholder addresses
 * (deleted-<id>@anonymized.<domain>.local, see config/brand) are
 * non-routable by design. Aggregate resolution after anonymize
 * could still hand one to send()/flush, burning an SMTP attempt
 * (and a FAILED log) per queued event. Skip visibly instead.
 */
export function isPlaceholderRecipient(to: string): boolean {
  return /@(?:anonymized|no-email)\.[^@\s]+\.local$/i.test(to.trim());
}

/**
 * Round 40B generic-notification dedupe (no-schema subset).
 *
 * Duplicate windows found (generic EVENT_NOTIFICATIONS path):
 *  W1 Handler redelivery: send() delivered (or queued) and logged,
 *     then the handler/drainer failed before the outbox event was
 *     marked SENT (crash, bookkeeping failure, 30s handler timeout
 *     abandoning a still-running send, stale-claim reclaim). The
 *     redelivery re-ran send() from scratch: second email/SMS, or a
 *     second QUEUED row that flush later delivered as a duplicate.
 *     Multi-channel events were worse: email done, SMS threw, the
 *     retry re-sent the email too.
 *  W2 Flush claim expiry mid-send: FLUSH_CLAIM_LEASE_MS (600s) vs
 *     provider bounds — email worst case 3 attempts x (10s connect
 *     + 10s greeting + 20s socket) + backoff ~= 121s, SMS 10s abort
 *     — gives ~5x margin, so expiry mid-send needs a hung DB lookup
 *     or a trickling SMTP server (socketTimeout is inactivity-based,
 *     not a total cap). The final CAS stops state overwrite, not
 *     the duplicate itself. No heartbeat added: margin is sound,
 *     and 0008 (below) is the place for a real claimedAt column.
 *  W3 Direct send() retry: the only direct caller is admin
 *     test-send, where a repeat is deliberate. No dedupe there.
 *     Admin retryFailedLog is CAS-claimed; a crash after provider
 *     accept leaves a retry-claimed QUEUED row the flush reclaims
 *     after the lease and re-sends — irreducible without provider
 *     idempotency keys, same class as W1's residual below.
 *
 * Mitigation implemented: claim-before-send keyed on the outbox
 * event id (threaded through the facade; the payload does not carry
 * it), one key per (event, template, channel). Storage reuses the
 * existing IdempotencyRecord table's unique (scope, key) — the
 * round-18 gift-card precedent for service-level idempotency with
 * no schema change. Protocol (mirrors IdempotencyInterceptor):
 *  - insert claim (responseStatus null) before any provider call;
 *    exactly one concurrent/redelivered attempt wins the insert;
 *  - a completed record suppresses the redelivery and returns the
 *    original {status, logId} — QUEUED counts as completed, the
 *    flush owns that row, so no second QUEUED row is created;
 *  - a fresh in-progress claim throws, so the outbox backs off and
 *    retries instead of double-sending alongside an abandoned
 *    (handler-timeout) first attempt or suppressing a send that
 *    may never have happened;
 *  - an in-progress claim older than DEDUPE_CLAIM_STALE_MS is
 *    CAS-reclaimed (crashed sender), so a claim can never lose a
 *    notification permanently;
 *  - completion is written in the same transaction as the
 *    NotificationLog row; if the provider accepted but that
 *    transaction failed, the claim is completed standalone before
 *    rethrowing, so the redelivery is suppressed instead of
 *    duplicating (the log row is lost in that window, as today).
 * Residual duplicate: crash after provider accept but before any
 * completion write lands, then stale-reclaim resends. Closing that
 * needs provider idempotency keys (SMTP has none; Twilio REST here
 * sends none) — at-least-once is the floor for email.
 *
 * Deliberately NOT implemented: fuzzy dedupe on
 * (recipient + template + body hash) within a window. Legitimate
 * repeats are indistinguishable from redeliveries there — two
 * equal partial refunds (payment.refunded, same amount/code), a
 * reservation modified A->B->A->B (booking.modified), waitlist
 * re-notify, careers status set to the same value twice,
 * newsletter re-subscribe. A suppressed legitimate message is
 * worse than a duplicate, and check-then-send without a unique
 * index races anyway. The event-id key has zero false positives:
 * each enqueue is a distinct intent.
 *
 * Migration 0008 spec (owner migration; NOT created in round 40B).
 * Replace the IdempotencyRecord reuse with a first-class column:
 *   ALTER TABLE "NotificationLog" ADD COLUMN "dedupeKey" TEXT;
 *   CREATE UNIQUE INDEX "NotificationLog_dedupeKey_key"
 *     ON "NotificationLog" ("dedupeKey")
 *     WHERE "dedupeKey" IS NOT NULL;
 * Partial index: only outbox-originated rows carry a key; admin
 * test-send/retry rows stay NULL and never collide. Backfill:
 * historical rows have no event id, leave NULL; optionally backfill
 * from IdempotencyRecord (scope 'notifications.outbox',
 * resourceId = log id, dedupeKey = key) in the same migration,
 * then delete those records and this claim code. Handler change
 * 0008 enables: insert the QUEUED log row WITH dedupeKey before
 * the provider call (P2002 = already handled, return existing
 * row), claim-lease it like flush does, then CAS the final status
 * — proof-of-intent and log become one row, no TTL/purge horizon
 * (retention: never purge a dedupeKey row before the outbox
 * dead-letter retry window closes; align with the 90d TTL below
 * or keep tombstones). Same migration should add claimedAt /
 * attempts columns to retire the error-column claim/retry markers.
 * dedupeKey holds only an event id + template + channel (no PII),
 * so privacy export/anonymize need no change beyond listing it.
 */
export const NOTIFICATION_DEDUPE_SCOPE = 'notifications.outbox';

/**
 * In-progress dedupe claim reclaim window. Must exceed the longest
 * legitimate send: since round 41B the deduped path makes one
 * SMTP attempt (~40s worst case; the ~121s 3-attempt budget now
 * lives only in flush, which has no dedupe claim), SMS 10s, plus
 * template/consent DB lookups. 5 minutes is >5x that, and short
 * enough that outbox backoff (1m/2m/4m/8m, 5 attempts) reaches a
 * reclaimable claim well before dead-lettering.
 */
export const DEDUPE_CLAIM_STALE_MS = 5 * 60 * 1000;

/**
 * Dedupe proof retention. Outbox SENT rows purge at 30d, but a
 * dead-lettered event can be admin-retried much later; 90d covers
 * that window. After expiry the record is CAS-reclaimed and a
 * redelivery would send again — by then the event row itself is
 * long purged, so only a >90d dead-letter retry can reach it.
 * The jobs retention purge already deletes expired
 * IdempotencyRecords; responseBody stores only {status, logId}
 * (no recipient/body), so privacy scans never match these rows.
 */
export const DEDUPE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** One dedupe key per intended message from one outbox event. */
export function notificationDedupeKey(
  outboxEventId: string,
  templateKey: string,
  channel: NotificationChannel,
): string {
  return `${outboxEventId}:${templateKey}:${channel}`;
}
import {
  getSetting, isUniqueViolation, normalizePhoneE164, phoneVariants,
  validationError,
} from '../audit-logs/shared.util';
import {
  DEFAULT_TEMPLATES, INTERNAL_TEMPLATE_KEYS, MARKETING_TEMPLATE_KEYS,
  NOTIFICATIONS_DEFAULTS, URGENT_TEMPLATE_KEYS, isQuietHour,
  renderTemplate, sanitizeSubject,
  type NotificationsConfig, type SendParams,
} from './notifications.types';

/** Round 40B dedupe claim handle; claimStamp fences complete/release. */
interface DedupeClaim {
  recordId: string;
  claimStamp?: Date;
}

/** Round 40B per-send progress shared by sendInner/logInner. */
interface SendProgress {
  dedupeClaim?: DedupeClaim;
  dedupeCompleted: boolean;
  /** Set once the provider accepted; log failures after this must not re-queue. */
  providerStatus?: NotificationStatus;
}

/**
 * Delivery core: config, consent gate, template send, delivery log
 * and the quiet-hours queue flush. Composed by NotificationsService
 * (the facade); not a Nest provider, so module wiring is unchanged.
 */
export class NotificationsDeliveryService {
  private readonly logger = new Logger(NotificationsDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly sms: SmsService,
  ) {}

  async getConfig(): Promise<NotificationsConfig> {
    const config = await getSetting(this.prisma, 'notifications.config', {
      quietHours: { ...NOTIFICATIONS_DEFAULTS.quietHours, timezone: restaurantTimezone() },
    });
    // Sanitise (round 16): the stored setting is shallow-merged, so
    // a partial/malformed quietHours (missing endHour, bad timezone,
    // hour 25) reached isQuietHour verbatim and could throw into
    // every SMS/marketing send. Fall back per-field.
    const raw = (config.quietHours ?? {}) as Record<string, unknown>;
    const hour = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isInteger(value)
        && value >= 0 && value <= 23
        ? value
        : fallback;
    const timezone = typeof raw.timezone === 'string'
      && isValidTimezone(raw.timezone)
      ? raw.timezone
      : restaurantTimezone();
    return {
      ...config,
      quietHours: {
        startHour: hour(raw.startHour, NOTIFICATIONS_DEFAULTS.quietHours.startHour),
        endHour: hour(raw.endHour, NOTIFICATIONS_DEFAULTS.quietHours.endHour),
        timezone,
      },
    };
  }

  /**
   * Consent gate (audit findings 6/11) — marketing and transactional are
   * separate: marketing needs an explicit opt-in (latest marketing
   * ConsentRecord, else the profile marketing flag, else no). Transactional
   * messages about a booking/order the guest made are allowed unless the
   * latest transactional record withdrew consent; a marketing opt-out does
   * not block them and vice versa.
   */
  async hasConsent(params: {
    userId?: string;
    email?: string;
    phone?: string;
    channel: NotificationChannel;
    marketing?: boolean;
  }): Promise<boolean> {
    const type: ConsentType = params.marketing
      ? (params.channel === 'EMAIL' ? 'EMAIL_MARKETING' : 'SMS_MARKETING')
      : (params.channel === 'EMAIL' ? 'EMAIL_TRANSACTIONAL' : 'SMS_TRANSACTIONAL');
    const identityOr = [
      ...(params.userId ? [{ userId: params.userId }] : []),
      ...(params.email ? [{ email: params.email.toLowerCase() }] : []),
      ...(params.phone
        ? phoneVariants(params.phone).map((phone) => ({ phone }))
        : []),
    ];
    if (identityOr.length > 0) {
      const record = await this.prisma.consentRecord.findFirst({
        where: { type, OR: identityOr },
        orderBy: { recordedAt: 'desc' },
        // Round 55C: consent check per send/flush row; only the
        // verdict fields are read (ip/userAgent stay unfetched).
        select: { granted: true, withdrawnAt: true },
      });
      if (record) return record.granted && !record.withdrawnAt;
    }
    if (params.marketing) {
      if (params.userId) {
        const profile = await this.prisma.customerProfile.findUnique({
          where: { userId: params.userId },
          select: { consentEmail: true, consentSms: true },
        });
        if (profile) {
          return params.channel === 'EMAIL' ? profile.consentEmail : profile.consentSms;
        }
      }
      return false;
    }
    return true;
  }

  /**
   * Send one notification. With params.dedupeKey (round 40B, outbox
   * path) the claim protocol above makes redelivery of the same
   * event a no-op returning the original result; without it every
   * call sends (admin test-send deliberate repeats).
   */
  async send(rawParams: SendParams): Promise<{ status: NotificationStatus; logId: string }> {
    if (!rawParams.dedupeKey) return this.sendInner(rawParams);
    const claim = await this.claimDedupe(rawParams.dedupeKey);
    if ('duplicate' in claim) return claim.duplicate;
    const progress: SendProgress = {
      dedupeClaim: claim, dedupeCompleted: false,
    };
    try {
      const result = await this.sendInner(
        { ...rawParams, dedupeKey: undefined }, progress,
      );
      if (!progress.dedupeCompleted) {
        // Defensive: every sendInner path logs (which completes the
        // claim in the log transaction). If a future path returns
        // without logging, still record proof so redelivery does
        // not re-send.
        await this.completeDedupe(claim, result.status, result.logId);
      }
      return result;
    } catch (err) {
      if (progress.providerStatus && !progress.dedupeCompleted) {
        // Provider accepted but the log/completion transaction
        // failed: complete standalone so the outbox redelivery is
        // suppressed instead of duplicating a delivered message.
        await this.completeDedupe(claim, progress.providerStatus, null);
      } else if (!progress.dedupeCompleted) {
        // Nothing was delivered (template/consent/DB failure before
        // the provider, or a transient provider error whose QUEUED
        // log failed): release so the redelivery retries promptly
        // instead of waiting out the stale-claim window.
        await this.releaseDedupe(claim);
      }
      throw err;
    }
  }

  private async sendInner(
    rawParams: SendParams,
    progress?: SendProgress,
  ): Promise<{ status: NotificationStatus; logId: string }> {
    const params: SendParams = rawParams.channel === 'SMS'
      ? { ...rawParams, to: normalizePhoneE164(rawParams.to) ?? rawParams.to }
      : { ...rawParams, to: rawParams.to.trim().toLowerCase() };
    // Round 40B: every log row written by this send completes the
    // dedupe claim in the same transaction (see logInner).
    const writeLog = (
      status: NotificationStatus,
      subject: string | null | undefined,
      body: string,
      error?: string,
      providerRef?: string,
    ) => this.logInner(params, status, subject, body, error, providerRef, progress);
    const template = await this.prisma.notificationTemplate.findUnique({
      where: { key_channel: { key: params.templateKey, channel: params.channel } },
      // Round 55C: per-send lookup; only render fields are read.
      select: { isEnabled: true, subject: true, body: true },
    });
    if (template && !template.isEnabled) {
      const log = await writeLog('SKIPPED_NO_CONSENT', template.subject, template.body, 'Template disabled');
      return { status: log.status, logId: log.id };
    }
    const fallback = DEFAULT_TEMPLATES[params.templateKey];
    const subjectTemplate = template?.subject ?? fallback?.subject;
    const bodyTemplate = template?.body ?? fallback?.body;
    if (!bodyTemplate) {
      // Never throw into the outbox drainer for a missing template: that
      // dead-letters the event after retries. Log FAILED and move on
      // (admin test-send opts into the 400).
      if (params.throwOnMissingTemplate) {
        throw validationError(
          `No notification template "${params.templateKey}" for channel ${params.channel}.`,
          'templateKey',
        );
      }
      const log = await writeLog(
        'FAILED', null, '',
        `No notification template "${params.templateKey}" for ${params.channel}`,
      );
      return { status: log.status, logId: log.id };
    }
    const variables = params.variables ?? {};
    // Round 19B: a missing ordinary variable degrades to '' (a
    // nameless greeting still informs), but a missing action link
    // makes the mail useless and confusing — a newsletter confirm
    // with no {confirmUrl} can never be acted on. Fail visibly in
    // the log instead of sending a broken link mail.
    for (const critical of ['confirmUrl', 'unsubscribeUrl']) {
      const referenced = bodyTemplate.includes(`{${critical}}`)
        || (subjectTemplate?.includes(`{${critical}}`) ?? false);
      const value = variables[critical];
      if (referenced && (value === undefined || value === null || value === '')) {
        const log = await writeLog(
        'FAILED', null, '',
          `Missing template variable: ${critical}`,
        );
        return { status: log.status, logId: log.id };
      }
    }
    // Round 18A: subject is a header — single line even if an admin
    // DB template itself carries CRLF (values already sanitised by
    // renderTemplate).
    const subject = subjectTemplate
      ? sanitizeSubject(renderTemplate(subjectTemplate, variables))
      : null;
    const rendered = renderTemplate(bodyTemplate, variables);
    // Round 16: dual-channel templates (booking.confirm etc.) carry
    // the brand only in the email subject, so the SMS arrived from
    // an unknown number with no restaurant name. Prefix SMS bodies
    // that do not already name the restaurant; the stored log body
    // is the prefixed text, so flush/retry never double-prefix.
    const brand = restaurantName();
    const body = params.channel === 'SMS' && !rendered.includes(brand)
      ? `${brand}: ${rendered}`
      : rendered;

    if (params.channel === 'EMAIL' && isPlaceholderRecipient(params.to)) {
      const log = await writeLog(
        'SKIPPED_NO_CONSENT', subject, body,
        'Recipient is an anonymized/no-email placeholder address',
      );
      return { status: log.status, logId: log.id };
    }
    if (params.channel === 'SMS' && smsSegmentCount(body) > MAX_SMS_SEGMENTS) {
      const log = await writeLog(
        'FAILED', subject, body,
        `SMS body is ${smsSegmentCount(body)} segments (max ${MAX_SMS_SEGMENTS}); shorten the template`,
      );
      return { status: log.status, logId: log.id };
    }

    const consented = params.internal || await this.hasConsent({
      userId: params.userId,
      email: params.channel === 'EMAIL' ? params.to : undefined,
      phone: params.channel === 'SMS' ? params.to : undefined,
      channel: params.channel,
      marketing: params.marketing,
    });
    if (!consented) {
      const log = await writeLog('SKIPPED_NO_CONSENT', subject, body, 'No consent on record');
      return { status: log.status, logId: log.id };
    }

    // Quiet hours: every non-urgent SMS and every marketing email waits.
    const quietApplies = !params.internal && !params.urgent
      && (params.channel === 'SMS' || Boolean(params.marketing));
    if (quietApplies) {
      const config = await this.getConfig();
      // Round 53B: anchored handler now when provided (see
      // SendParams.nowAt); instance clock for direct calls.
      if (isQuietHour(params.nowAt?.() ?? new Date(), config.quietHours)) {
        const log = await writeLog(
        'QUEUED', subject, body,
          params.marketing ? 'Quiet hours:marketing' : 'Quiet hours:transactional',
        );
        return { status: log.status, logId: log.id };
      }
    }

    try {
      const result = params.channel === 'EMAIL'
        // Round 41B: ONE SMTP attempt on this path. send() runs
        // inside the outbox handler (or an admin test-send HTTP
        // request); 3 attempts worst-case ~121s outlived the
        // handler timeout and the abandoned send raced its own
        // redelivery. A transient failure here logs a QUEUED
        // retry row below and flushQueued re-sends it with the
        // full 3-attempt budget under the 10m claim lease, so
        // no delivery robustness is lost — only the immediate
        // 250ms/1s in-process retries, replaced by the flush
        // backoff. SMS is already single-attempt (10s abort).
        ? await this.email.send(
            { to: params.to, subject: subject ?? restaurantName(), text: body },
            { maxAttempts: 1 },
          )
        : await this.sms.send(params.to, body);
      const status: NotificationStatus = result.stubbed ? 'STUBBED' : 'SENT';
      // Round 40B: from here the message is delivered; a log-write
      // failure must not fall into the provider-error handling
      // below (which would log FAILED / re-queue a sent message).
      if (progress) progress.providerStatus = status;
      const log = await writeLog(status, subject, body, undefined, result.providerRef);
      return { status: log.status, logId: log.id };
    } catch (err) {
      if (progress?.providerStatus) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (isTransientDeliveryError(err)) {
        const log = await writeLog(
        'QUEUED', subject, body,
          retryMarker(1, message, Boolean(params.marketing), {
            internal: Boolean(params.internal),
            // Round 53B: not-before in the flush job's anchored
            // domain, or skew delays/advances the first retry.
            now: params.nowAt?.().getTime(),
          }),
        );
        return { status: log.status, logId: log.id };
      }
      const log = await writeLog('FAILED', subject, body, message);
      return { status: log.status, logId: log.id };
    }
  }

  /**
   * Write a log row without sending (no-recipient / no-staff-email
   * branches). With params.dedupeKey the same claim protocol as
   * send() applies, so a redelivered event does not stack duplicate
   * FAILED rows; a duplicate returns the original row's id/status.
   */
  async log(
    params: SendParams,
    status: NotificationStatus,
    subject: string | null | undefined,
    body: string,
    error?: string,
    providerRef?: string,
  ): Promise<{ id: string; status: NotificationStatus }> {
    if (!params.dedupeKey) {
      return this.logInner(params, status, subject, body, error, providerRef);
    }
    const claim = await this.claimDedupe(params.dedupeKey);
    if ('duplicate' in claim) {
      return { id: claim.duplicate.logId, status: claim.duplicate.status };
    }
    const progress: SendProgress = {
      dedupeClaim: claim, dedupeCompleted: false,
    };
    try {
      return await this.logInner(
        { ...params, dedupeKey: undefined },
        status, subject, body, error, providerRef, progress,
      );
    } catch (err) {
      if (!progress.dedupeCompleted) await this.releaseDedupe(claim);
      throw err;
    }
  }

  private async logInner(
    params: SendParams,
    status: NotificationStatus,
    subject: string | null | undefined,
    body: string,
    error?: string,
    providerRef?: string,
    progress?: SendProgress,
  ): Promise<{ id: string; status: NotificationStatus }> {
    const data = {
      channel: params.channel,
      templateKey: params.templateKey,
      toAddress: params.to,
      subject: subject ? sanitizeSubject(subject) : null,
      body,
      status,
      providerRef: providerRef ?? null,
      error: error ?? null,
      relatedType: params.relatedType ?? null,
      relatedId: params.relatedId ?? null,
      // Round 53B: anchored when the outbox handler supplied one,
      // matching flush's sentAt (round 41B); instance otherwise.
      sentAt: status === 'SENT' || status === 'STUBBED'
        ? params.nowAt?.() ?? new Date()
        : null,
    };
    const claim = progress?.dedupeClaim;
    if (!claim) return this.prisma.notificationLog.create({ data });
    // Round 40B: log row + dedupe completion in one transaction, so
    // proof-of-send can never be missing for a logged send (a crash
    // between the two writes would stale-reclaim and duplicate).
    const log = await this.prisma.$transaction(async (tx) => {
      const created = await tx.notificationLog.create({ data });
      await tx.idempotencyRecord.updateMany({
        where: {
          id: claim.recordId,
          responseStatus: null,
          updatedAt: claim.claimStamp,
        },
        data: {
          responseStatus: 200,
          responseBody: { status, logId: created.id },
          resourceType: 'NotificationLog',
          resourceId: created.id,
        },
      });
      return created;
    });
    if (progress) progress.dedupeCompleted = true;
    return log;
  }

  /**
   * Claim one dedupe key (round 40B protocol in the block above).
   * Returns the claim to complete/release, or the original result
   * for a duplicate. Throws a retryable error while another
   * attempt is freshly in progress — the outbox backoff retries,
   * by which time the first attempt has completed (suppress) or
   * gone stale (reclaim and send).
   */
  private async claimDedupe(
    key: string,
  ): Promise<DedupeClaim | { duplicate: { status: NotificationStatus; logId: string } }> {
    // Round 53B audit, deliberately instance clock: the claim's
    // updatedAt stamp is writer-instance time (Prisma @updatedAt),
    // so ageing it against the DB-anchored now would mix domains
    // and let skew steal a fresh claim early. Writer and reader
    // are both instance-side here; skew shifts the 5m stale
    // reclaim / 90d TTL by at most the skew (warned hourly).
    const now = new Date();
    // The key is server-generated (outbox event id + template +
    // channel), never client-supplied, so there is no body-mismatch
    // semantics to enforce; the hash only fills the required column.
    const requestHash = createHash('sha256')
      .update(`${NOTIFICATION_DEDUPE_SCOPE}:${key}`)
      .digest('hex');
    try {
      const created = await this.prisma.idempotencyRecord.create({
        data: {
          scope: NOTIFICATION_DEDUPE_SCOPE,
          key,
          requestHash,
          expiresAt: new Date(now.getTime() + DEDUPE_TTL_MS),
        },
      });
      return { recordId: created.id, claimStamp: created.updatedAt };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { scope_key: { scope: NOTIFICATION_DEDUPE_SCOPE, key } },
    });
    const inProgress = (): Error => new Error(
      `Notification dedupe claim in progress for ${key}; retry after backoff.`,
    );
    if (!existing) throw inProgress(); // released between conflict and read
    if (existing.expiresAt <= now) {
      // Expired proof (see DEDUPE_TTL_MS): CAS-reclaim for reuse.
      const claimed = await this.prisma.idempotencyRecord.updateMany({
        where: { id: existing.id, expiresAt: { lte: now } },
        data: {
          requestHash,
          responseStatus: null,
          responseBody: Prisma.DbNull,
          resourceType: null,
          resourceId: null,
          expiresAt: new Date(now.getTime() + DEDUPE_TTL_MS),
        },
      });
      if (claimed.count !== 1) throw inProgress();
      return {
        recordId: existing.id,
        claimStamp: await this.readDedupeClaimStamp(existing.id),
      };
    }
    if (existing.responseStatus !== null) {
      const stored = (existing.responseBody ?? {}) as {
        status?: NotificationStatus; logId?: string;
      };
      return {
        duplicate: {
          status: stored.status ?? 'SENT',
          logId: existing.resourceId ?? stored.logId ?? '',
        },
      };
    }
    if (
      existing.updatedAt
      && existing.updatedAt.getTime() <= now.getTime() - DEDUPE_CLAIM_STALE_MS
    ) {
      // Abandoned claim (sender crashed): CAS on the stale stamp so
      // exactly one redelivery reclaims and sends.
      const claimed = await this.prisma.idempotencyRecord.updateMany({
        where: {
          id: existing.id,
          responseStatus: null,
          updatedAt: existing.updatedAt,
        },
        data: { expiresAt: new Date(now.getTime() + DEDUPE_TTL_MS) },
      });
      if (claimed.count !== 1) throw inProgress();
      return {
        recordId: existing.id,
        claimStamp: await this.readDedupeClaimStamp(existing.id),
      };
    }
    throw inProgress();
  }

  private async readDedupeClaimStamp(
    recordId: string,
  ): Promise<Date | undefined> {
    const row = await this.prisma.idempotencyRecord.findUnique({
      where: { id: recordId },
      select: { updatedAt: true },
    });
    return row?.updatedAt;
  }

  /**
   * Standalone completion (provider accepted, log transaction
   * failed). Fenced on the claim stamp; retried briefly because a
   * stranded in-progress claim stale-reclaims into a duplicate.
   * Never throws into the caller — the original error/result wins.
   */
  private async completeDedupe(
    claim: DedupeClaim,
    status: NotificationStatus,
    logId: string | null,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const done = await this.prisma.idempotencyRecord.updateMany({
          where: {
            id: claim.recordId,
            responseStatus: null,
            updatedAt: claim.claimStamp,
          },
          data: {
            responseStatus: 200,
            responseBody: { status, logId },
            resourceType: logId ? 'NotificationLog' : null,
            resourceId: logId,
          },
        });
        if (done.count === 0) {
          this.logger.warn({
            event: 'notifications.dedupe_complete_fenced',
            dedupeRecordId: claim.recordId,
          });
        }
        return;
      } catch (err) {
        if (attempt === 2) {
          this.logger.error({
            event: 'notifications.dedupe_complete_failed',
            dedupeRecordId: claim.recordId,
            error: err instanceof Error ? err.message : String(err),
          });
          return;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, attempt === 0 ? 100 : 300).unref?.(),
        );
      }
    }
  }

  /** Release a claim that delivered nothing; best effort. */
  private async releaseDedupe(claim: DedupeClaim): Promise<void> {
    await this.prisma.idempotencyRecord.deleteMany({
      where: {
        id: claim.recordId,
        responseStatus: null,
        updatedAt: claim.claimStamp,
      },
    }).catch(() => undefined);
  }

  /**
   * Flush QUEUED notifications after quiet hours. Each row is claimed
   * conditionally (concurrent flushers cannot double-send), then consent
   * and quiet hours are rechecked at send time — consent may have been
   * withdrawn while the message waited.
   *
   * Round 37C:
   * - a fresh claim token is a lease (see FLUSH_CLAIM_LEASE_MS): a
   *   second flusher / the admin-retry claim can no longer be stolen;
   * - the scan cursor-batches past not-yet-due retry rows and
   *   quiet-held rows instead of taking the oldest 100 only, which
   *   starved due/urgent rows behind 100 held ones all night;
   * - a queued booking.reminder is dropped once the reservation is
   *   no longer upcoming (quiet-hours/retry delay could otherwise
   *   text the guest after seating — the outbox handler checks this,
   *   the flush did not);
   * - one row throwing (consent lookup, bookkeeping) releases its
   *   claim and no longer aborts the rest of the flush.
   *
   * Round 41B clock: the jobs tick passes its DB-anchored now
   * (round 40C); direct callers default to the instance clock.
   * Every decision below — retry due, claim lease, claim token,
   * stale-reminder drop, quiet hours, retry scheduling, sentAt —
   * reads `nowAt()`, that anchor advanced by elapsed instance
   * time (the same anchoring tickNow() uses). Advancing matters:
   * the passed now is a tick-start snapshot, and stamping every
   * row's claim token with it meant a flush that took >10m to
   * reach a row claimed it with an already-expired lease token,
   * which another flusher could then steal mid-send.
   *
   * Round 44B: a row is claimed only inside its channel's send
   * budget (see FLUSH_EMAIL_SEND_BUDGET_MS), so the run fits
   * the 5m job stage cap instead of monopolising the tick.
   * Elapsed is instance time since the run started — the same
   * elapsed nowAt() adds to the anchor — so config/scan time
   * counts against the budget too. Deferred rows are left
   * completely untouched for the next tick; the return shape
   * is unchanged (deferral is logged, not reported).
   */
  async flushQueued(now = new Date()): Promise<{ sent: number; skipped: number }> {
    const startedAtMs = Date.now();
    const nowAt = (): Date =>
      new Date(now.getTime() + (Date.now() - startedAtMs));
    const config = await this.getConfig();
    let sent = 0;
    let skipped = 0;
    let processed = 0;
    let scanned = 0;
    let deferred = 0;
    let budgetExhausted = false;
    let cursorId: string | undefined;
    const MAX_PROCESSED = 100;
    const MAX_SCANNED = 1000;
    while (
      processed < MAX_PROCESSED && scanned < MAX_SCANNED && !budgetExhausted
    ) {
      // Round 55C index audit: status + (createdAt, id) order has
      // no serving index — (channel, status, createdAt) cannot be
      // used without channel, so each page seq-scans/sorts the log
      // table (bounded: 100/page, 1000 scanned/tick). The round-46C
      // retention proposal NotificationLog (status, createdAt) in
      // migration 0008 serves this scan too; adding id as third
      // column makes the keyset order exact.
      const queued = await this.prisma.notificationLog.findMany({
        where: { status: 'QUEUED' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 100,
        // Round 55C: only fields the claim/flush path reads
        // (providerRef/sentAt/status/createdAt stay unfetched for
        // up to 1000 scanned rows per tick).
        select: {
          id: true, channel: true, templateKey: true,
          toAddress: true, subject: true, body: true, error: true,
          relatedType: true, relatedId: true,
        },
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      });
      if (queued.length === 0) break;
      scanned += queued.length;
      cursorId = queued[queued.length - 1]!.id;
      for (const entry of queued) {
        if (processed >= MAX_PROCESSED) break;
        const rowNow = nowAt();
        // Round 19B: retry backoff — not yet due, leave unclaimed.
        if (parseRetryNotBefore(entry.error) > rowNow.getTime()) continue;
        // Round 37C: fresh claim lease held by another flusher (or
        // an admin retry) — never steal it.
        const claimedAtMs = parseClaimedAtMs(entry.error);
        if (
          claimedAtMs !== null
          && rowNow.getTime() - claimedAtMs < FLUSH_CLAIM_LEASE_MS
        ) {
          continue;
        }
        // Round 44B: eligible but past its channel's send
        // budget — do not claim or touch it; it stays QUEUED
        // with its retry stamp/claim state exactly as found
        // and is eligible again next tick. Keep scanning for
        // SMS rows that still fit (per-channel budgets); once
        // even the SMS budget is spent nothing can start, so
        // stop scanning instead of paging the whole queue.
        const elapsedMs = Date.now() - startedAtMs;
        if (elapsedMs >= flushSendBudgetMs(entry.channel)) {
          deferred++;
          if (elapsedMs >= FLUSH_SMS_SEND_BUDGET_MS) {
            budgetExhausted = true;
            break;
          }
          continue;
        }
        const marketing = isMarketingLog(entry);
        const internal = isInternalLog(entry);
        const urgent = entry.templateKey !== null
          && URGENT_TEMPLATE_KEYS.has(entry.templateKey);
        const claimToken = flushClaimToken(
          rowNow, parseRetryAttempts(entry.error), marketing, internal,
        );
        const claimed = await this.prisma.notificationLog.updateMany({
          where: { id: entry.id, status: 'QUEUED', error: entry.error },
          data: { error: claimToken },
        });
        if (claimed.count === 0) continue; // another flusher owns it
        processed++;
        try {
          const outcome = await this.flushClaimed(entry, {
            nowAt, config, marketing, internal, urgent, claimToken,
          });
          if (outcome === 'sent') sent++;
          else if (outcome === 'skipped') skipped++;
        } catch (err) {
          // Release the claim so the next tick retries this row;
          // keep scanning the rest of the batch.
          this.logger.error({
            event: 'notifications.flush_entry_failed',
            notificationLogId: entry.id,
            templateKey: entry.templateKey,
            error: err instanceof Error ? err.message : String(err),
          });
          const attempts = parseRetryAttempts(entry.error);
          await this.prisma.notificationLog.updateMany({
            where: { id: entry.id, status: 'QUEUED', error: claimToken },
            data: {
              error: entry.error?.startsWith('retry:')
                ? entry.error
                : attempts > 0
                  ? retryMarker(attempts, 'flush interrupted', marketing, {
                      internal,
                      now: nowAt().getTime() - retryBackoffMs(attempts),
                    })
                  : entry.error,
            },
          }).catch(() => undefined);
        }
      }
      if (queued.length < 100) break;
    }
    if (deferred > 0) {
      // Round 44B: deferred counts eligible rows examined and
      // not started for budget reasons; when budgetExhausted
      // stopped the scan there may be more unscanned behind
      // them. All of them stay QUEUED for the next tick.
      this.logger.warn({
        event: 'notifications.flush_budget_deferred',
        deferred,
        scanStopped: budgetExhausted,
        sent,
        skipped,
        elapsedMs: Date.now() - startedAtMs,
      });
    }
    return { sent, skipped };
  }

  /** Send/skip/release one claimed QUEUED row. See flushQueued. */
  private async flushClaimed(
    entry: {
      id: string;
      channel: NotificationChannel;
      templateKey: string | null;
      toAddress: string;
      subject: string | null;
      body: string;
      error: string | null;
      relatedType: string | null;
      relatedId: string | null;
    },
    opts: {
      nowAt: () => Date;
      config: NotificationsConfig;
      marketing: boolean;
      internal: boolean;
      urgent: boolean;
      claimToken: string;
    },
  ): Promise<'sent' | 'skipped' | 'released' | 'failed'> {
    const { nowAt, config, marketing, internal, urgent, claimToken } = opts;
    // Decision instant for the stale-reminder / quiet-hours checks
    // below; sentAt and retry scheduling re-read nowAt() at
    // completion so a slow provider call is stamped when it
    // finished, on the same anchored clock.
    const now = nowAt();
    const release = async (error: string | null): Promise<'released'> => {
      await this.prisma.notificationLog.updateMany({
        where: { id: entry.id, status: 'QUEUED', error: claimToken },
        data: { error },
      });
      return 'released';
    };
    // Round 37C: stale reminder — never text after seating/cancel.
    if (
      entry.templateKey === 'booking.reminder'
      && entry.relatedType === 'Reservation'
      && entry.relatedId
      && typeof this.prisma.reservation?.findUnique === 'function'
    ) {
      const reservation = await this.prisma.reservation.findUnique({
        where: { id: entry.relatedId },
        select: { status: true, startsAt: true },
      });
      if (
        !reservation
        || (reservation.status !== 'PENDING'
          && reservation.status !== 'CONFIRMED')
        || reservation.startsAt.getTime() <= now.getTime()
      ) {
        await this.prisma.notificationLog.updateMany({
          where: { id: entry.id, status: 'QUEUED', error: claimToken },
          data: {
            status: 'SKIPPED_NO_CONSENT',
            error: 'Reservation no longer upcoming at flush',
          },
        });
        return 'skipped';
      }
    }
    const quietApplies = !internal && !urgent
      && (entry.channel === 'SMS' || marketing);
    if (quietApplies && isQuietHour(now, config.quietHours)) {
      const attempts = parseRetryAttempts(entry.error);
      return release(
        entry.error?.startsWith('retry:')
          ? entry.error
          : attempts > 0
            ? retryMarker(attempts, 'Quiet hours', marketing, {
                internal,
                now: now.getTime() - retryBackoffMs(attempts),
              })
            : marketing ? 'Quiet hours:marketing' : 'Quiet hours:transactional',
      );
    }
    // Round 19B: internal staff mail skips the guest-consent
    // recheck (same rule as send()); placeholder recipients and
    // over-long SMS bodies queued before those guards existed
    // are stopped here instead of delivered.
    if (
      (entry.channel === 'EMAIL' && isPlaceholderRecipient(entry.toAddress))
      || (entry.channel === 'SMS'
        && smsSegmentCount(entry.body) > MAX_SMS_SEGMENTS)
    ) {
      await this.prisma.notificationLog.updateMany({
        where: { id: entry.id, status: 'QUEUED', error: claimToken },
        data: {
          status: entry.channel === 'EMAIL' ? 'SKIPPED_NO_CONSENT' : 'FAILED',
          error: entry.channel === 'EMAIL'
            ? 'Recipient is an anonymized/no-email placeholder address'
            : `SMS body is ${smsSegmentCount(entry.body)} segments (max ${MAX_SMS_SEGMENTS}); shorten the template`,
        },
      });
      return 'skipped';
    }
    const consented = internal || await this.hasConsent({
      email: entry.channel === 'EMAIL' ? entry.toAddress : undefined,
      phone: entry.channel === 'SMS' ? entry.toAddress : undefined,
      channel: entry.channel,
      marketing,
    });
    if (!consented) {
      await this.prisma.notificationLog.updateMany({
        where: { id: entry.id, status: 'QUEUED', error: claimToken },
        data: { status: 'SKIPPED_NO_CONSENT', error: 'Consent withdrawn before flush' },
      });
      return 'skipped';
    }
    try {
      const to = entry.channel === 'SMS'
        ? (normalizePhoneE164(entry.toAddress) ?? entry.toAddress)
        : entry.toAddress;
      // Round 41B: flush keeps the full 3-attempt SMTP budget
      // (~121s worst case) — unlike the outbox handler path it
      // runs under the 10m claim lease, not a handler timeout,
      // and it is the durable retry the handler defers to.
      // Round 44B bounds how many such sends one run starts
      // (flushSendBudgetMs), not the budget of each send.
      const result = entry.channel === 'EMAIL'
        ? await this.email.send({
            // Round 18A: rows queued before subject sanitising
            // must not carry CRLF into the header on flush.
            to, subject: sanitizeSubject(entry.subject ?? restaurantName()),
            text: entry.body,
          })
        : await this.sms.send(to, entry.body);
      await this.prisma.notificationLog.updateMany({
        where: { id: entry.id, status: 'QUEUED', error: claimToken },
        data: {
          status: result.stubbed ? 'STUBBED' : 'SENT',
          sentAt: nowAt(), providerRef: result.providerRef ?? null, error: null,
          toAddress: to,
        },
      });
      return 'sent';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = parseRetryAttempts(entry.error) + 1;
      const retry =
        isTransientDeliveryError(err) && attempts < MAX_DELIVERY_ATTEMPTS;
      await this.prisma.notificationLog.updateMany({
        where: { id: entry.id, status: 'QUEUED', error: claimToken },
        data: retry
          ? {
              status: 'QUEUED',
              error: retryMarker(attempts, message, marketing, {
                internal, now: nowAt().getTime(),
              }),
            }
          : { status: 'FAILED', error: message },
      });
      return 'failed';
    }
  }
}
