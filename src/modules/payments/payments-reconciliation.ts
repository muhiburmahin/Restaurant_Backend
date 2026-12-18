import type { Payment, Prisma, Refund } from '@prisma/client';
import { JOB_TIMEOUT_MS } from '../../common/jobs/jobs.service';
import { writeAudit } from '../audit-logs/shared.util';
import {
  PaymentsCollaborator,
  STRIPE_CALL_WORST_CASE_MS,
} from './payments-shared';

/**
 * Round 39B — stale payment / PENDING-refund reconciliation.
 *
 * Before this job, money state moved only on a webhook, a guest
 * confirm-status poll, or a guest/admin retry. A lost webhook (endpoint
 * down past Stripe's retry window, secret rotated, event acked by a
 * misconfigured endpoint) stranded rows forever:
 *   - Payment PENDING/UNPAID whose intent actually succeeded (guest
 *     paid, order never marked paid — then the unpaid-order sweep
 *     cancels it) or was canceled;
 *   - Refund PENDING whose provider refund succeeded/failed (balance
 *     stays reserved in refund() forever, gift cards never clawed).
 *
 * This job is the bounded backstop. It re-reads the provider object
 * server-side (the same trust level as confirmStatus's retrieve) and
 * transitions ONLY through the existing CAS/idempotent paths:
 * applySucceeded / applyFailed (status CAS + purpose side effects),
 * finalizePendingRefund / failPendingRefund (refund CAS + monotonic
 * totals + outbox). It never creates a payment, never captures, and
 * issues a refund in exactly one replay case (below). A concurrent
 * webhook winning the CAS is a counted no-op, never a double-apply.
 *
 * Stub mode: STUB_DEMO rows are excluded by the selection predicate —
 * there is no provider to re-check and the job must never fabricate a
 * settlement (demo confirmation stays the explicit confirmStatus
 * path). STRIPE rows while Stripe is unconfigured (keys removed /
 * not yet set by the owner) are skipped with an hourly log warning:
 * alerting per row would flood staff for a configuration problem,
 * and guessing a state would move real money on no evidence.
 *
 * Thresholds, from existing timeouts/TTLs:
 *   - STALE 15m: webhooks normally land in seconds and a crashed
 *     webhook claim is reclaimable after WEBHOOK_CLAIM_STALE_MS (5m);
 *     15m is 3x that, equals the reservation hold / failed-order TTL,
 *     and lands before the 30m unpaid-order expiry so a lost-webhook
 *     capture can still settle the order instead of auto-refunding.
 *     Younger rows are never touched (guest may be mid-3DS).
 *   - Rotation: a checked-but-unresolved row is touched (updatedAt +
 *     providerMeta.reconcile stamp, CAS on the snapshot updatedAt) so
 *     it is re-checked at most every stale window and a backlog of
 *     abandoned checkouts cannot starve newer rows behind the batch
 *     cap. Gateway errors are NOT touched: the row retries next tick.
 *   - Payment selection window 30d by createdAt: requires_* intents
 *     are normally abandoned checkouts and are re-polled, never
 *     failed or alerted (the guest may still pay; webhook /
 *     confirmStatus settle it whenever they do). Past 30d the job
 *     stops polling them; the rows remain settleable by webhook.
 *   - Alert ages: missing providerRef / unreplayable refund 24h,
 *     provider-processing intent / provider-pending refund 7d
 *     (async payment methods and bank refunds legitimately take
 *     days). Alerts are audit + payment.alert outbox (staff email),
 *     throttled to one per action+entity per 24h via the audit log
 *     itself, so a permanently stuck row mails daily, not per tick.
 *   - Refund replay window 12h: a PENDING refund with no providerRef
 *     died in the ambiguous create window (round 12). Re-issuing
 *     refunds.create with the ORIGINAL idempotency key returns the
 *     original refund instead of a second one — but only while
 *     Stripe still honours the key (24h retention; 12h leaves margin
 *     for clock skew / job downtime) and only when the key is
 *     reconstructable: unkeyed refunds used `refund:<refundId>`.
 *     Keyed refunds may have used a per-retry key
 *     (`<scopedKey>:retry:<priorUpdatedAt>`, round 18) that cannot be
 *     reconstructed from the row, so replaying them under the scoped
 *     key could issue a SECOND refund — they are alert-only and
 *     resolve via the charge.refunded webhook or manual dashboard
 *     reconciliation. Persisting the provider idempotency key on the
 *     Refund row (schema change) would close that gap.
 *
 * Bounds (round 38B pattern): per-tick batch caps per lane, a shared
 * deadline after which no new item starts, per-item isolation (one
 * poison row / gateway error never blocks the batch). The jobs
 * framework additionally caps the job at its 5m timeout and refuses
 * overlapping invocations; the tick advisory lock excludes other
 * instances. Round 43B: the internal budget is derived so the
 * deadline overshoot (one in-flight item: a single Stripe call —
 * retrieve or replay-create — plus its DB finalize/alert) still
 * finishes inside that 5m job timeout instead of being abandoned
 * mid-call by it; see RECONCILE_BUDGET_MS. Residual: the framework
 * clamps a stage to the tick's remaining budget but does not thread
 * that remainder into the job, so a pass starting late in a tick
 * can still be abandoned by the clamp and keep running past the
 * tick — the in-flight guard then skips the next tick's pass on
 * this instance, and every transition it can still make is a
 * CAS/idempotency-key replay, so a concurrent pass on another
 * instance cannot double-apply. Index note (round 55C
 * correction): BOTH lanes select/order by updatedAt, so Refund
 * (status, createdAt) does not serve the refund lane's stale
 * predicate or sort either; Payment has (purpose, status) and
 * (createdAt) but no (status, updatedAt). Both lanes scan their
 * PENDING subset (batch-capped 25+25, acceptable at
 * single-restaurant volume). Migration 0008 (owner decision):
 * Payment (status, updatedAt) — provider is near-constant, so
 * it need not lead — and Refund (status, updatedAt).
 */

export const RECONCILE_STALE_MS = 15 * 60_000;
export const RECONCILE_PAYMENT_WINDOW_MS = 30 * 24 * 60 * 60_000;
export const RECONCILE_ALERT_AGE_MS = 24 * 60 * 60_000;
export const RECONCILE_PROCESSING_ALERT_MS = 7 * 24 * 60 * 60_000;
export const RECONCILE_REFUND_REPLAY_WINDOW_MS = 12 * 60 * 60_000;
export const RECONCILE_ALERT_THROTTLE_MS = 24 * 60 * 60_000;
export const RECONCILE_PAYMENT_BATCH_CAP = 25;
export const RECONCILE_REFUND_BATCH_CAP = 25;
/** Selection queries + one item's DB finalize/alert/touch writes. */
const RECONCILE_DB_MARGIN_MS = 30_000;
/**
 * Internal budget (round 43B): no new item starts past this, and
 * the one item that started just before it costs at most one
 * Stripe call (STRIPE_CALL_WORST_CASE_MS) + DB margin, so the
 * whole pass ends inside the jobs framework's per-job timeout
 * (JOB_TIMEOUT_MS) rather than being abandoned mid-call at it.
 * The old flat 4m budget overshot that by ~30s at the provider
 * worst case (240s + 61s + DB > 300s). Batch caps (25+25) are
 * unchanged: at the provider worst case the deadline, not the
 * cap, is what ends the pass, and untouched rows keep their
 * stale updatedAt so the next tick takes them first.
 */
export const RECONCILE_BUDGET_MS =
  JOB_TIMEOUT_MS - STRIPE_CALL_WORST_CASE_MS - RECONCILE_DB_MARGIN_MS;
const UNCONFIGURED_WARN_INTERVAL_MS = 60 * 60_000;

export interface ReconcileLaneSummary {
  checked: number;
  resolved: number;
  alerted: number;
  alertSuppressed: number;
  errors: number;
}

export interface ReconcileSummary {
  payments: ReconcileLaneSummary;
  refunds: ReconcileLaneSummary;
  /** CAS lost to a concurrent webhook/retry: already settled. */
  raceSkipped: number;
  /** Selected but not started before the deadline; next tick. */
  deadlineSkipped: number;
  /** STRIPE candidates exist but no Stripe key is configured. */
  unconfigured: boolean;
}

function lane(): ReconcileLaneSummary {
  return { checked: 0, resolved: 0, alerted: 0, alertSuppressed: 0, errors: 0 };
}

type RefundWithPayment = Refund & { payment: Payment };

export class PaymentsReconciliation extends PaymentsCollaborator {
  /**
   * Instance-clock epoch of the last unconfigured warning
   * (round 52C). This is an in-memory duration throttle, so it is
   * read/written on Date.now() only — like the jobs service's warn
   * throttles. It previously stored the injected `now`, mixing
   * domains across calls: a direct (instance-clock) pass followed
   * by anchored passes lagging the instance suppressed the warning
   * for the lag plus an hour, and an anchored stamp followed by a
   * direct pass re-warned immediately.
   */
  private lastUnconfiguredWarnAtMs = 0;

  /**
   * One reconciliation pass. Registered as the
   * 'payments.reconcile-stale' job; also callable directly (tests,
   * manual run). `now`/`deadlineMs` are injectable for tests;
   * `deadlineMs` is in `now`'s clock domain (default: now + budget),
   * never a raw instance epoch paired with an anchored now.
   */
  async reconcile(
    now = new Date(),
    deadlineMs = now.getTime() + RECONCILE_BUDGET_MS,
  ): Promise<ReconcileSummary> {
    const summary: ReconcileSummary = {
      payments: lane(),
      refunds: lane(),
      raceSkipped: 0,
      deadlineSkipped: 0,
      unconfigured: false,
    };
    const staleBefore = new Date(now.getTime() - RECONCILE_STALE_MS);
    const [payments, refunds] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          // Real provider only: stub rows have nothing to re-check
          // and must never be settled by this job; CASH / counter /
          // gift-card / loyalty rows have no gateway object.
          provider: 'STRIPE',
          status: { in: ['PENDING', 'UNPAID'] },
          updatedAt: { lt: staleBefore },
          createdAt: {
            gte: new Date(now.getTime() - RECONCILE_PAYMENT_WINDOW_MS),
          },
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: RECONCILE_PAYMENT_BATCH_CAP,
      }),
      this.prisma.refund.findMany({
        where: {
          status: 'PENDING',
          updatedAt: { lt: staleBefore },
          payment: { provider: 'STRIPE' },
        },
        include: { payment: true },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: RECONCILE_REFUND_BATCH_CAP,
      }),
    ]);

    if (!this.stripe.isConfigured) {
      // Real rows exist but there is no gateway to ask. Never guess
      // a settlement; warn (hourly) so the missing keys are visible.
      summary.unconfigured = payments.length + refunds.length > 0;
      if (
        summary.unconfigured &&
        Date.now() - this.lastUnconfiguredWarnAtMs >=
          UNCONFIGURED_WARN_INTERVAL_MS
      ) {
        this.lastUnconfiguredWarnAtMs = Date.now();
        this.logger.warn(
          `Payment reconciliation skipped: ${payments.length} stale payment(s) and ${refunds.length} stale refund(s) need Stripe, but STRIPE_SECRET_KEY is not configured.`,
        );
      }
      return summary;
    }

    // Anchored elapsed (round 51 coordinator fix): `now` may be
    // the DB-anchored tick time, which can lag the instance clock;
    // comparing raw Date.now() against an anchored deadline would
    // exhaust the budget instantly. Measure elapsed real time from
    // pass start and add it to the anchor instead.
    const startRealMs = Date.now();
    const deadlineHit = () =>
      now.getTime() + (Date.now() - startRealMs) >= deadlineMs;
    for (const payment of payments) {
      if (deadlineHit()) {
        summary.deadlineSkipped++;
        continue;
      }
      summary.payments.checked++;
      try {
        await this.reconcilePayment(payment, now, summary);
      } catch (err) {
        // Per-item isolation: a poison row never blocks the batch.
        summary.payments.errors++;
        this.logger.warn(
          `Reconcile payment ${payment.id} failed; retrying next tick: ${String(err)}`,
        );
      }
    }
    for (const refund of refunds) {
      if (deadlineHit()) {
        summary.deadlineSkipped++;
        continue;
      }
      summary.refunds.checked++;
      try {
        await this.reconcileRefund(refund, now, summary);
      } catch (err) {
        summary.refunds.errors++;
        this.logger.warn(
          `Reconcile refund ${refund.id} failed; retrying next tick: ${String(err)}`,
        );
      }
    }

    if (
      summary.payments.checked ||
      summary.refunds.checked ||
      summary.deadlineSkipped
    ) {
      this.logger.log({
        event: 'payments.reconcile',
        payments: summary.payments,
        refunds: summary.refunds,
        raceSkipped: summary.raceSkipped,
        deadlineSkipped: summary.deadlineSkipped,
      });
    }
    return summary;
  }

  // ------------------------------------------------------------ payments

  private async reconcilePayment(
    payment: Payment,
    now: Date,
    summary: ReconcileSummary,
  ): Promise<void> {
    const ageMs = now.getTime() - payment.createdAt.getTime();
    if (!payment.providerRef) {
      // Ambiguous create window (round 12): an intent may exist at
      // the provider, but re-issuing create from a background job
      // would mint a fresh payable intent for an abandoned checkout
      // when it does not. Guest retry (reusePendingIntent) remains
      // the recovery; past the alert age a human checks the
      // dashboard for an orphaned intent.
      await this.touchPayment(payment, now, null);
      if (ageMs >= RECONCILE_ALERT_AGE_MS) {
        await this.alertOnce(summary.payments, {
          action: 'payment.reconcile_unresolved',
          entityType: 'Payment',
          entityId: payment.id,
          paymentId: payment.id,
          outcome: 'missing-provider-ref',
          reason:
            'stale PENDING payment has no provider reference; an intent may exist at the provider unrecorded',
          amountCents: payment.amountCents,
          extra: { ageMs, status: payment.status },
        }, now);
      }
      return;
    }

    let intent;
    try {
      intent = await this.stripe
        .getClient()
        .paymentIntents.retrieve(payment.providerRef);
    } catch (err) {
      if ((err as { code?: string })?.code === 'resource_missing') {
        // Definitive: this account has no such intent (deleted, or
        // keys rotated to another account/mode) — it can never be
        // paid here. Mirror reusePendingIntent: fail the row so the
        // aggregate can retry, and alert once (transition is CAS,
        // so a webhook that settled first suppresses the alert).
        const applied = await this.applyFailed(
          payment.id,
          'reconcile:stripe-retrieve',
          'resource_missing',
        );
        if (applied) {
          summary.payments.resolved++;
          await this.alertOnce(summary.payments, {
            action: 'payment.reconcile_missing_intent',
            entityType: 'Payment',
            entityId: payment.id,
            paymentId: payment.id,
            outcome: 'intent-missing-at-provider',
            reason:
              'provider reports no such PaymentIntent; payment marked FAILED for retry',
            amountCents: payment.amountCents,
            extra: { providerRef: payment.providerRef, ageMs },
          }, now);
        } else {
          summary.raceSkipped++;
        }
        return;
      }
      // Gateway error: leave the row untouched so the next tick
      // retries it first; alert throttled, keep the batch moving.
      summary.payments.errors++;
      await this.alertOnce(summary.payments, {
        action: 'payment.reconcile_gateway_error',
        entityType: 'Payment',
        entityId: payment.id,
        paymentId: payment.id,
        outcome: 'gateway-error',
        reason: 'provider retrieve failed during reconciliation; will retry',
        amountCents: payment.amountCents,
        extra: {
          providerRef: payment.providerRef,
          errorName:
            err && typeof err === 'object'
              ? String((err as Record<string, unknown>).name ?? 'Error')
              : 'Error',
        },
      }, now);
      return;
    }

    if (
      intent.amount !== payment.amountCents ||
      intent.currency.toLowerCase() !== payment.currency.toLowerCase()
    ) {
      // Mirror confirmStatus: never settle mismatched money.
      await this.touchPayment(payment, now, intent.status);
      await this.alertOnce(summary.payments, {
        action: 'payment.reconcile_mismatch',
        entityType: 'Payment',
        entityId: payment.id,
        paymentId: payment.id,
        outcome: 'amount-currency-mismatch',
        reason: 'provider intent amount/currency does not match the local payment; refusing to settle',
        amountCents: payment.amountCents,
        extra: {
          providerRef: payment.providerRef,
          providerStatus: intent.status,
          providerAmountCents: intent.amount,
          providerCurrency: intent.currency,
          expectedAmountCents: payment.amountCents,
          expectedCurrency: payment.currency,
        },
      }, now);
      return;
    }

    switch (intent.status) {
      case 'succeeded': {
        const applied = await this.applySucceeded(
          payment.id,
          'reconcile:stripe-retrieve',
        );
        if (applied) summary.payments.resolved++;
        else summary.raceSkipped++;
        return;
      }
      case 'canceled': {
        const applied = await this.applyFailed(
          payment.id,
          'reconcile:stripe-retrieve',
          'canceled',
        );
        if (applied) summary.payments.resolved++;
        else summary.raceSkipped++;
        return;
      }
      case 'processing': {
        // Async payment method still settling; webhook is primary.
        await this.touchPayment(payment, now, intent.status);
        if (ageMs >= RECONCILE_PROCESSING_ALERT_MS) {
          await this.alertOnce(summary.payments, {
            action: 'payment.reconcile_unresolved',
            entityType: 'Payment',
            entityId: payment.id,
            paymentId: payment.id,
            outcome: 'provider-processing',
            reason: 'provider intent still processing past the alert age',
            amountCents: payment.amountCents,
            extra: { providerRef: payment.providerRef, ageMs },
          }, now);
        }
        return;
      }
      case 'requires_payment_method':
      case 'requires_confirmation':
      case 'requires_action': {
        // Guest has not completed checkout (or abandoned it). Never
        // fail or alert: the intent stays payable and webhook /
        // confirmStatus settle it if they return. Rotation touch
        // bounds the re-poll rate.
        await this.touchPayment(payment, now, intent.status);
        return;
      }
      default: {
        await this.touchPayment(payment, now, intent.status);
        await this.alertOnce(summary.payments, {
          action: 'payment.reconcile_unresolved',
          entityType: 'Payment',
          entityId: payment.id,
          paymentId: payment.id,
          outcome: 'unknown-provider-status',
          reason: `provider intent status ${intent.status} is not reconcilable automatically`,
          amountCents: payment.amountCents,
          extra: { providerRef: payment.providerRef, ageMs },
        }, now);
      }
    }
  }

  /**
   * Rotation touch: stamp the check and move updatedAt so the row
   * leaves the stale set for one window. CAS on the snapshot
   * updatedAt + non-terminal status: a concurrent writer (webhook
   * settlement, createIntent stamp) wins and this stamp is dropped
   * instead of clobbering its providerMeta.
   */
  private async touchPayment(
    payment: Payment,
    now: Date,
    providerStatus: string | null,
  ): Promise<void> {
    const meta =
      payment.providerMeta &&
      typeof payment.providerMeta === 'object' &&
      !Array.isArray(payment.providerMeta)
        ? (payment.providerMeta as Record<string, unknown>)
        : {};
    await this.prisma.payment.updateMany({
      where: {
        id: payment.id,
        status: { in: ['PENDING', 'UNPAID'] },
        updatedAt: payment.updatedAt,
      },
      data: {
        updatedAt: now,
        providerMeta: {
          ...meta,
          reconcile: {
            checkedAt: now.toISOString(),
            providerStatus,
          },
        } as Prisma.InputJsonValue,
      },
    });
  }

  // ------------------------------------------------------------- refunds

  private async reconcileRefund(
    refund: RefundWithPayment,
    now: Date,
    summary: ReconcileSummary,
  ): Promise<void> {
    const { payment } = refund;
    const ageMs = now.getTime() - refund.createdAt.getTime();

    if (refund.providerRef) {
      let providerRefund;
      try {
        providerRefund = await this.stripe
          .getClient()
          .refunds.retrieve(refund.providerRef);
      } catch (err) {
        if ((err as { code?: string })?.code === 'resource_missing') {
          // The refund id we recorded does not exist in this
          // account (key rotation). Money may still have moved in
          // the other account, so never free the reserved balance
          // on this evidence — alert and keep PENDING.
          await this.touchRefund(refund, now);
          await this.alertOnce(summary.refunds, {
            action: 'payment.reconcile_missing_refund',
            entityType: 'Refund',
            entityId: refund.id,
            paymentId: payment.id,
            outcome: 'refund-missing-at-provider',
            reason:
              'provider reports no such refund; reserved balance kept pending manual reconciliation',
            amountCents: refund.amountCents,
            extra: { refundId: refund.id, providerRef: refund.providerRef, ageMs },
          }, now);
          return;
        }
        summary.refunds.errors++;
        await this.alertOnce(summary.refunds, {
          action: 'payment.reconcile_gateway_error',
          entityType: 'Refund',
          entityId: refund.id,
          paymentId: payment.id,
          outcome: 'gateway-error',
          reason: 'provider refund retrieve failed during reconciliation; will retry',
          amountCents: refund.amountCents,
          extra: {
            refundId: refund.id,
            providerRef: refund.providerRef,
            errorName:
              err && typeof err === 'object'
                ? String((err as Record<string, unknown>).name ?? 'Error')
                : 'Error',
          },
        }, now);
        return;
      }
      await this.applyProviderRefund(
        refund,
        {
          id: providerRefund.id,
          status: providerRefund.status,
          amount: providerRefund.amount,
          currency: providerRefund.currency,
        },
        now,
        summary,
      );
      return;
    }

    // No providerRef: died in the ambiguous create window (round 12)
    // or before the provider call. Replay is safe only with the
    // reconstructable unkeyed idempotency key inside Stripe's key
    // retention window (see file header) — every other shape is
    // alert-only, because a wrong-key replay is a second refund.
    const replayable =
      !refund.idempotencyKey &&
      Boolean(payment.providerRef) &&
      ageMs < RECONCILE_REFUND_REPLAY_WINDOW_MS;
    if (!replayable) {
      await this.touchRefund(refund, now);
      if (ageMs >= RECONCILE_ALERT_AGE_MS) {
        await this.alertOnce(summary.refunds, {
          action: 'payment.reconcile_unresolved',
          entityType: 'Refund',
          entityId: refund.id,
          paymentId: payment.id,
          outcome: 'missing-provider-ref',
          reason: refund.idempotencyKey
            ? 'stale PENDING refund has no provider reference and its provider idempotency key cannot be reconstructed; check the provider dashboard before any re-issue'
            : 'stale PENDING refund has no provider reference and is past the safe replay window; check the provider dashboard before any re-issue',
          amountCents: refund.amountCents,
          extra: { refundId: refund.id, ageMs },
        }, now);
      }
      return;
    }

    let created;
    try {
      created = await this.stripe.getClient().refunds.create(
        {
          payment_intent: payment.providerRef as string,
          amount: refund.amountCents,
          reason: 'requested_by_customer',
        },
        { idempotencyKey: `refund:${refund.id}` },
      );
    } catch (err) {
      // Ambiguous or not, the row stays PENDING and the same key
      // replays safely next tick; never mark FAILED on a replay
      // error (the original may exist at the provider).
      summary.refunds.errors++;
      await this.alertOnce(summary.refunds, {
        action: 'payment.reconcile_gateway_error',
        entityType: 'Refund',
        entityId: refund.id,
        paymentId: payment.id,
        outcome: 'gateway-error',
        reason: 'provider refund replay failed during reconciliation; will retry with the same idempotency key',
        amountCents: refund.amountCents,
        extra: {
          refundId: refund.id,
          errorName:
            err && typeof err === 'object'
              ? String((err as Record<string, unknown>).name ?? 'Error')
              : 'Error',
        },
      }, now);
      return;
    }
    await this.applyProviderRefund(
      refund,
      {
        id: created.id,
        status: created.status,
        amount: created.amount,
        currency: created.currency,
      },
      now,
      summary,
    );
  }

  /** Apply an authoritative provider refund object to the local row. */
  private async applyProviderRefund(
    refund: RefundWithPayment,
    providerRefund: {
      id: string;
      status: string | null;
      amount: number;
      currency: string;
    },
    now: Date,
    summary: ReconcileSummary,
  ): Promise<void> {
    const { payment } = refund;
    const ageMs = now.getTime() - refund.createdAt.getTime();
    if (
      providerRefund.amount !== refund.amountCents ||
      providerRefund.currency.toLowerCase() !== refund.currency.toLowerCase()
    ) {
      // Stamp the ref (so later ticks retrieve instead of replay)
      // but never finalize mismatched money.
      await this.stampRefundProviderRef(refund, providerRefund.id, now);
      await this.alertOnce(summary.refunds, {
        action: 'payment.reconcile_mismatch',
        entityType: 'Refund',
        entityId: refund.id,
        paymentId: payment.id,
        outcome: 'amount-currency-mismatch',
        reason: 'provider refund amount/currency does not match the local refund; refusing to finalize',
        amountCents: refund.amountCents,
        extra: {
          refundId: refund.id,
          providerRef: providerRefund.id,
          providerStatus: providerRefund.status,
          providerAmountCents: providerRefund.amount,
          providerCurrency: providerRefund.currency,
          expectedAmountCents: refund.amountCents,
          expectedCurrency: refund.currency,
        },
      }, now);
      return;
    }

    switch (providerRefund.status) {
      case 'succeeded': {
        const result = await this.finalizePendingRefund({
          payment,
          refundId: refund.id,
          amountCents: refund.amountCents,
          providerRef: providerRefund.id,
          reason: refund.reason,
          stub: false,
          audit: { action: 'payment.refund_reconciled', actorId: null },
        });
        if (result.claimed) summary.refunds.resolved++;
        else summary.raceSkipped++;
        return;
      }
      case 'failed':
      case 'canceled': {
        const claimed = await this.failPendingRefund(
          refund.id,
          providerRefund.id,
        );
        if (!claimed) {
          summary.raceSkipped++;
          return;
        }
        summary.refunds.resolved++;
        // Actionable exactly once (CAS transition): the reserved
        // balance is freed and a human may need to re-issue.
        await this.alertOnce(summary.refunds, {
          action: 'payment.refund_reconcile_failed',
          entityType: 'Refund',
          entityId: refund.id,
          paymentId: payment.id,
          outcome: 'provider-refund-failed',
          reason:
            'provider refund failed; local refund marked FAILED and the reserved balance freed for retry',
          amountCents: refund.amountCents,
          extra: { refundId: refund.id, providerRef: providerRefund.id, ageMs },
        }, now);
        return;
      }
      case 'pending':
      case 'requires_action': {
        await this.stampRefundProviderRef(refund, providerRefund.id, now);
        if (ageMs >= RECONCILE_PROCESSING_ALERT_MS) {
          await this.alertOnce(summary.refunds, {
            action: 'payment.reconcile_unresolved',
            entityType: 'Refund',
            entityId: refund.id,
            paymentId: payment.id,
            outcome: 'provider-pending',
            reason: 'provider refund still pending past the alert age',
            amountCents: refund.amountCents,
            extra: { refundId: refund.id, providerRef: providerRefund.id, ageMs },
          }, now);
        }
        return;
      }
      default: {
        await this.stampRefundProviderRef(refund, providerRefund.id, now);
        await this.alertOnce(summary.refunds, {
          action: 'payment.reconcile_unresolved',
          entityType: 'Refund',
          entityId: refund.id,
          paymentId: payment.id,
          outcome: 'unknown-provider-status',
          reason: `provider refund status ${providerRefund.status ?? 'null'} is not reconcilable automatically`,
          amountCents: refund.amountCents,
          extra: { refundId: refund.id, providerRef: providerRefund.id, ageMs },
        }, now);
      }
    }
  }

  /** Rotation touch for refunds (no meta column; updatedAt only). */
  private async touchRefund(refund: Refund, now: Date): Promise<void> {
    await this.prisma.refund.updateMany({
      where: { id: refund.id, status: 'PENDING', updatedAt: refund.updatedAt },
      data: { updatedAt: now },
    });
  }

  private async stampRefundProviderRef(
    refund: Refund,
    providerRef: string,
    now: Date,
  ): Promise<void> {
    await this.prisma.refund.updateMany({
      where: { id: refund.id, status: 'PENDING' },
      data: { providerRef, updatedAt: now },
    });
  }

  // --------------------------------------------------------------- alerts

  /**
   * Audit + payment.alert (staff email) at most once per
   * action+entity per throttle window. The audit log is the
   * throttle record (durable, multi-instance safe, indexed by
   * entityType+entityId+createdAt); the outbox handler dedupes only
   * on stripeEventId, which reconciliation alerts do not carry.
   */
  private async alertOnce(
    laneSummary: ReconcileLaneSummary,
    params: {
      action: string;
      entityType: 'Payment' | 'Refund';
      entityId: string;
      paymentId: string;
      outcome: string;
      reason: string;
      amountCents: number;
      extra?: Record<string, unknown>;
    },
    now: Date,
  ): Promise<void> {
    const recent = await this.prisma.auditLog.findFirst({
      where: {
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId,
        createdAt: {
          gt: new Date(now.getTime() - RECONCILE_ALERT_THROTTLE_MS),
        },
      },
      select: { id: true },
    });
    if (recent) {
      laneSummary.alertSuppressed++;
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await writeAudit(tx, {
        actorId: null,
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId,
        after: {
          outcome: params.outcome,
          reason: params.reason,
          paymentId: params.paymentId,
          amountCents: params.amountCents,
          ...(params.extra ?? {}),
        },
      });
      // Round 50B: reason KEPT deliberately — the staff-only
      // payment.alert template renders {reason} and the handler
      // does not DB-derive it (stripping renders only the
      // 'see audit log' fallback, losing triage). Reasons here
      // are fixed internal strings, never guest free text; the
      // audit row written alongside is the source of truth.
      await this.outbox.enqueue(tx, {
        aggregateType: 'Payment',
        aggregateId: params.paymentId,
        eventType: 'payment.alert',
        payload: {
          action: params.action,
          outcome: params.outcome,
          reason: params.reason,
          paymentId: params.paymentId,
          alertSource: 'reconciliation',
          amountCents: params.amountCents,
        },
      });
    });
    laneSummary.alerted++;
  }
}
