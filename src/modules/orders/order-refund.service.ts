/**
 * Order-cancel refund service — refunds captured card payments for a
 * cancelled order, retrying safely when a provider step fails.
 */
import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import { STRIPE_CALL_WORST_CASE_MS } from '../payments/payments-shared';

export const ORDER_REFUND_EVENT = 'order.refund_requested';

export interface OrderRefundPayload {
  orderId: string;
  /**
   * Legacy fields on events enqueued before round 47C. The handler
   * ignores both: the order code is a guest credential that must
   * not ride in payloads/logs, and the free-text cancel reason can
   * contain guest PII — which also made anonymize's identity scan
   * dead-letter the refund event (stranding the money, with the
   * backfill sweep blocked by that same DEAD_LETTER row). New
   * payloads carry neither; the handler re-reads status and
   * cancelReason from the order row.
   */
  code?: string;
  reason?: string;
  actorId?: string;
}

/** DB reads/writes around the provider calls in one handler run. */
const ORDER_REFUND_HANDLER_DB_MARGIN_MS = 30_000;

/**
 * Round 45B — dedicated order-refund outbox event, closing the
 * round-44C residual: reservation deposits had an outbox refund
 * backstop, orders did not (order.cancelled is notification-only),
 * so the cancel refund loop ran inline-complete and unbounded
 * behind HTTP requests and the expire-unpaid job.
 *
 * Design mirrors the deposit pattern (reservation-deposit.service,
 * rounds 43B/44C):
 *
 * - The cancel business transaction enqueues ORDER_REFUND_EVENT
 *   when captured ORDER siblings exist, before any provider call,
 *   so a crash/504/provider failure after the cancel commits can
 *   never strand captured money on a flag alone.
 * - The handler slice loop is time-boxed: a slice only starts
 *   inside ORDER_REFUND_INLINE_BUDGET_MS (the first slice always
 *   starts, so every delivery makes progress); a remainder is
 *   deferred by enqueueing a fresh copy of the same event — a
 *   fresh event, not a throw, so deferral does not burn one of
 *   the 5 outbox attempts per batch of slices. A slice FAILURE
 *   instead throws, so the drainer's exponential backoff (and
 *   eventual dead-letter for a poison refund) applies; the
 *   redelivery covers any deferred remainder too.
 * - HTTP cancel paths (guest/admin/account, all via cancelOrder)
 *   attempt inline with HTTP_INLINE_REFUND_BUDGET_MS; a deferred
 *   or failed remainder rides the event enqueued in the cancel
 *   transaction (left PENDING — unlike deposits there is no
 *   mark-SENT step to undo, because the event is enqueued through
 *   OutboxService.enqueue, which stamps the request id but
 *   returns no event id; the drainer's later delivery is then an
 *   idempotent no-op that also reconciles the refund flag).
 * - Idempotency keys are unchanged: every slice calls
 *   payments.refund with `order-cancel:<orderId>`, scoped per
 *   payment by the payments module, so inline attempt, handler,
 *   fresh-copy deferral and redelivery can never double-refund;
 *   slices already SUCCEEDED/PENDING are excluded from the
 *   refundable remainder on every re-entry.
 * - REFUND_FAILED semantics are preserved: a failed slice sets
 *   the flag immediately (as the pre-45B inline loop did), and
 *   the delivery that finishes the slices reconciles it —
 *   REFUNDED when no provider-pending refund remains,
 *   REFUND_PENDING while one does. The reconcile update is
 *   guarded to the refund-flow flags so it never stomps the
 *   REFUND_REQUIRED_* flags the settlement paths own. (Payments
 *   finalization alone could leave REFUND_FAILED stuck: its
 *   order update is guarded on paymentStatus PAID/PARTIALLY, so
 *   once a sibling slice flipped the order to REFUNDED a later
 *   slice's success no longer touched refundStatus.)
 *
 * Handler timeout arithmetic (same accounting as 43B deposits):
 * slice-start budget + one in-flight Stripe call
 * (STRIPE_CALL_WORST_CASE_MS, 61s) + DB margin. The outbox stage
 * is deadline-capped at one 5m job timeout, so worst-case
 * overshoot is 300s + timeout <= 480s tick budget.
 */
export const ORDER_REFUND_INLINE_BUDGET_MS = 60_000;
export const ORDER_REFUND_HANDLER_TIMEOUT_MS =
  ORDER_REFUND_INLINE_BUDGET_MS + STRIPE_CALL_WORST_CASE_MS + ORDER_REFUND_HANDLER_DB_MARGIN_MS;

/**
 * Round 45B backfill: orders cancelled BEFORE this event existed
 * can sit CANCELLED + REFUND_FAILED/REFUND_PENDING with captured
 * money and no event. payments.reconcile-stale does not cover
 * them (its refund lane only re-checks PENDING refund rows; a
 * FAILED row / no row is invisible to it). A bounded sweep in
 * the orders job path re-enqueues ORDER_REFUND_EVENT for them:
 * candidate pool and per-run enqueue cap below, only orders
 * cancelled at least ORDER_REFUND_BACKFILL_MIN_AGE_MS ago (never
 * race a just-cancelled order's inline attempt / live event),
 * and never when a PENDING/PROCESSING event already exists
 * (backstop already armed) or a DEAD_LETTER one does (poison
 * refund: owner-manual via the admin payment-refund path, not
 * an infinite re-enqueue loop). A SENT event does not block:
 * that is the flag-stuck-after-provider-pending case, which the
 * handler's reconcile step clears. Orders whose captured money
 * is fully covered by a still-PENDING provider refund are
 * skipped — the webhook / reconcile-stale PENDING lane owns
 * that flip, and the sweep re-checks on a later tick.
 *
 * Round 49C fairness: the candidate cap used to be the whole
 * scan window, so 50 oldest orders that were all blocked (live
 * or DEAD_LETTER event) or provider-PENDING-covered starved
 * every newer eligible order forever (47C residual). The sweep
 * now keyset-pages oldest-first (cancelledAt, id) in
 * candidate-cap pages until the enqueue cap fills, the pool is
 * exhausted, or ORDER_REFUND_BACKFILL_SCAN_CAP candidates have
 * been examined — the notifications flush MAX_SCANNED pattern.
 * Blocked-ness cannot be filtered in-query (OutboxEvent has no
 * relation to Order; aggregateId is a bare string) and the
 * refundable-money math is a sum Prisma cannot express, so
 * paging past ineligible rows is the schema-free fix; the
 * no-captured-payment case IS filtered in-query via the
 * payments relation. Bounds: a page carries nested
 * payments/refunds, so the scan cap is 10 pages (500 rows, ~20
 * small queries worst case per tick, enqueue-only, no provider
 * call) — 10x the old window. Residual: more than ~490
 * permanently blocked/ineligible oldest orders still starve
 * newer ones; DEAD_LETTER rows are owner-manual by design, and
 * raising the bound further trades tick cost for a backlog
 * shape that should be resolved at the dead-letter, not
 * scanned around every minute.
 */
export const ORDER_REFUND_BACKFILL_MIN_AGE_MS = 15 * 60_000;
/** Page size for the backfill scan (was the whole window pre-49C). */
export const ORDER_REFUND_BACKFILL_CANDIDATE_CAP = 50;
/** Max candidates examined per run across pages (round 49C). */
export const ORDER_REFUND_BACKFILL_SCAN_CAP = 500;
export const ORDER_REFUND_BACKFILL_ENQUEUE_CAP = 10;

type RefundResult = Awaited<ReturnType<PaymentsService['refund']>>;

export class OrderRefundService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly logger: Logger,
  ) {}

  /** Enqueue a fresh copy of the event (handler deferral / backfill). */
  async enqueueOrderRefund(payload: OrderRefundPayload): Promise<void> {
    // Round 47C: strip to the minimal payload (see OrderRefundPayload)
    // so a deferral copy of a legacy event does not re-persist the
    // order code / free-text reason.
    const minimal: OrderRefundPayload = {
      orderId: payload.orderId,
      ...(typeof payload.actorId === 'string' && payload.actorId
        ? { actorId: payload.actorId }
        : {}),
    };
    await this.prisma.outboxEvent.create({
      data: {
        aggregateType: 'Order',
        aggregateId: payload.orderId,
        eventType: ORDER_REFUND_EVENT,
        payload: minimal as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Perform a queued order-cancel refund. Idempotent per payment
   * slice (see header). Throws on slice failure so the outbox
   * retries with backoff; defers a budget remainder to a fresh
   * event copy without burning an attempt.
   */
  async processOrderRefund(
    payload: OrderRefundPayload,
    opts: { inlineBudgetMs?: number } = {},
  ): Promise<{ refunds: RefundResult[]; deferred: boolean; refundPending: boolean }> {
    const { failures, ...result } = await this.processOrderRefundBounded(payload, {
      ...opts,
      deferToFreshEvent: true,
    });
    if (failures.length > 0) {
      throw new Error(
        `Order refund for ${payload.orderId} failed on ${failures.length} slice(s); will retry.`,
      );
    }
    return result;
  }

  private async processOrderRefundBounded(
    payload: OrderRefundPayload,
    opts: { inlineBudgetMs?: number; deferToFreshEvent?: boolean } = {},
  ): Promise<{
    refunds: RefundResult[];
    deferred: boolean;
    refundPending: boolean;
    failures: string[];
  }> {
    if (!payload?.orderId || typeof payload.orderId !== 'string') {
      throw new Error('order.refund_requested payload is missing orderId.');
    }
    // Round 47C payload distrust: the event payload is not authority
    // for money movement. Amounts were already recomputed from
    // payment/refund rows below; now eligibility and the refund
    // reason are too. A payload naming a live (non-cancelled) or
    // missing order must never refund its captured payments — it
    // throws so the event retries/dead-letters visibly instead of
    // silently moving money or silently dropping the refund. The
    // reason comes from the order row (null after anonymize scrub,
    // hence the generic fallback), never payload.reason/code.
    const order = await this.prisma.order.findUnique({
      where: { id: payload.orderId },
      select: { status: true, cancelReason: true },
    });
    if (!order || order.status !== 'CANCELLED') {
      throw new Error(
        `Order refund for ${payload.orderId} refused: order is ` +
          `${order ? order.status : 'missing'}, not CANCELLED.`,
      );
    }
    const refundReason = order.cancelReason
      ? `Order cancelled: ${order.cancelReason}`
      : 'Order cancelled';
    const actorId =
      typeof payload.actorId === 'string' && payload.actorId
        ? payload.actorId
        : undefined;
    const budgetMs = opts.inlineBudgetMs ?? ORDER_REFUND_INLINE_BUDGET_MS;
    const startedAt = Date.now();
    const captured = await this.prisma.payment.findMany({
      where: {
        orderId: payload.orderId,
        purpose: 'ORDER',
        // REFUNDED siblings are included for the flag reconcile
        // below (a redelivery after every slice succeeded finds
        // no PAID/PARTIALLY rows left); they never slice again.
        status: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
      },
      // Round 55C: slice/flag math needs only id/status/amounts;
      // full payment + refund rows were fetched per handler.
      select: {
        id: true, status: true, amountCents: true,
        refunds: {
          where: { status: { in: ['SUCCEEDED', 'PENDING'] } },
          select: { amountCents: true, status: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    const refunds: RefundResult[] = [];
    const failures: string[] = [];
    let attempted = 0;
    let deferred = false;
    for (const payment of captured) {
      if (payment.status === 'REFUNDED') continue;
      const refundable =
        payment.amountCents - payment.refunds.reduce((s, r) => s + r.amountCents, 0);
      if (refundable <= 0) continue;
      // Budget gate, checked only once a real slice is in hand
      // and never before the first attempt: deferring when every
      // remaining sibling is already refunded would re-enqueue
      // forever, and blocking the first slice would make no
      // progress per delivery.
      if (attempted > 0 && Date.now() - startedAt >= budgetMs) {
        deferred = true;
        break;
      }
      attempted++;
      try {
        refunds.push(
          await this.payments.refund(
            payment.id,
            {
              amountCents: refundable,
              reason: refundReason,
              idempotencyKey: `order-cancel:${payload.orderId}`,
            },
            actorId,
          ),
        );
      } catch (err) {
        // One slice failing does not abandon the remaining
        // slices inside the budget (pre-45B inline semantics);
        // the failure is reported after the loop.
        failures.push(`${payment.id}: ${String(err)}`);
        this.logger.error(
          `Refund slice for cancelled order ${payload.orderId} ` +
            `payment ${payment.id} failed: ${String(err)}`,
        );
      }
    }
    if (failures.length > 0) {
      // Preserved flag semantics: visible immediately, cleared
      // by the delivery that eventually finishes the slices.
      await this.prisma.order
        .update({
          where: { id: payload.orderId },
          data: { refundStatus: 'REFUND_FAILED' },
        })
        .catch(() => undefined);
      // No fresh-copy deferral on failure: the handler throws
      // for backoff redelivery (which also covers any deferred
      // remainder), and the inline attempt leaves the original
      // event PENDING. Successful slices stay in the result so
      // the cancel response remains honest about money moved.
      return { refunds, deferred, refundPending: true, failures };
    }
    const providerPending =
      refunds.some((r) => r.status !== 'SUCCEEDED') ||
      captured.some((p) => p.refunds.some((r) => r.status === 'PENDING'));
    if (deferred) {
      // Handler delivery: enqueue a fresh copy BEFORE returning
      // so the remainder is never stranded (returning success
      // marks the delivered event SENT); if this write fails the
      // handler throws and the original event's redelivery
      // covers it. Inline attempt: no fresh copy — the event
      // enqueued in the cancel transaction is still PENDING and
      // is itself the backstop. The flag is left for the
      // delivery that finishes the slices.
      if (opts.deferToFreshEvent) {
        await this.enqueueOrderRefund(payload);
      }
      this.logger.warn(
        `Order refund for ${payload.orderId} deferred remaining slices ` +
          `to the outbox backstop (inline budget ${budgetMs}ms exceeded).`,
      );
      return { refunds, deferred: true, refundPending: true, failures };
    }
    if (captured.length > 0) {
      // Reconcile the flag from the finished state (see header):
      // clears REFUND_FAILED / REFUND_PENDING / PARTIALLY_REFUNDED
      // once every slice is done, without stomping the
      // settlement-owned REFUND_REQUIRED_* flags.
      await this.prisma.order.updateMany({
        where: {
          id: payload.orderId,
          OR: [
            { refundStatus: null },
            {
              refundStatus: {
                in: ['REFUND_FAILED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED'],
              },
            },
          ],
        },
        data: {
          refundStatus: providerPending ? 'REFUND_PENDING' : 'REFUNDED',
        },
      });
    }
    return { refunds, deferred: false, refundPending: providerPending, failures };
  }

  /**
   * Best-effort inline attempt for the HTTP / job cancel paths.
   * The event enqueued in the cancel transaction is the
   * backstop: a deferred remainder or a failure leaves it
   * PENDING for the drainer, and refundPending states honestly
   * that money is still in flight.
   */
  async attemptOrderRefund(
    payload: OrderRefundPayload,
    opts: { inlineBudgetMs: number },
  ): Promise<{ refunds: RefundResult[]; refundPending: boolean }> {
    try {
      const { refunds, refundPending } = await this.processOrderRefundBounded(payload, opts);
      return { refunds, refundPending };
    } catch (err) {
      this.logger.warn(`Order refund for ${payload.orderId} deferred to outbox: ${String(err)}`);
      return { refunds: [], refundPending: true };
    }
  }

  /**
   * Bounded backfill sweep (see constants header). Enqueue-only:
   * no provider call runs here, the handler owns the money
   * movement under its own timeout. Returns events enqueued.
   */
  // Round 55C index audit: the candidate predicate (status +
  // refundStatus + cancelledAt keyset order) has no serving index
  // (Order has (status, placedAt) / (placedAt)); the blocked-event
  // lookup (aggregateId IN + eventType + status) rides only the
  // (aggregateType, aggregateId) prefix. Migration 0008 (owner
  // decision): Order (status, refundStatus, cancelledAt, id) and
  // OutboxEvent (aggregateId, eventType, status) — the latter
  // also covers the round-31C (aggregateId, eventType, createdAt)
  // diagnostic shape's prefix.
  async backfillOrderRefunds(now = new Date()): Promise<{ enqueued: number }> {
    const cancelledBefore = new Date(now.getTime() - ORDER_REFUND_BACKFILL_MIN_AGE_MS);
    let enqueued = 0;
    let scanned = 0;
    // Round 49C: keyset-page past blocked/ineligible rows instead
    // of letting the oldest page starve newer eligible orders
    // (see constants header for bounds and the residual).
    let after: { cancelledAt: Date; id: string } | undefined;
    while (
      enqueued < ORDER_REFUND_BACKFILL_ENQUEUE_CAP &&
      scanned < ORDER_REFUND_BACKFILL_SCAN_CAP
    ) {
      const take = Math.min(
        ORDER_REFUND_BACKFILL_CANDIDATE_CAP,
        ORDER_REFUND_BACKFILL_SCAN_CAP - scanned,
      );
      const candidates = await this.prisma.order.findMany({
        where: {
          status: 'CANCELLED',
          refundStatus: { in: ['REFUND_FAILED', 'REFUND_PENDING'] },
          cancelledAt: { lt: cancelledBefore },
          // Round 49C: no captured ORDER payment can never be
          // eligible; exclude in-query so such rows do not eat
          // scan budget. Same predicate as the nested select.
          payments: {
            some: {
              purpose: 'ORDER',
              status: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
            },
          },
          ...(after
            ? {
                OR: [
                  { cancelledAt: { gt: after.cancelledAt } },
                  { cancelledAt: after.cancelledAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          cancelledAt: true,
          payments: {
            where: {
              purpose: 'ORDER',
              status: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
            },
            select: {
              id: true,
              status: true,
              amountCents: true,
              refunds: {
                where: { status: { in: ['SUCCEEDED', 'PENDING'] } },
                select: { amountCents: true, status: true },
              },
            },
          },
        },
        orderBy: [{ cancelledAt: 'asc' }, { id: 'asc' }],
        take,
      });
      if (candidates.length === 0) break;
      scanned += candidates.length;
      const eligible = candidates.filter((order) => {
        if (order.payments.length === 0) return false;
        const refundable = order.payments
          .filter((p) => p.status !== 'REFUNDED')
          .reduce(
            (sum, p) =>
              sum + Math.max(0, p.amountCents - p.refunds.reduce((s, r) => s + r.amountCents, 0)),
            0,
          );
        const providerPending = order.payments.some((p) =>
          p.refunds.some((r) => r.status === 'PENDING'),
        );
        // Refundable money always re-arms; a fully-covered order
        // only re-arms to clear a stuck flag once no provider
        // refund is still pending (webhook/reconcile own that flip).
        return refundable > 0 || !providerPending;
      });
      if (eligible.length > 0) {
        const existing = await this.prisma.outboxEvent.findMany({
          where: {
            aggregateId: { in: eligible.map((o) => o.id) },
            eventType: ORDER_REFUND_EVENT,
            status: { in: ['PENDING', 'PROCESSING', 'DEAD_LETTER'] },
          },
          select: { aggregateId: true },
        });
        const blocked = new Set(existing.map((e) => e.aggregateId));
        for (const order of eligible) {
          if (enqueued >= ORDER_REFUND_BACKFILL_ENQUEUE_CAP) break;
          if (blocked.has(order.id)) continue;
          await this.enqueueOrderRefund({ orderId: order.id });
          enqueued++;
        }
      }
      if (candidates.length < take) break;
      const last = candidates[candidates.length - 1]!;
      // cancelledAt is non-null under the lt filter; without it
      // there is no safe keyset position, so stop rather than
      // re-scan the same page.
      if (!last.cancelledAt) break;
      after = { cancelledAt: last.cancelledAt, id: last.id };
    }
    if (enqueued > 0) {
      this.logger.warn(
        `Order refund backfill enqueued ${enqueued} refund event(s) ` +
          `for cancelled orders with no live backstop.`,
      );
    } else if (scanned >= ORDER_REFUND_BACKFILL_SCAN_CAP) {
      // Poison backlog wider than the scan bound: newer eligible
      // orders may still be starved (49C residual). Surface it
      // instead of silently rescanning every tick.
      this.logger.warn(
        `Order refund backfill scanned ${scanned} candidate(s) without ` +
          `enqueueing; oldest orders are blocked or provider-pending.`,
      );
    }
    return { enqueued };
  }
}
