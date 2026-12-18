import { HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Payment, PaymentPurpose } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { StripeService } from '../../integrations/stripe/stripe.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';
import type { RefundDto } from './payments.dto';
import { stubAllowed } from './webhook-logic';

export interface CreateIntentParams {
  purpose: PaymentPurpose;
  amountCents: number;
  orderId?: string;
  reservationId?: string;
  giftCardId?: string;
  eventBookingId?: string;
  enquiryId?: string;
  description?: string;
  /** Extra Stripe metadata (paymentId/purpose are always stamped). */
  metadata?: Record<string, string>;
  idempotencyKey?: string;
  /**
   * Caller bookkeeping merged into Payment.providerMeta in the SAME
   * insert that creates the row (round 17: gift-card order details
   * patched in afterwards could be beaten by a fast paid webhook,
   * whose issuance handler then refused for missing order details).
   * Reserved keys (stub/intentStatus/idempotencyKey) always win.
   */
  providerMeta?: Record<string, unknown>;
}

export interface CreateIntentResult {
  paymentId: string;
  providerRef: string;
  clientSecret: string | null;
  status: string;
  amountCents: number;
  currency: string;
  /** true = no Stripe key configured, demo only, never a real charge. */
  stub: boolean;
}

/**
 * Admin payment projection (round 15): providerMeta is internal
 * bookkeeping (idempotency keys, pending gift-card order details),
 * attempt rawResponse is the verbatim provider payload (can carry a
 * client_secret) and refund idempotencyKey is a replay credential —
 * none of them may leave in a list/detail response, however
 * privileged the caller. Everything else passes through unchanged.
 */
export function presentRefund<T extends { idempotencyKey?: unknown }>(refund: T) {
  const { idempotencyKey: _idempotencyKey, ...safe } = refund;
  return safe;
}

export function presentPayment<
  T extends {
    providerMeta?: unknown;
    attempts?: Array<{ rawResponse?: unknown }>;
    refunds?: Array<{ idempotencyKey?: unknown }>;
  },
>(payment: T) {
  const { providerMeta: _providerMeta, attempts, refunds, ...safe } = payment;
  return {
    ...safe,
    ...(attempts
      ? {
          attempts: attempts.map((attempt) => {
            const { rawResponse: _rawResponse, ...safeAttempt } = attempt;
            return safeAttempt;
          }),
        }
      : {}),
    ...(refunds ? { refunds: refunds.map(presentRefund) } : {}),
  };
}

export const CAPTURED_STATUSES = ['PAID', 'DEPOSIT_HELD', 'PARTIALLY_REFUNDED'] as const;

/** Webhook processing claim older than this may be reclaimed (crash). */
export const WEBHOOK_CLAIM_STALE_MS = 5 * 60_000;

/**
 * Round 43B — Stripe provider-call worst case, for aligning
 * outbox-handler / job timeouts that call Stripe synchronously
 * (rounds 41B/42B did the same accounting for SMTP/SMS). The
 * client config itself lives in integrations/stripe/stripe.service
 * (`timeout: 20_000, maxNetworkRetries: 2`, round 12); these
 * constants mirror it here, in the payments wrapper, because the
 * timeout derivations live in payments/reservations — and the
 * round-43B spec pins them against the live client config
 * (`getApiField('timeout' | 'maxNetworkRetries')`) so changing
 * the client without updating this accounting fails a test
 * instead of silently re-misaligning every handler.
 *
 * One call = up to 3 attempts (initial + 2 network retries),
 * each bounded by the 20s client timeout, plus the SDK's retry
 * sleep: stripe@17.5.0 floors each sleep at its 0.5s initial
 * network-retry delay (the jittered exponential value for the
 * first two retries never exceeds that floor), so 2 x 0.5s.
 * Residual, same class as the SMTP socketTimeout trickle noted
 * in round 41B: a provider `Retry-After` header (honoured up to
 * 60s per retry by the SDK) can stretch one call past this
 * bound; abandonment then is absorbed by the idempotency keys
 * every money call here carries, not by a bigger timeout — no
 * timeout covering 3 calls x (60s + 120s) fits the outbox
 * deliver / jobs tick budgets.
 */
export const STRIPE_CALL_TIMEOUT_MS = 20_000;
export const STRIPE_MAX_NETWORK_RETRIES = 2;
export const STRIPE_RETRY_BACKOFF_WORST_CASE_MS =
  STRIPE_MAX_NETWORK_RETRIES * 500;
export const STRIPE_CALL_WORST_CASE_MS =
  (STRIPE_MAX_NETWORK_RETRIES + 1) * STRIPE_CALL_TIMEOUT_MS
  + STRIPE_RETRY_BACKOFF_WORST_CASE_MS;
/**
 * Round 43B: the superseded-intent cancel is best-effort (round
 * 17: a failure is logged and the webhook + duplicate-paid
 * auto-refund paths are the backstop) and naturally idempotent
 * (cancelling an already-canceled/succeeded intent errors and
 * is caught), so it runs with `maxNetworkRetries: 0` — one
 * attempt, this bound — instead of holding a handler/request
 * for the full retry budget. That is what lets the deposit
 * intent handler's 3-call worst case fit its timeout at all.
 */
export const STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS =
  STRIPE_CALL_TIMEOUT_MS;
/**
 * Round 43B: reusePendingIntent's wait for a concurrent creator
 * to stamp providerRef (10 polls x 200ms), exported so handler
 * timeout arithmetic includes it instead of guessing.
 */
export const PAYMENT_INTENT_REUSE_POLL_MS = 200;
export const PAYMENT_INTENT_REUSE_POLLS = 10;
export const PAYMENT_INTENT_REUSE_WAIT_MS =
  PAYMENT_INTENT_REUSE_POLL_MS * PAYMENT_INTENT_REUSE_POLLS;

/**
 * Round 44C — HTTP inline refund slice budget. Refund loops that
 * run inside a request (reservation deposit cancel/modify/no-show)
 * start a new provider slice only inside this window of the
 * attempt starting; the first slice always starts, so the normal
 * fast refund still completes inline and the caller sees it.
 * Slices past the budget are NOT dropped: those paths enqueue the
 * refund on the outbox inside the business transaction before the
 * inline attempt, and the attempt reports refundPending so the
 * response never claims money moved that has not (the remainder
 * rides a fresh copy of the same event; see reservation-deposit).
 * 10s mirrors the round-43C gift-card admin delivery budget.
 *
 * Residual, stated plainly: one slice alone can run
 * STRIPE_CALL_WORST_CASE_MS (61s), already past the default 60s
 * REQUEST_TIMEOUT_MS, so a provider retry storm on the FIRST
 * slice can still 504 the caller (the handler is not cancelled
 * and the outbox event + per-slice idempotency keys own
 * completion; only the caller's view is ambiguous). Removing
 * that needs async-only refunds, a single-attempt provider call
 * for the inline attempt (rejected for money calls in round
 * 43B), or a larger configured REQUEST_TIMEOUT_MS — none of
 * which this budget pretends to be. What it removes is the
 * unbounded N-slices x 61s loop behind one request.
 */
export const HTTP_INLINE_REFUND_BUDGET_MS = 10_000;

/**
 * Cross-collaborator calls. Intents/webhooks settle payments, settlement
 * can auto-refund, webhooks sync provider refunds: the cycle is broken
 * by wiring these ports in the PaymentsService facade after construction,
 * so every collaborator body below stays byte-identical to the original
 * single-class implementation (locks, claims, CAS guards untouched).
 */
export interface PaymentsPorts {
  applySucceeded(paymentId: string, source: string): Promise<boolean>;
  applyFailed(
    paymentId: string,
    source: string,
    reason?: string,
  ): Promise<boolean>;
  refund(
    paymentId: string,
    dto: RefundDto,
    requestedById?: string,
  ): Promise<{
    refundId: string;
    paymentId: string;
    amountCents: number;
    status: string;
    providerRef: string | null;
    stub: boolean;
    note?: string;
  }>;
  syncRefundFromProvider(
    payment: Payment,
    obj: Record<string, unknown>,
    eventType?: string,
  ): Promise<void>;
  /**
   * Round 39B: the one PENDING -> SUCCEEDED refund finalization
   * (CAS flip + monotonic payment/order/reservation totals + gift /
   * payment.refunded outbox + optional audit), shared by refund()
   * and the stale-refund reconciliation job so the two can never
   * drift. `claimed` is false when a concurrent webhook/refund()
   * already flipped the row — no side effect ran twice.
   */
  finalizePendingRefund(params: {
    payment: Payment;
    refundId: string;
    amountCents: number;
    providerRef: string | null;
    reason?: string | null;
    stub: boolean;
    audit: { action: string; actorId: string | null } | null;
  }): Promise<{
    claimed: boolean;
    totalRefundedCents: number;
    fullyRefunded: boolean;
  }>;
  /**
   * Round 39B: CAS PENDING -> FAILED for a refund the provider
   * definitively did not process (frees the reserved balance; the
   * fixed idempotency key may then retry). False = already flipped
   * by a concurrent path.
   */
  failPendingRefund(
    refundId: string,
    providerRef?: string | null,
  ): Promise<boolean>;
}

/** Shared dependencies for the payments collaborators (one per facade). */
export class PaymentsContext {
  // Log context kept as the original class name.
  readonly logger = new Logger('PaymentsService');
  readonly outbox: OutboxService;

  constructor(
    readonly prisma: PrismaService,
    readonly stripe: StripeService,
    readonly config: ConfigService<Env, true>,
    outbox?: OutboxService,
  ) {
    // OutboxService is provided by the app shell; fall back to a local
    // instance (enqueue is stateless) if the shell has not exported it.
    this.outbox = outbox ?? new OutboxService(prisma);
  }

  private isProduction(): boolean {
    return !stubAllowed(this.config.get('NODE_ENV', { infer: true }));
  }

  assertStubAllowed(what: string): void {
    if (this.isProduction()) {
      throw new AppError(
        ErrorCodes.INTEGRATION_NOT_CONFIGURED,
        `${what} is disabled in production: stub/demo payments can never confirm real orders. Configure Stripe.`,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}

/**
 * Base for the payments collaborators. The getters and port delegates
 * keep the moved method bodies identical to the original PaymentsService
 * (this.prisma / this.applySucceeded / ... resolve exactly as before).
 */
export abstract class PaymentsCollaborator {
  /** Wired by the PaymentsService facade immediately after construction. */
  ports!: PaymentsPorts;

  constructor(protected readonly ctx: PaymentsContext) {}

  protected get prisma(): PrismaService {
    return this.ctx.prisma;
  }

  protected get stripe(): StripeService {
    return this.ctx.stripe;
  }

  protected get config(): ConfigService<Env, true> {
    return this.ctx.config;
  }

  protected get outbox(): OutboxService {
    return this.ctx.outbox;
  }

  protected get logger(): Logger {
    return this.ctx.logger;
  }

  protected assertStubAllowed(what: string): void {
    this.ctx.assertStubAllowed(what);
  }

  protected applySucceeded(
    paymentId: string,
    source: string,
  ): Promise<boolean> {
    return this.ports.applySucceeded(paymentId, source);
  }

  protected applyFailed(
    paymentId: string,
    source: string,
    reason?: string,
  ): Promise<boolean> {
    return this.ports.applyFailed(paymentId, source, reason);
  }

  protected refund(
    paymentId: string,
    dto: RefundDto,
    requestedById?: string,
  ): ReturnType<PaymentsPorts['refund']> {
    return this.ports.refund(paymentId, dto, requestedById);
  }

  protected syncRefundFromProvider(
    payment: Payment,
    obj: Record<string, unknown>,
    eventType?: string,
  ): Promise<void> {
    return this.ports.syncRefundFromProvider(payment, obj, eventType);
  }

  protected finalizePendingRefund(
    params: Parameters<PaymentsPorts['finalizePendingRefund']>[0],
  ): ReturnType<PaymentsPorts['finalizePendingRefund']> {
    return this.ports.finalizePendingRefund(params);
  }

  protected failPendingRefund(
    refundId: string,
    providerRef?: string | null,
  ): Promise<boolean> {
    return this.ports.failPendingRefund(refundId, providerRef);
  }
}
