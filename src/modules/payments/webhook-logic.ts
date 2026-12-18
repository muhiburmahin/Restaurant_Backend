/**
 * Pure Stripe-webhook decision logic (unit-tested without a database).
 *
 * Rules (gap-analysis addendum: webhook duplicate / out-of-order):
 *  - A verified event id is persisted once (StripeEvent.stripeEventId
 *    unique); a redelivery of an already-processed event is a no-op.
 *  - Money already captured wins: `payment_failed` / `canceled` arriving
 *    AFTER a success is ignored (out-of-order delivery), while a success
 *    arriving after a failure DOES apply (the guest retried the card).
 *  - A refund event never un-pays a payment; it only moves it to
 *    REFUNDED / PARTIALLY_REFUNDED via the refund path.
 *  - Stripe does not guarantee delivery order: a refund/chargeback can
 *    arrive before the success event is applied. It must NOT be
 *    acknowledged as processed then (that discards it permanently);
 *    it is deferred unprocessed so Stripe redelivers it after capture.
 *  - `charge.refunded` (cumulative `amount_refunded`) is the
 *    authoritative refund total; `refund.created/updated` report the
 *    same money a second time and must never be added on top of it.
 *    The webhook endpoint must therefore subscribe to both.
 *  - Unknown event types are recorded and acknowledged, never applied.
 */

export type PaymentEventKind =
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'REFUNDED'
  | 'IGNORED';

export function classifyStripeEvent(type: string): PaymentEventKind {
  switch (type) {
    case 'payment_intent.succeeded':
    case 'checkout.session.completed':
    case 'charge.succeeded':
      return 'SUCCEEDED';
    case 'payment_intent.payment_failed':
    case 'charge.failed':
      return 'FAILED';
    case 'payment_intent.canceled':
      return 'CANCELLED';
    // Chargebacks claw money back like a refund (gift cards bought
    // with a disputed payment must not stay spendable).
    case 'charge.refunded':
    case 'refund.created':
    case 'refund.updated':
    case 'charge.dispute.created':
    case 'charge.dispute.funds_withdrawn':
      return 'REFUNDED';
    default:
      return 'IGNORED';
  }
}

const CAPTURED = new Set(['PAID', 'DEPOSIT_HELD', 'REFUNDED', 'PARTIALLY_REFUNDED', 'DEPOSIT_FORFEITED']);

export type PaymentEventDecision =
  | 'APPLY_SUCCESS'
  | 'APPLY_FAILURE'
  | 'APPLY_REFUND_SYNC'
  /** Refund arrived before capture was applied: leave the event
   *  unprocessed so the provider redelivers it (round2-C5). */
  | 'DEFER_REFUND_UNTIL_CAPTURED'
  | 'IGNORE_DUPLICATE'
  | 'IGNORE_OUT_OF_ORDER'
  | 'IGNORE_UNKNOWN';

/**
 * Decide what an incoming (verified, de-duplicated) event may do to a
 * payment in `currentStatus`. `alreadyProcessed` is the StripeEvent
 * dedupe result: true means this exact event id was fully processed
 * before, so the redelivery must be a no-op.
 */
export function decidePaymentEvent(
  currentStatus: string,
  eventType: string,
  alreadyProcessed: boolean,
): PaymentEventDecision {
  if (alreadyProcessed) return 'IGNORE_DUPLICATE';
  const kind = classifyStripeEvent(eventType);
  if (kind === 'IGNORED') return 'IGNORE_UNKNOWN';
  if (kind === 'SUCCEEDED') {
    // Success is idempotent: a second success (different event id, same
    // intent) must not re-run side effects.
    return CAPTURED.has(currentStatus) ? 'IGNORE_DUPLICATE' : 'APPLY_SUCCESS';
  }
  if (kind === 'FAILED' || kind === 'CANCELLED') {
    // Failure after capture is stale/out-of-order; failure after failure
    // is a duplicate. Both are no-ops. Failure from PENDING/UNPAID applies.
    if (CAPTURED.has(currentStatus)) return 'IGNORE_OUT_OF_ORDER';
    if (currentStatus === 'FAILED') return 'IGNORE_DUPLICATE';
    return 'APPLY_FAILURE';
  }
  // REFUNDED: only applicable once money was captured locally, but a
  // refund arriving first (out-of-order delivery) is real money moving
  // back: defer it unprocessed for redelivery after the success event
  // applies, never acknowledge-and-discard it (round2-C5).
  return CAPTURED.has(currentStatus)
    ? 'APPLY_REFUND_SYNC'
    : 'DEFER_REFUND_UNTIL_CAPTURED';
}

/** Extract the PaymentIntent id a Stripe event object refers to. */
export function paymentIntentIdFromEventObject(obj: Record<string, unknown>): string | null {
  const id = typeof obj.id === 'string' ? obj.id : null;
  if (id && id.startsWith('pi_')) return id;
  const pi = obj.payment_intent;
  if (typeof pi === 'string') return pi;
  if (pi && typeof pi === 'object' && typeof (pi as { id?: unknown }).id === 'string') {
    return (pi as { id: string }).id;
  }
  return null;
}

/** Our Payment row id, stamped into PaymentIntent metadata at creation. */
export function paymentIdFromMetadata(obj: Record<string, unknown>): string | null {
  const meta = obj.metadata;
  if (meta && typeof meta === 'object') {
    const pid = (meta as Record<string, unknown>).paymentId;
    if (typeof pid === 'string' && pid.length > 0) return pid;
  }
  return null;
}

/** Stub/demo money paths are hard-disabled in production. */
export function stubAllowed(nodeEnv: string | undefined): boolean {
  return nodeEnv !== 'production';
}

/**
 * Stub (unsigned/demo) events may only touch stub payments, and signed
 * provider events may only touch real provider payments.
 */
export function providerMatchesEvent(
  provider: string,
  stubEvent: boolean,
): boolean {
  return stubEvent ? provider === 'STUB_DEMO' : provider === 'STRIPE';
}

/** Refund idempotency keys are scoped to the payment they refund. */
export function scopedRefundKey(
  paymentId: string,
  idempotencyKey: string | undefined | null,
): string | null {
  return idempotencyKey ? `${paymentId}:${idempotencyKey}` : null;
}

function numField(obj: Record<string, unknown>, key: string): number | null {
  return typeof obj[key] === 'number' ? (obj[key] as number) : null;
}

/**
 * Verify a webhook object against the local payment before applying:
 * amount, currency and payment_status/status must agree. Fields the
 * provider omits are not invented; fields it sends must match.
 */
export function verifyEventAgainstPayment(
  obj: Record<string, unknown>,
  payment: { amountCents: number; currency: string },
  kind: PaymentEventKind,
  eventType?: string,
): { ok: boolean; reason?: string; alert?: boolean } {
  // Round 18: `alert` marks a money mismatch (amount/currency) as
  // opposed to a benign lifecycle state (pending refund, warning
  // dispute, not-yet-paid): the former is real money that did not
  // apply locally and must be admin-visible for reconciliation, the
  // latter resolves itself via a later event.
  const currency = typeof obj.currency === 'string' ? obj.currency : null;
  if (currency && currency.toLowerCase() !== payment.currency.toLowerCase()) {
    return { ok: false, alert: true, reason: `currency ${currency} != ${payment.currency}` };
  }
  if (kind === 'SUCCEEDED') {
    const paymentStatus =
      typeof obj.payment_status === 'string' ? obj.payment_status : null;
    if (paymentStatus && paymentStatus !== 'paid') {
      return { ok: false, reason: `payment_status ${paymentStatus} is not paid` };
    }
    const status = typeof obj.status === 'string' ? obj.status : null;
    if (status && !['succeeded', 'complete', 'paid'].includes(status)) {
      return { ok: false, reason: `status ${status} is not succeeded` };
    }
    if (obj.paid === false) return { ok: false, reason: 'charge not paid' };
    const amount =
      numField(obj, 'amount_received') ??
      numField(obj, 'amount_total') ??
      numField(obj, 'amount');
    if (amount !== null && amount !== payment.amountCents) {
      return {
        ok: false,
        alert: true,
        reason: `amount ${amount} != payment amount ${payment.amountCents}`,
      };
    }
  }
  if (kind === 'REFUNDED') {
    const status = typeof obj.status === 'string' ? obj.status : null;
    if (status && ['failed', 'canceled', 'cancelled'].includes(status)) {
      return { ok: false, reason: `refund status ${status}` };
    }
    // Round 17: a refund.* object in pending/requires_action has not
    // returned money yet and can still fail (refund.updated then
    // reports failed, which the monotonic sync could never reverse,
    // and the recorded SUCCEEDED row blocked any re-refund). Only a
    // succeeded refund syncs; the refund.updated that follows a
    // pending refund carries the success. A missing status (stub
    // events) keeps the previous behaviour.
    if (
      eventType?.startsWith('refund.') &&
      status &&
      status !== 'succeeded'
    ) {
      return { ok: false, reason: `refund status ${status} is not succeeded` };
    }
    // Round 17: warning_* disputes are inquiries — no funds have been
    // withdrawn, so clawing back (disabling a gift card, marking the
    // payment refunded) is premature; charge.dispute.funds_withdrawn
    // fires if the inquiry becomes a chargeback. A won dispute has
    // had its funds reinstated and must not claw back either.
    if (
      eventType?.startsWith('charge.dispute.') &&
      status &&
      (status.startsWith('warning_') || status === 'won')
    ) {
      return { ok: false, reason: `dispute status ${status} withdrew no funds` };
    }
    const refunded = numField(obj, 'amount_refunded');
    if (refunded !== null && (refunded < 0 || refunded > payment.amountCents)) {
      return { ok: false, alert: true, reason: `amount_refunded ${refunded} out of range` };
    }
  }
  return { ok: true };
}

/**
 * Cumulative refunded total implied by a provider event, monotonic
 * against what we already recorded:
 *  - charge.refunded: amount_refunded is cumulative and authoritative.
 *  - refund.created/updated: amount is this single refund — but the
 *    SAME refund is also reported by charge.refunded, whose cumulative
 *    total may already be recorded under the charge id (so this
 *    refund's own id was never recorded). Adding `amount` on top
 *    therefore double-counts (round2-C6). A refund.* event may only
 *    raise the recorded total to at least its own amount (the case
 *    where it beats charge.refunded here); the cumulative
 *    charge.refunded that follows raises it to the true total. This
 *    can under-count briefly between the two events, never over-count
 *    (over-counting would falsely mark a payment fully refunded and
 *    e.g. disable a gift card that still has paid balance).
 *  - charge.dispute.*: amount is the disputed (clawed-back) total.
 */
/**
 * Dispute won: funds were reinstated after a clawback. Round 18: this
 * is NOT auto-reversed (see payments-webhooks alert) — reversal needs
 * dispute-state schema to be correct in all cases.
 */
export function isDisputeReinstatement(
  eventType: string,
  obj: Record<string, unknown>,
): boolean {
  if (eventType === 'charge.dispute.funds_reinstated') return true;
  return eventType === 'charge.dispute.closed' && obj.status === 'won';
}

/** A refund object reporting terminal failure (no money returned). */
export function isRefundFailure(
  eventType: string,
  obj: Record<string, unknown>,
): boolean {
  if (!eventType.startsWith('refund.')) return false;
  return obj.status === 'failed' || obj.status === 'canceled' ||
    obj.status === 'cancelled';
}

/**
 * Round 18: `charge.refunded`'s cumulative `amount_refunded` can
 * include a refund that is still pending (and may yet fail), which
 * the monotonic sync could never reverse. When the charge object
 * carries a COMPLETE refunds list (present, not truncated, every
 * entry carrying amount + status), the succeeded-only sum is the
 * sound cumulative total. Otherwise null: the payload cannot
 * distinguish pending from succeeded and the caller falls back to
 * `amount_refunded` (documented residual; a later refund failure
 * then alerts via payment.refund_failed_after_recorded).
 */
export function succeededRefundsTotalCents(
  obj: Record<string, unknown>,
): number | null {
  const refunds = obj.refunds;
  if (!refunds || typeof refunds !== 'object') return null;
  const list = refunds as Record<string, unknown>;
  if (list.has_more === true || !Array.isArray(list.data)) return null;
  if (
    typeof list.total_count === 'number' &&
    list.data.length < list.total_count
  ) {
    return null;
  }
  let total = 0;
  for (const entry of list.data) {
    if (!entry || typeof entry !== 'object') return null;
    const refund = entry as Record<string, unknown>;
    if (typeof refund.amount !== 'number' || typeof refund.status !== 'string') {
      return null;
    }
    if (refund.status === 'succeeded') total += refund.amount;
  }
  return total;
}

/**
 * Refund id -> status from a complete charge refunds list, or null
 * when the payload carries no usable list (same completeness rules
 * as succeededRefundsTotalCents). Lets refund sync avoid consuming a
 * local PENDING row the provider still reports as pending.
 */
export function refundListStatusById(
  obj: Record<string, unknown>,
): Map<string, string> | null {
  if (succeededRefundsTotalCents(obj) === null) return null;
  const data = (obj.refunds as Record<string, unknown>).data as Array<
    Record<string, unknown>
  >;
  const byId = new Map<string, string>();
  for (const entry of data) {
    if (typeof entry.id === 'string' && typeof entry.status === 'string') {
      byId.set(entry.id, entry.status);
    }
  }
  return byId;
}

export function refundTargetTotalCents(params: {
  eventType: string;
  obj: Record<string, unknown>;
  paymentAmountCents: number;
  alreadyRecordedCents: number;
  providerRefAlreadyRecorded: boolean;
}): number {
  const { eventType, obj, paymentAmountCents, alreadyRecordedCents } = params;
  let target = alreadyRecordedCents;
  if (eventType === 'charge.refunded') {
    // Succeeded-only cumulative when the payload lets us tell (round
    // 18); amount_refunded may still count a pending refund.
    const cumulative =
      succeededRefundsTotalCents(obj) ?? numField(obj, 'amount_refunded');
    target = Math.max(target, cumulative ?? target);
  } else if (eventType.startsWith('refund.')) {
    if (!params.providerRefAlreadyRecorded) {
      target = Math.max(target, numField(obj, 'amount') ?? target);
    }
  } else if (eventType.startsWith('charge.dispute.')) {
    target = Math.max(target, numField(obj, 'amount') ?? target);
  }
  return Math.min(Math.max(target, alreadyRecordedCents), paymentAmountCents);
}
