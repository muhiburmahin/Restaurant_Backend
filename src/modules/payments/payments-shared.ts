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

export const STRIPE_CALL_TIMEOUT_MS = 20_000;
export const STRIPE_MAX_NETWORK_RETRIES = 2;
export const STRIPE_RETRY_BACKOFF_WORST_CASE_MS =
  STRIPE_MAX_NETWORK_RETRIES * 500;
export const STRIPE_CALL_WORST_CASE_MS =
  (STRIPE_MAX_NETWORK_RETRIES + 1) * STRIPE_CALL_TIMEOUT_MS
  + STRIPE_RETRY_BACKOFF_WORST_CASE_MS;
export const STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS =
  STRIPE_CALL_TIMEOUT_MS;
export const PAYMENT_INTENT_REUSE_POLL_MS = 200;
export const PAYMENT_INTENT_REUSE_POLLS = 10;
export const PAYMENT_INTENT_REUSE_WAIT_MS =
  PAYMENT_INTENT_REUSE_POLL_MS * PAYMENT_INTENT_REUSE_POLLS;

export const HTTP_INLINE_REFUND_BUDGET_MS = 10_000;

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
