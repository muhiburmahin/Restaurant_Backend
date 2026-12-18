/**
 * Payments service — the front door for money: card payments, payment
 * status, Stripe webhooks and refunds. The detailed steps live in the
 * payments-*.ts helper files.
 */
import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import { StripeService } from '../../integrations/stripe/stripe.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { JobsService } from '../../common/jobs/jobs.service';
import type { PaginatedResult } from '../../common/dto/pagination.dto';
import type { Env } from '../../config/env.schema';
import type {
  PaymentListQueryDto,
  RefundDto,
  RefundListQueryDto,
} from './payments.dto';
import {
  PaymentsContext,
  type CreateIntentParams,
  type CreateIntentResult,
  type PaymentsPorts,
} from './payments-shared';
import { PaymentsIntents } from './payments-intents';
import { PaymentsWebhooks } from './payments-webhooks';
import { PaymentsSettlement } from './payments-settlement';
import { PaymentsRefunds } from './payments-refunds';
import {
  PaymentsReconciliation,
  type ReconcileSummary,
} from './payments-reconciliation';

export type { CreateIntentParams, CreateIntentResult } from './payments-shared';
export {
  HTTP_INLINE_REFUND_BUDGET_MS,
  PAYMENT_INTENT_REUSE_WAIT_MS,
  STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS,
  STRIPE_CALL_WORST_CASE_MS,
  WEBHOOK_CLAIM_STALE_MS,
} from './payments-shared';

/**
 * Payments core: Stripe PaymentIntents, signed webhooks, refunds.
 *
 * Invariants:
 *  - A payment is only ever marked paid from a verified webhook, a
 *    server-side PaymentIntent retrieve, or (stub mode only, clearly
 *    labelled) an explicit demo confirm. Browser redirects are NEVER
 *    trusted as proof of payment.
 *  - Webhook events are persisted once by stripeEventId; redelivery of a
 *    processed event is a no-op; out-of-order failure-after-success is
 *    ignored (see webhook-logic.ts).
 *  - Side effects (order paid, deposit held + reservation confirmed,
 *    gift-card.purchase.paid outbox event) run inside the same DB
 *    transaction as the payment status change, guarded by a status
 *    compare-and-swap so concurrent deliveries cannot double-apply.
 */
@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly intents: PaymentsIntents;
  private readonly webhooks: PaymentsWebhooks;
  private readonly settlement: PaymentsSettlement;
  private readonly refunds: PaymentsRefunds;
  private readonly reconciliation: PaymentsReconciliation;

  constructor(
    prisma: PrismaService,
    stripe: StripeService,
    config: ConfigService<Env, true>,
    @Optional() outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
  ) {
    const ctx = new PaymentsContext(prisma, stripe, config, outbox);
    this.intents = new PaymentsIntents(ctx);
    this.webhooks = new PaymentsWebhooks(ctx);
    this.settlement = new PaymentsSettlement(ctx);
    this.refunds = new PaymentsRefunds(ctx);
    this.reconciliation = new PaymentsReconciliation(ctx);
    // Break the intents/webhooks <-> settlement <-> refunds cycle:
    // collaborators call each other only through these ports.
    const ports: PaymentsPorts = {
      applySucceeded: (paymentId, source) =>
        this.settlement.applySucceeded(paymentId, source),
      applyFailed: (paymentId, source, reason) =>
        this.settlement.applyFailed(paymentId, source, reason),
      refund: (paymentId, dto, requestedById) =>
        this.refunds.refund(paymentId, dto, requestedById),
      syncRefundFromProvider: (payment, obj, eventType) =>
        this.refunds.syncRefundFromProvider(payment, obj, eventType),
      finalizePendingRefund: (params) =>
        this.refunds.finalizePendingRefund(params),
      failPendingRefund: (refundId, providerRef) =>
        this.refunds.failPendingRefund(refundId, providerRef),
    };
    for (const collaborator of [
      this.intents,
      this.webhooks,
      this.settlement,
      this.refunds,
      this.reconciliation,
    ]) {
      collaborator.ports = ports;
    }
  }

  // Round 37C pattern: re-init must not double-register.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    // Round 39B: bounded backstop for lost webhooks — re-checks
    // stale PENDING payments / refunds against the provider and
    // settles only through the existing CAS paths (see
    // payments-reconciliation.ts). The jobs framework supplies the
    // tick advisory lock, per-job timeout and overlap guard.
    this.jobs?.register('payments.reconcile-stale', async (now) => {
      await this.reconcileStalePayments(now);
    });
  }

  // Delegates: public API unchanged; implementation lives in the
  // intents / webhooks / settlement / refunds collaborators wired above.

  createIntent(params: CreateIntentParams): Promise<CreateIntentResult> {
    return this.intents.createIntent(params);
  }

  getStatus(paymentId: string) {
    return this.intents.getStatus(paymentId);
  }

  confirmStatus(paymentId: string) {
    return this.intents.confirmStatus(paymentId);
  }

  handleWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
    return this.webhooks.handleWebhook(rawBody, signature);
  }

  applySucceeded(paymentId: string, source: string): Promise<boolean> {
    return this.settlement.applySucceeded(paymentId, source);
  }

  applyFailed(
    paymentId: string,
    source: string,
    reason = 'failed',
  ): Promise<boolean> {
    return this.settlement.applyFailed(paymentId, source, reason);
  }

  refund(paymentId: string, dto: RefundDto, requestedById?: string) {
    return this.refunds.refund(paymentId, dto, requestedById);
  }

  listPayments(
    query: PaymentListQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    return this.intents.listPayments(query);
  }

  getPayment(id: string) {
    return this.intents.getPayment(id);
  }

  listRefunds(query: RefundListQueryDto): Promise<PaginatedResult<unknown>> {
    return this.refunds.listRefunds(query);
  }

  /** Round 39B stale payment/refund reconciliation pass (job body). */
  reconcileStalePayments(
    now?: Date,
    deadlineMs?: number,
  ): Promise<ReconcileSummary> {
    return this.reconciliation.reconcile(now, deadlineMs);
  }
}
