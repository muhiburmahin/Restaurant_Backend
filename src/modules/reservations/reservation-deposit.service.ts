/**
 * Reservation deposit service — takes, resumes and refunds booking deposits,
 * retrying safely when a payment step fails.
 */
import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError } from '../../common/errors/app-error';
import { PaymentsService } from '../payments/payments.service';
import {
  PAYMENT_INTENT_REUSE_WAIT_MS,
  STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS,
  STRIPE_CALL_WORST_CASE_MS,
} from '../payments/payments-shared';
import { restaurantName } from '../../config/brand';
import { serializeReservation } from './reservation-presenter';
import type { ReservationContextService } from './reservation-context.service';
import {
  DEPOSIT_FORFEIT_EVENT,
  DEPOSIT_REFUND_EVENT,
  type DepositIntentPayload,
  type DepositRefundPayload,
} from './reservations.types';

/** DB reads/writes around the provider calls in one handler run. */
const DEPOSIT_HANDLER_DB_MARGIN_MS = 30_000;

/**
 * Round 43B handler-timeout alignment (same accounting as rounds
 * 41B notifications / 42B gift-cards + staff). These were the last
 * outbox handlers still at the 30s default while calling Stripe:
 * one provider call alone runs up to STRIPE_CALL_WORST_CASE_MS
 * (61s: 20s timeout x 3 SDK attempts + retry sleep), so the
 * drainer abandoned deposit handlers mid-call, burned an attempt
 * on the 1m-backoff redelivery, and only the idempotency keys
 * absorbed the overlap. Inventory of the three registrations in
 * ReservationsService.onModuleInit:
 *
 * - DEPOSIT_INTENT_EVENT -> processDepositIntent ->
 *   payments.createIntent. Stripe calls by path: fresh intent =
 *   superseded-cancel + create; reused pending = retrieve, plus
 *   an auto-refund when it succeeded against a cancelled/no-show
 *   reservation, or (canceled/missing/mismatched at the provider)
 *   a recursive fresh create, with the mismatch path also
 *   cancelling the mismatched intent first; reused without a
 *   providerRef = the bounded reuse wait + create under the
 *   original key. Worst case is therefore 2 full calls + 1
 *   best-effort cancel — the cancel is single-attempt since round
 *   43B (best-effort + idempotent, webhook backstop), which is
 *   what makes this fit the tick at all: at full retries the
 *   3-call path is 183s + wait + DB, past the 180s ceiling below.
 *   The superseded-cancel loop is counted once: createIntent's
 *   advisory-locked claim supersedes every pending sibling before
 *   minting, so at most one pending intent per reservation exists
 *   for it to cancel (a hand-edited DB breaking that invariant
 *   is the residual; abandonment is then absorbed by the payload
 *   idempotency key + pending-row reuse on redelivery).
 * - DEPOSIT_REFUND_EVENT -> processDepositRefund ->
 *   refundDepositSlices: one refunds.create per captured deposit
 *   payment slice, and the slice count is unbounded (every
 *   modify/top-up can add a payment), so no timeout covers it.
 *   Like the round-42B gift loop it is time-boxed instead: slices
 *   only start inside DEPOSIT_REFUND_INLINE_BUDGET_MS (the first
 *   slice always starts, so every delivery makes progress), and
 *   a remainder is deferred by enqueueing a fresh copy of the
 *   same event for the next drain — a fresh event, not a throw,
 *   so deferral does not burn one of the 5 outbox attempts per
 *   batch of slices. Dedupe-safe: slices already refunded under
 *   this payload's idempotency base count toward the amount on
 *   redelivery (round 37C) and each slice's refund key is
 *   per-payment, so even a duplicate deferred event (enqueue
 *   landed, handler then abandoned) replays instead of
 *   double-refunding. depositStatus is only finalized by the
 *   delivery that finishes the slices. Round 44C: direct callers
 *   (attemptDepositRefund on the HTTP cancel/modify/no-show
 *   paths) now pass HTTP_INLINE_REFUND_BUDGET_MS instead of
 *   running the slice loop unbounded behind the 60s default
 *   request timeout; a deferred remainder rides the fresh event
 *   above and the attempt reports refundPending, so the response
 *   is honest about money still in flight. The expire-holds job
 *   passes its remaining sweep budget (see reservations-admin).
 * - DEPOSIT_FORFEIT_EVENT -> processDepositForfeit: DB-only (no
 *   provider call), but four sequential round trips sat under
 *   the same 30s default; explicit headroom like the round-42B
 *   gift refunded handler. Idempotent via the status + coverage
 *   re-check before the updateMany.
 *
 * Every timeout stays inside the outbox deliver budget (claim
 * stale 10m - 1m = 540s) and the jobs tick: the outbox stage is
 * deadline-capped at one 5m job timeout, so worst-case overshoot
 * is 300s + timeout <= 480s tick budget. Reducing SDK retries on
 * the money calls themselves was rejected: the retries reuse the
 * idempotency key and are what let a lost response reconcile
 * in-process (round 12); only the best-effort cancel lost them.
 */
export const DEPOSIT_REFUND_INLINE_BUDGET_MS = 60_000;
export const DEPOSIT_INTENT_HANDLER_TIMEOUT_MS =
  2 * STRIPE_CALL_WORST_CASE_MS
  + STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS
  + PAYMENT_INTENT_REUSE_WAIT_MS
  + DEPOSIT_HANDLER_DB_MARGIN_MS;
export const DEPOSIT_REFUND_HANDLER_TIMEOUT_MS =
  DEPOSIT_REFUND_INLINE_BUDGET_MS
  + STRIPE_CALL_WORST_CASE_MS
  + DEPOSIT_HANDLER_DB_MARGIN_MS;
export const DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS =
  2 * DEPOSIT_HANDLER_DB_MARGIN_MS;

/**
 * Round 48B: reduce any (possibly legacy/poisoned) deposit-refund
 * payload to the minimal shape — reservation id, optional string
 * actor id, episode idempotency base. Legacy amount/reason/
 * forfeit/held fields are dropped, never read. Enqueue only
 * strips (a malformed base must not roll back the caller's
 * cancel/modify transaction); the handler additionally validates
 * the base shape via validatedDepositRefundPayload and refuses
 * anything else, so the event dead-letters visibly for admin
 * review rather than refunding under an unscoped key (a colliding
 * base would replay/conflict against another episode's slices in
 * the payments module).
 */
function minimalDepositRefundPayload(payload: DepositRefundPayload): {
  reservationId: string;
  actorId?: string;
  idempotencyKey: string;
} {
  return {
    reservationId: payload.reservationId,
    ...(typeof payload.actorId === 'string' && payload.actorId
      ? { actorId: payload.actorId }
      : {}),
    idempotencyKey: payload.idempotencyKey,
  };
}

function validatedDepositRefundPayload(payload: DepositRefundPayload): {
  reservationId: string;
  actorId?: string;
  idempotencyKey: string;
} {
  if (!payload || typeof payload.reservationId !== 'string' || !payload.reservationId) {
    throw new Error('reservation.deposit_refund_requested payload is missing reservationId.');
  }
  const prefix = `reservation-refund:${payload.reservationId}:`;
  const episode =
    typeof payload.idempotencyKey === 'string'
      ? payload.idempotencyKey.slice(prefix.length)
      : '';
  if (
    typeof payload.idempotencyKey !== 'string'
    || !payload.idempotencyKey.startsWith(prefix)
    || !/^(cancel|modify|no-show|hold-expired):v\d+$/.test(episode)
  ) {
    throw new Error(
      `Deposit refund for reservation ${payload.reservationId} refused: ` +
        `malformed idempotencyKey.`,
    );
  }
  return minimalDepositRefundPayload(payload);
}

/**
 * Reservation deposit money movement: intent creation / resume,
 * refund slices, forfeits and deposit-credit accounting. Internal
 * collaborator of ReservationsService. Refunds/forfeits are enqueued
 * as outbox rows inside the caller's transaction (enqueue*) and
 * attempted immediately by the caller (attemptDepositRefund); the
 * outbox drainer retries processDepositRefund/processDepositIntent
 * with the same idempotency keys on provider failure.
 */
export class ReservationDepositService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly context: ReservationContextService,
    private readonly logger: Logger,
  ) {}

  async markOutboxSent(eventId: string): Promise<void> {
    await this.prisma.outboxEvent
      .updateMany({
        where: { id: eventId, status: 'PENDING' },
        data: { status: 'SENT', processedAt: new Date() },
      })
      .catch((err: unknown) => {
        // Round 37C: was a silent swallow. The event stays PENDING
        // and the drainer redelivers (refund slices are idempotent
        // per idempotency base), but the failure must be visible.
        this.logger.warn(
          `Could not mark deposit outbox event ${eventId} SENT; ` +
            `drainer will redeliver: ${String(err)}`,
        );
      });
  }

  /**
   * Create (or idempotently replay) the deposit intent for an amount
   * due. The deterministic idempotency key is per reservation+amount+
   * version, so retries/resume for the same additionalDue return the
   * same Stripe intent instead of stacking intents.
   */
  async processDepositIntent(payload: DepositIntentPayload) {
    // Round 49B payload distrust (mirrors round 48B refunds): the
    // event payload is not authority for money movement. Legacy
    // payloads carried the guest code (a credential — code + phone
    // unlocks guest actions — whose presence let anonymize's
    // identity scan dead-letter the intent) plus a trusted
    // amountCents/idempotencyKey. Everything is re-derived from
    // DB state at delivery time: due = depositRequiredCents -
    // depositCreditCents (captured - succeeded refunds - forfeit
    // ledger), which is exactly the additionalDue both creation
    // sites computed inside their transaction (create: credit 0;
    // modify: creditAfterForfeit, with the forfeit ledger row
    // persisted in the same transaction), the code from the row
    // (Stripe description/metadata only, never logged), and the
    // idempotency key from id + due + row version — identical to
    // the creation-site key unless the row moved on, in which
    // case createIntent's pending-sibling reuse/supersede absorbs
    // the re-mint. A poisoned payload therefore cannot mint a
    // wrong-amount intent, and sequential/stale deliveries
    // converge on the current due (covered deposit => null).
    if (!payload || typeof payload.reservationId !== 'string' || !payload.reservationId) {
      throw new Error(
        'reservation.deposit_intent_requested payload is missing reservationId.',
      );
    }
    const reservation = await this.prisma.reservation.findUnique({
      where: { id: payload.reservationId },
      select: {
        id: true, status: true, code: true,
        depositRequiredCents: true, version: true,
      },
    });
    if (!reservation || reservation.status === 'CANCELLED' || reservation.status === 'NO_SHOW') {
      return null;
    }
    const credit = await this.depositCreditCents(this.prisma, reservation.id);
    const due = reservation.depositRequiredCents - credit;
    if (due <= 0) return null;
    return this.payments.createIntent({
      purpose: 'RESERVATION_DEPOSIT',
      amountCents: due,
      reservationId: reservation.id,
      description: `${restaurantName()} reservation deposit ${reservation.code}`,
      metadata: { reservationCode: reservation.code },
      idempotencyKey: `reservation-deposit:${reservation.id}:${due}:v${reservation.version}`,
    });
  }

  /** Guest resume-payment for a PENDING hold whose intent never landed. */
  async resumePayment(code: string, phone: string) {
    const reservation = await this.context.findByCodeVerified(code, phone);
    const ctx = await this.context.contextForReservation(this.prisma, reservation);
    if (reservation.status !== 'PENDING') {
      return {
        ...serializeReservation(reservation, ctx),
        payment: null,
        additionalDepositDueCents: 0,
        message: 'No deposit payment is outstanding for this reservation.',
      };
    }
    if (reservation.holdExpiresAt && reservation.holdExpiresAt <= new Date()) {
      throw AppError.conflict(
        'This deposit hold has expired. Please book again or call the restaurant.',
        { field: 'code', status: reservation.status },
      );
    }
    const credit = await this.depositCreditCents(this.prisma, reservation.id);
    const due = reservation.depositRequiredCents - credit;
    if (due <= 0) {
      return {
        ...serializeReservation(reservation, ctx),
        payment: null,
        additionalDepositDueCents: 0,
        message: 'The deposit is already covered.',
      };
    }
    const payment = await this.processDepositIntent({
      reservationId: reservation.id,
    });
    return {
      ...serializeReservation(reservation, ctx),
      payment,
      additionalDepositDueCents: due,
    };
  }

  /**
   * Perform a queued deposit refund. Idempotent per payment slice;
   * depositStatus is only advanced to REFUNDED / DEPOSIT_FORFEITED /
   * PARTIALLY_REFUNDED after the provider confirms, recomputed from
   * actual refund rows. Throws on failure so the outbox retries.
   */
  async processDepositRefund(
    payload: DepositRefundPayload,
    opts: { inlineBudgetMs?: number } = {},
  ) {
    const { results } = await this.processDepositRefundBounded(payload, opts);
    return results;
  }

  /**
   * processDepositRefund plus the deferral flag, for the inline
   * attempt's honest refundPending (round 44C). The public shape
   * above is unchanged for the outbox handler / facade callers.
   *
   * Round 48B payload distrust (mirrors round 47C order refunds):
   * the event payload is not authority for money movement. Legacy
   * payloads carried amountCents/forfeitCents/heldAfterCents plus
   * the free-text cancel/no-show reason; the reason can contain
   * guest PII, so anonymize's identity scan could dead-letter the
   * event and strand the refund, and the amounts were trusted
   * (only capped by refundable slices). No policy input needs the
   * payload: every creation site persists its decision in the same
   * transaction before enqueueing — the forfeit as a
   * DEPOSIT_FORFEIT_EVENT ledger row (waivers/fees/policy flags
   * are all reflected by that row's amount or absence), the held
   * amount as depositRequiredCents, and the outcome as the
   * reservation status. So the handler re-derives the refundable
   * excess from DB state at delivery time:
   *
   *   excess = max(0, paidNet - pendingRefunds - forfeited - held)
   *
   * paidNet = captured deposit payments minus SUCCEEDED refunds;
   * pendingRefunds nets provider-pending slices (any episode) so
   * concurrent/earlier events cannot refund into the forfeit or
   * held portion; held = depositRequiredCents while the booking
   * is live or COMPLETED (deposit applied to the bill — only the
   * excess over the required amount is still owed back), else 0
   * for CANCELLED/NO_SHOW. Deriving at delivery also fixes the
   * stacked-episode over-refund the trusted amounts allowed (a
   * pending modify refund plus a later cancel refund could sum
   * past the forfeit): sequential deliveries converge on the
   * same end state and total refunds never exceed
   * captured - forfeited - held. The slice loop keeps its
   * episode-total contract (round 37C): it is handed
   * priorUnderBase + excess, so its prior-refund subtraction
   * leaves exactly the excess to slice. The reason comes from
   * the reservation row's cancelReason (null after anonymize
   * scrub, hence the status-generic fallback), never the payload.
   * A missing reservation or a malformed idempotency base throws
   * so the event retries/dead-letters visibly for admin review
   * instead of silently moving or dropping money.
   */
  private async processDepositRefundBounded(
    payload: DepositRefundPayload,
    opts: { inlineBudgetMs?: number } = {},
  ) {
    const minimal = validatedDepositRefundPayload(payload);
    const reservation = await this.prisma.reservation.findUnique({
      where: { id: minimal.reservationId },
      select: { status: true, depositRequiredCents: true, cancelReason: true },
    });
    if (!reservation) {
      throw new Error(
        `Deposit refund for reservation ${minimal.reservationId} refused: ` +
          `reservation is missing.`,
      );
    }
    const [paidNet, forfeited, pendingRefunds, priorUnderBase] =
      await Promise.all([
        this.depositPaidCents(minimal.reservationId),
        this.forfeitedCents(this.prisma, minimal.reservationId),
        this.prisma.refund.findMany({
          where: {
            payment: {
              reservationId: minimal.reservationId,
              purpose: 'RESERVATION_DEPOSIT',
            },
            status: 'PENDING',
          },
          select: { amountCents: true },
        }),
        this.prisma.refund.findMany({
          where: {
            payment: {
              reservationId: minimal.reservationId,
              purpose: 'RESERVATION_DEPOSIT',
            },
            status: { in: ['SUCCEEDED', 'PENDING'] },
            idempotencyKey: { contains: `:${minimal.idempotencyKey}:` },
          },
          select: { amountCents: true },
        }),
      ]);
    const heldCents =
      reservation.status === 'CANCELLED' || reservation.status === 'NO_SHOW'
        ? 0
        : reservation.depositRequiredCents;
    const excessCents = Math.max(
      0,
      paidNet
        - pendingRefunds.reduce((sum, r) => sum + r.amountCents, 0)
        - forfeited
        - heldCents,
    );
    const priorCents = priorUnderBase.reduce(
      (sum, r) => sum + r.amountCents,
      0,
    );
    const reason = reservation.cancelReason?.trim()
      ? reservation.cancelReason
      : reservation.status === 'NO_SHOW'
        ? 'No-show deposit refunded'
        : reservation.status === 'CANCELLED'
          ? 'Reservation cancelled'
          : 'Deposit reduced after modification';
    const { results, deferred } = await this.refundDepositSlicesBounded(
      minimal.reservationId,
      priorCents + excessCents,
      reason,
      minimal.actorId,
      minimal.idempotencyKey,
      opts,
    );
    if (deferred) {
      // Round 43B: remainder deferred to a fresh copy of this
      // event (see DEPOSIT_REFUND_INLINE_BUDGET_MS accounting
      // above). Enqueue BEFORE returning so the remainder is
      // never stranded; if this write fails the handler throws
      // and the original event's redelivery covers it, slices
      // already done counting toward the amount. Round 48B: the
      // copy is the minimal payload, so a legacy event's reason /
      // amounts are not re-persisted. depositStatus is left for
      // the delivery that finishes the slices.
      await this.enqueueDepositRefund(this.prisma, minimal);
      this.logger.warn(
        `Deposit refund for reservation ${minimal.reservationId} ` +
          `deferred remaining slices to a fresh outbox event ` +
          `(inline budget ${opts.inlineBudgetMs}ms exceeded).`,
      );
      return { results, deferred: true };
    }
    // Finalize depositStatus from the same DB-derived figures.
    // COMPLETED owns its status (deposit applied to the bill,
    // PAID) and PENDING means a later modify re-opened a deposit
    // due and owns PENDING — a stale refund event must not
    // clobber either (the trusted heldAfterCents could).
    if (reservation.status !== 'COMPLETED' && reservation.status !== 'PENDING') {
      const remainingPaid = await this.depositPaidCents(minimal.reservationId);
      const depositStatus =
        heldCents > 0 && remainingPaid - forfeited >= heldCents
          ? 'DEPOSIT_HELD'
          : remainingPaid <= 0
            ? 'REFUNDED'
            : forfeited > 0 && remainingPaid <= forfeited
              ? 'DEPOSIT_FORFEITED'
              : 'PARTIALLY_REFUNDED';
      await this.prisma.reservation.updateMany({
        where: { id: minimal.reservationId },
        data: { depositStatus },
      });
    }
    return { results, deferred: false };
  }

  async refundDepositSlices(
    reservationId: string,
    amountCents: number,
    reason: string,
    actorId: string | undefined,
    idempotencyBase: string,
    opts: { inlineBudgetMs?: number } = {},
  ) {
    const { results } = await this.refundDepositSlicesBounded(
      reservationId, amountCents, reason, actorId, idempotencyBase, opts,
    );
    return results;
  }

  /**
   * Slice loop with the round-43B inline budget: with a budget, a
   * slice only starts inside it (the first slice always starts,
   * guaranteeing progress per delivery); `deferred` reports that
   * a refundable slice remained unstarted past the budget, for
   * the caller to re-enqueue. Without a budget the loop is
   * unbounded; round 44C HTTP callers pass
   * HTTP_INLINE_REFUND_BUDGET_MS so that arm is only reachable
   * from direct/internal calls, not from a request.
   */
  private async refundDepositSlicesBounded(
    reservationId: string,
    amountCents: number,
    reason: string,
    actorId: string | undefined,
    idempotencyBase: string,
    opts: { inlineBudgetMs?: number },
  ) {
    const startedAt = Date.now();
    const payments = await this.prisma.payment.findMany({
      where: {
        reservationId,
        purpose: 'RESERVATION_DEPOSIT',
        status: { in: ['DEPOSIT_HELD', 'PAID', 'PARTIALLY_REFUNDED'] },
      },
      // Round 55C: slice math needs only id/amounts; full payment
      // + refund rows (providerMeta JSON) were fetched per handler.
      select: {
        id: true, amountCents: true,
        refunds: {
          where: { status: { in: ['SUCCEEDED', 'PENDING'] } },
          select: { amountCents: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    // Round 37C: handler idempotency across redelivery. The slices
    // below key refunds per payment, so a redelivery after a crash
    // (or after attemptDepositRefund succeeded but markOutboxSent
    // failed) recomputed `remaining` from the full amount: with two
    // deposit payments it refunded the SECOND payment as well, and
    // with one it threw "no refundable payment" into dead-letter.
    // Refunds already recorded under this idempotency base count
    // toward the amount. Stored keys are payment-scoped by the
    // payments module (`<paymentId>:<base>:<paymentId>[:retryN]`),
    // hence the contains match on `:<base>:`.
    const priorRefunds = await this.prisma.refund.findMany({
      where: {
        payment: { reservationId, purpose: 'RESERVATION_DEPOSIT' },
        status: { in: ['SUCCEEDED', 'PENDING'] },
        idempotencyKey: { contains: `:${idempotencyBase}:` },
      },
      select: { amountCents: true },
    });
    const alreadyRefunded = priorRefunds.reduce(
      (sum, r) => sum + r.amountCents,
      0,
    );
    const results = [];
    let remaining = Math.max(0, amountCents - alreadyRefunded);
    let deferred = false;
    for (const p of payments) {
      if (remaining <= 0) break;
      const refundable =
        p.amountCents - p.refunds.reduce((s, r) => s + r.amountCents, 0);
      const slice = Math.min(refundable, remaining);
      if (slice <= 0) continue;
      // Round 43B budget gate, checked only once a real slice is
      // in hand: deferring when every remaining payment is
      // already fully refunded would re-enqueue forever.
      if (
        opts.inlineBudgetMs !== undefined
        && results.length > 0
        && Date.now() - startedAt >= opts.inlineBudgetMs
      ) {
        deferred = true;
        break;
      }
      // A FAILED refund row with our key would replay forever in the
      // payments module; suffix retries past failed attempts.
      const failedAttempts = await this.prisma.refund.count({
        where: {
          idempotencyKey: { contains: `:${idempotencyBase}:${p.id}` },
          status: 'FAILED',
        },
      });
      const key = failedAttempts
        ? `${idempotencyBase}:${p.id}:retry${failedAttempts}`
        : `${idempotencyBase}:${p.id}`;
      const result = await this.payments.refund(
        p.id,
        { amountCents: slice, reason: `Reservation deposit refund: ${reason}`, idempotencyKey: key },
        actorId,
      );
      if (result.status === 'FAILED') {
        throw new Error(`Deposit refund for payment ${p.id} failed; will retry.`);
      }
      results.push(result);
      remaining -= slice;
    }
    if (remaining > 0 && amountCents > 0 && results.length === 0) {
      throw new Error(
        `Deposit refund of ${amountCents} for reservation ${reservationId} found no refundable payment; will retry.`,
      );
    }
    return { results, deferred };
  }

  /** Enqueue a refund inside the caller's transaction; returns event id. */
  async enqueueDepositRefund(
    // Round 43B: also accepts the PrismaService itself, for the
    // deferred-remainder re-enqueue outside any transaction.
    tx: Pick<Prisma.TransactionClient, 'outboxEvent'>,
    payload: DepositRefundPayload,
  ): Promise<string> {
    // Round 48B: persist only the minimal payload (see
    // DepositRefundPayload) so no free-text reason or trusted
    // amount ever rides in the outbox row.
    const minimal = minimalDepositRefundPayload(payload);
    const event = await tx.outboxEvent.create({
      data: {
        aggregateType: 'Reservation',
        aggregateId: minimal.reservationId,
        eventType: DEPOSIT_REFUND_EVENT,
        payload: minimal as unknown as Prisma.InputJsonValue,
      },
    });
    return event.id;
  }

  /** Best-effort immediate refund attempt; outbox remains the backstop. */
  async attemptDepositRefund(
    eventId: string | null,
    payload: DepositRefundPayload,
    opts: { inlineBudgetMs?: number } = {},
  ): Promise<{ refunds: unknown[]; refundPending: boolean }> {
    try {
      // With a budget (expire-holds job, round-44C HTTP paths), a
      // deferred remainder rides the fresh event
      // processDepositRefundBounded enqueued, so marking the
      // original SENT below strands nothing — but the caller must
      // be told the refund is still pending, not completed. A
      // slice the provider left PENDING is likewise not money
      // returned yet, however cleanly the attempt itself ran.
      const { results: refunds, deferred } =
        await this.processDepositRefundBounded(payload, opts);
      if (eventId) await this.markOutboxSent(eventId);
      return {
        refunds,
        refundPending:
          deferred
          || refunds.some((r) => (r as { status?: string }).status !== 'SUCCEEDED'),
      };
    } catch (err) {
      this.logger.warn(
        `Deposit refund for reservation ${payload.reservationId} deferred to outbox: ${String(err)}`,
      );
      return { refunds: [], refundPending: true };
    }
  }

  /** Captured deposit net of succeeded refunds (includes forfeited). */
  async depositPaidCents(
    reservationId: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    const payments = await client.payment.findMany({
      where: {
        reservationId,
        purpose: 'RESERVATION_DEPOSIT',
        status: { in: ['DEPOSIT_HELD', 'PAID', 'PARTIALLY_REFUNDED'] },
      },
      // Round 55C: amounts only (see slice loop).
      select: {
        amountCents: true,
        refunds: {
          where: { status: 'SUCCEEDED' },
          select: { amountCents: true },
        },
      },
    });
    return payments.reduce(
      (sum, p) => sum + p.amountCents - p.refunds.reduce((s, r) => s + r.amountCents, 0),
      0,
    );
  }

  /** Total deposit already forfeited (recorded as outbox events). */
  async forfeitedCents(
    client: PrismaService | Prisma.TransactionClient,
    reservationId: string,
  ): Promise<number> {
    // Round 48B: no take cap — this ledger is now also the refund
    // handler's authority for the forfeited total, so a truncated
    // sum would overstate the refundable excess. Rows are bounded
    // by the reservation's own transitions.
    const events = await client.outboxEvent.findMany({
      where: { aggregateId: reservationId, eventType: DEPOSIT_FORFEIT_EVENT },
      select: { payload: true },
    });
    return events.reduce((sum, e) => {
      const amount = (e.payload as { amountCents?: unknown } | null)?.amountCents;
      // Round 54C: the ledger row is an outbox payload, so its
      // amount is not trusted beyond shape — enqueueForfeit only
      // writes positive integer cents. A negative/fractional/NaN
      // amount (poisoned or corrupt row) previously inflated the
      // refundable excess into the held portion (or NaN'd it);
      // count only amounts the writer could have produced.
      return sum
        + (typeof amount === 'number' && Number.isInteger(amount) && amount > 0
          ? amount
          : 0);
    }, 0);
  }

  /** Deposit still credited to the booking (captured - refunds - forfeits). */
  async depositCreditCents(
    client: PrismaService | Prisma.TransactionClient,
    reservationId: string,
  ): Promise<number> {
    const [paid, forfeited] = await Promise.all([
      this.depositPaidCents(reservationId, client),
      this.forfeitedCents(client, reservationId),
    ]);
    return Math.max(0, paid - forfeited);
  }

  async enqueueForfeit(
    tx: Prisma.TransactionClient,
    reservationId: string,
    amountCents: number,
  ): Promise<void> {
    if (amountCents <= 0) return;
    // Round 48B: amountCents is the forfeit ledger the credit and
    // refund derivations sum, so it stays; the free-text reason
    // (guest/staff words, possible PII) does not ride in the
    // payload — nothing read it, and anonymize's identity scan
    // could dead-letter the event. The reason remains on the
    // reservation row / status history / audit log.
    await tx.outboxEvent.create({
      data: {
        aggregateType: 'Reservation',
        aggregateId: reservationId,
        eventType: DEPOSIT_FORFEIT_EVENT,
        payload: { reservationId, amountCents } as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * DEPOSIT_FORFEIT_EVENT handler: once a cancelled/no-show
   * reservation's remaining captured deposit is fully covered by
   * recorded forfeits, mark the deposit forfeited.
   */
  async processDepositForfeit(payload: {
    reservationId: string;
    amountCents: number;
  }): Promise<void> {
    const r = await this.prisma.reservation.findUnique({
      where: { id: payload.reservationId },
      select: { status: true },
    });
    if (r && (r.status === 'CANCELLED' || r.status === 'NO_SHOW')) {
      const remaining = await this.depositPaidCents(payload.reservationId);
      const forfeited = await this.forfeitedCents(this.prisma, payload.reservationId);
      if (remaining > 0 && remaining <= forfeited) {
        await this.prisma.reservation.updateMany({
          where: { id: payload.reservationId },
          data: { depositStatus: 'DEPOSIT_FORFEITED' },
        });
      }
    }
  }
}
