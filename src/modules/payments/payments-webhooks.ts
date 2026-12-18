import { HttpStatus } from '@nestjs/common';
import type { Payment, Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import {
  classifyStripeEvent,
  decidePaymentEvent,
  isDisputeReinstatement,
  isRefundFailure,
  paymentIdFromMetadata,
  paymentIntentIdFromEventObject,
  providerMatchesEvent,
  verifyEventAgainstPayment,
} from './webhook-logic';
import { writeAudit } from '../audit-logs/shared.util';
import { PaymentsCollaborator, WEBHOOK_CLAIM_STALE_MS } from './payments-shared';

/**
 * Signed Stripe webhook intake: signature verification, event claim /
 * dedupe (stripeEventId + stale-claim reclaim) and dispatch. Moved
 * verbatim from PaymentsService (round-10 split); settlement and refund
 * sync run through the ports in payments-shared.ts.
 */
export class PaymentsWebhooks extends PaymentsCollaborator {
  // ------------------------------------------------------------ webhook

  /**
   * POST /payments/stripe/webhook. Raw body + signature verification
   * whenever STRIPE_WEBHOOK_SECRET is set — even if the secret key is
   * absent (a throwaway client can still verify HMAC signatures).
   * With no webhook secret the endpoint runs in labelled stub mode and
   * accepts unsigned demo events; it can never move real money because
   * no real Stripe account is connected in that configuration.
   */
  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
    const webhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET', { infer: true });
    let event: { id: string; type: string; api_version?: string | null; data: { object: Record<string, unknown> } };
    let stub = false;

    if (webhookSecret) {
      if (!rawBody || rawBody.length === 0) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'Stripe webhook raw body is missing; signature cannot be verified.',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!signature) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'Stripe-Signature header is required.',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (this.stripe.isConfigured) {
        event = this.stripe.verifyWebhookSignature(rawBody, signature) as never;
      } else {
        // Secret present but no API key: verify with a placeholder-key
        // client (constructEvent is pure HMAC, no network).
        try {
          event = new Stripe('sk_placeholder_webhook_verify_only').webhooks.constructEvent(
            rawBody,
            signature,
            webhookSecret,
          ) as never;
        } catch {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            'Stripe webhook signature verification failed.',
            HttpStatus.BAD_REQUEST,
          );
        }
      }
    } else {
      // Unsigned webhooks are a demo-only path: hard-disabled in
      // production and whenever real Stripe is configured.
      this.assertStubAllowed('Unsigned webhook processing');
      if (this.stripe.isConfigured) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'Stripe webhook signature verification failed: no webhook secret is configured.',
          HttpStatus.BAD_REQUEST,
        );
      }
      stub = true;
      if (!rawBody || rawBody.length === 0) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'Webhook body is empty.',
          HttpStatus.BAD_REQUEST,
        );
      }
      try {
        event = JSON.parse(rawBody.toString('utf8')) as typeof event;
      } catch {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'Webhook body is not valid JSON.',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!event.id || !event.type || !event.data?.object) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'Webhook event must carry id, type and data.object.',
          HttpStatus.BAD_REQUEST,
        );
      }
      this.logger.warn(
        `Stripe webhook stub mode (no STRIPE_WEBHOOK_SECRET): accepting unsigned demo event ${event.id} (${event.type}).`,
      );
    }

    // Persist once. A redelivery of a fully processed event is a no-op;
    // a redelivery of a failed one is reprocessed (Stripe retries).
    const existing = await this.prisma.stripeEvent.findUnique({
      where: { stripeEventId: event.id },
    });
    if (existing?.processedAt) {
      return { received: true, duplicate: true, stub, eventId: event.id, type: event.type };
    }
    const record =
      existing ??
      (await this.prisma.stripeEvent
        .create({
          data: {
            stripeEventId: event.id,
            type: event.type,
            apiVersion: event.api_version ?? null,
            payload: event as unknown as Prisma.InputJsonValue,
          },
        })
        .catch(async (err: unknown) => {
          // Concurrent delivery won the insert race: treat as duplicate
          // unless that copy failed processing, in which case reprocess.
          const raced = await this.prisma.stripeEvent.findUnique({
            where: { stripeEventId: event.id },
          });
          if (raced) return raced;
          throw err;
        }));
    if (record.processedAt) {
      return { received: true, duplicate: true, stub, eventId: event.id, type: event.type };
    }

    // Atomic processing claim (round-6): without it, every parallel
    // duplicate delivery ran processEvent and reported
    // "applied-success" (the payment CAS saved the side effects, but
    // exactly-once was not actually claimed). One conditional UPDATE
    // wins; losers acknowledge as duplicates — safe because the
    // winner either marks the event processed or returns non-2xx so
    // Stripe redelivers. A claim older than the stale window (crash
    // mid-processing) may be reclaimed.
    const claimAt = new Date();
    const staleBefore = new Date(claimAt.getTime() - WEBHOOK_CLAIM_STALE_MS);
    const claimed = await this.prisma.stripeEvent.updateMany({
      where: {
        id: record.id,
        processedAt: null,
        OR: [
          { processingStartedAt: null },
          { processingStartedAt: { lt: staleBefore } },
        ],
      },
      data: { processingStartedAt: claimAt },
    });
    if (claimed.count === 0) {
      return { received: true, duplicate: true, stub, eventId: event.id, type: event.type };
    }

    try {
      const outcome = await this.processEvent(event.type, event.data.object, stub, event.id);
      await this.prisma.stripeEvent.update({
        where: { id: record.id },
        data: { processedAt: new Date(), processingStartedAt: null, processingError: null },
      });
      return { received: true, duplicate: false, stub, eventId: event.id, type: event.type, outcome };
    } catch (err) {
      await this.prisma.stripeEvent
        .update({
          where: { id: record.id },
          data: {
            processingStartedAt: null,
            processingError: err instanceof Error ? err.message : String(err),
          },
        })
        .catch(() => undefined);
      // Non-2xx makes Stripe retry; dedupe above makes the retry safe.
      throw err;
    }
  }

  /**
   * Round 18: admin-visible alert for money that arrived at the
   * provider but did not (or must not yet) apply locally. Distinct
   * audit actions, filterable in GET /admin/audit-logs?action=...,
   * carrying everything reconciliation needs (event id, object and
   * intent ids, received vs expected amount/currency) and no guest
   * PII or raw payload. Written before the event is acked: if the
   * audit write fails the webhook throws, Stripe redelivers, and the
   * alert is retried instead of the mismatch being acked log-only.
   */
  private async alertWebhook(params: {
    action: string;
    payment: Payment | null;
    type: string;
    obj: Record<string, unknown>;
    eventId: string;
    outcome: string;
    reason?: string;
    extra?: Record<string, unknown>;
  }): Promise<void> {
    const num = (key: string) =>
      typeof params.obj[key] === 'number' ? params.obj[key] : null;
    // Round 19: audit + staff alert email atomically — the outbox
    // payment.alert handler mails staff (never the guest); if either
    // write fails the webhook throws and Stripe redelivers.
    await this.prisma.$transaction(async (tx) => {
    await writeAudit(tx, {
      actorId: null,
      action: params.action,
      entityType: 'Payment',
      entityId: params.payment?.id ?? null,
      after: {
        stripeEventId: params.eventId,
        eventType: params.type,
        outcome: params.outcome,
        ...(params.reason ? { reason: params.reason } : {}),
        objectId: typeof params.obj.id === 'string' ? params.obj.id : null,
        intentId: paymentIntentIdFromEventObject(params.obj),
        received: {
          amountCents: num('amount'),
          amountReceivedCents: num('amount_received'),
          amountTotalCents: num('amount_total'),
          amountRefundedCents: num('amount_refunded'),
          currency:
            typeof params.obj.currency === 'string'
              ? params.obj.currency
              : null,
          status:
            typeof params.obj.status === 'string' ? params.obj.status : null,
        },
        expected: params.payment
          ? {
              amountCents: params.payment.amountCents,
              currency: params.payment.currency,
              status: params.payment.status,
              provider: params.payment.provider,
              providerRef: params.payment.providerRef,
            }
          : null,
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
      aggregateId: params.payment?.id ?? params.eventId,
      eventType: 'payment.alert',
      payload: {
        action: params.action,
        outcome: params.outcome,
        reason: params.reason ?? null,
        paymentId: params.payment?.id ?? null,
        stripeEventId: params.eventId,
        eventType: params.type,
        amountCents: num('amount') ?? num('amount_received') ?? num('amount_total'),
      },
    });
    });
  }

  private async processEvent(
    type: string,
    obj: Record<string, unknown>,
    stubEvent = false,
    eventId = '',
  ): Promise<string> {
    const kind = classifyStripeEvent(type);
    // Round 18: dispute reinstatement and terminal refund failure are
    // not in the apply-classification (they must never move money
    // automatically), but they are not ignorable either — see below.
    const reinstatement = isDisputeReinstatement(type, obj);
    const refundFailure = isRefundFailure(type, obj);
    if (kind === 'IGNORED' && !reinstatement && !refundFailure) {
      return 'ignored-unknown-type';
    }
    const payment = await this.findPaymentForEvent(obj);
    if (!payment) {
      // Not one of ours (or created outside this system): acknowledge so
      // Stripe stops retrying, but never invent a payment row. Round
      // 18: a SIGNED success/refund/reinstatement for an unknown
      // payment is real money with no local row (lost providerRef,
      // intent minted outside this system) — alert for reconciliation
      // instead of acking log-only. Stub/demo unknowns stay quiet.
      this.logger.warn(`Stripe event ${type} references no known payment; acknowledged.`);
      if (
        !stubEvent &&
        (kind === 'SUCCEEDED' || kind === 'REFUNDED' || reinstatement || refundFailure)
      ) {
        await this.alertWebhook({
          action: 'payment.webhook_mismatch', payment: null, type, obj,
          eventId, outcome: 'ignored-unknown-payment',
          reason: 'signed event references no known payment',
        });
      }
      return 'ignored-unknown-payment';
    }
    if (!providerMatchesEvent(payment.provider, stubEvent)) {
      this.logger.warn(
        `Stripe event ${type} rejected: ${stubEvent ? 'stub' : 'signed'} event for ${payment.provider} payment ${payment.id}.`,
      );
      await this.alertWebhook({
        action: 'payment.webhook_mismatch', payment, type, obj, eventId,
        outcome: 'rejected-provider-mismatch',
        reason: `${stubEvent ? 'stub' : 'signed'} event for ${payment.provider} payment`,
      });
      return 'rejected-provider-mismatch';
    }
    // Round 17: metadata names our payment, but the event object must
    // also belong to that payment's intent. A copied/stale metadata
    // stamp (or a second payment sharing an intent through an
    // idempotency-key collision) otherwise settles payment B with
    // payment A's money when the amounts happen to match.
    const eventIntentId = paymentIntentIdFromEventObject(obj);
    if (
      eventIntentId &&
      payment.providerRef &&
      eventIntentId !== payment.providerRef
    ) {
      this.logger.warn(
        `Stripe event ${type} rejected: intent ${eventIntentId} does not belong to payment ${payment.id} (${payment.providerRef}).`,
      );
      await this.alertWebhook({
        action: 'payment.webhook_mismatch', payment, type, obj, eventId,
        outcome: 'rejected-intent-mismatch',
        reason: `intent ${eventIntentId} does not belong to payment ${payment.id}`,
      });
      return 'rejected-intent-mismatch';
    }
    if (reinstatement) {
      // Round 18: dispute won / funds reinstated after a clawback.
      // Automatic reversal is deliberately NOT done here: with the
      // current schema the clawback cannot always be identified or
      // undone correctly (delta rows merged with real refunds, PENDING
      // rows consumed without a dispute stamp, gift cards DISABLED
      // indistinguishably from admin-disabled, negative refund rows
      // barred by Refund_amount_positive). Alert with the dispute id
      // so an admin reconciles manually; the coordinator design for
      // dispute-state schema is in the round-18 report.
      this.logger.warn(
        `Stripe dispute reinstated for payment ${payment.id}; alerting for manual reconciliation (no automatic reversal).`,
      );
      await this.alertWebhook({
        action: 'payment.dispute_reinstated', payment, type, obj, eventId,
        outcome: 'alert-dispute-reinstated',
        reason: 'dispute won / funds reinstated after clawback; manual reconciliation required',
        extra: {
          disputeId: typeof obj.id === 'string' ? obj.id : null,
          disputedAmountCents:
            typeof obj.amount === 'number' ? obj.amount : null,
        },
      });
      return 'alert-dispute-reinstated';
    }
    if (refundFailure) {
      // Round 18: a refund that fails AFTER being recorded SUCCEEDED
      // (bank rejection weeks later, or a pending refund counted by
      // charge.refunded amount_refunded) means recorded money never
      // moved: gift clawback / remaining balance are wrong. Alert for
      // manual reconciliation; auto-reversal has the same schema
      // limits as dispute reinstatement. No recorded row = nothing
      // local to reconcile, quiet ack.
      const recorded =
        typeof obj.id === 'string'
          ? await this.prisma.refund.findFirst({
              where: {
                paymentId: payment.id,
                providerRef: obj.id,
                status: 'SUCCEEDED',
              },
            })
          : null;
      if (!recorded) return 'ignored-refund-failed';
      this.logger.warn(
        `Stripe refund ${obj.id as string} failed after being recorded SUCCEEDED for payment ${payment.id}; alerting.`,
      );
      await this.alertWebhook({
        action: 'payment.refund_failed_after_recorded', payment, type, obj,
        eventId, outcome: 'alert-refund-failed-after-recorded',
        reason: 'refund failed after being recorded SUCCEEDED; recorded total overstates money returned',
        extra: {
          refundId: recorded.id,
          recordedAmountCents: recorded.amountCents,
        },
      });
      return 'alert-refund-failed-after-recorded';
    }
    const verification = verifyEventAgainstPayment(obj, payment, kind, type);
    if (!verification.ok) {
      this.logger.warn(
        `Stripe event ${type} rejected for payment ${payment.id}: ${verification.reason}.`,
      );
      // Money mismatches alert; benign lifecycle states (pending
      // refund, warning dispute) resolve via a later event.
      if (verification.alert) {
        await this.alertWebhook({
          action: 'payment.webhook_mismatch', payment, type, obj, eventId,
          outcome: 'rejected-verification', reason: verification.reason,
        });
      }
      return 'rejected-verification';
    }
    if (eventIntentId && !payment.providerRef) {
      // Intent created at the provider but its stamp was lost (round-12
      // ambiguous window): adopt the verified event's intent id so a
      // later refund has a provider reference to refund against.
      await this.prisma.payment.updateMany({
        where: { id: payment.id, providerRef: null },
        data: { providerRef: eventIntentId },
      });
    }
    const decision = decidePaymentEvent(payment.status, type, false);
    switch (decision) {
      case 'APPLY_SUCCESS':
        await this.applySucceeded(payment.id, stubEvent ? `stub-webhook:${type}` : `webhook:${type}`);
        return 'applied-success';
      case 'APPLY_FAILURE':
        await this.applyFailed(payment.id, stubEvent ? `stub-webhook:${type}` : `webhook:${type}`, kind.toLowerCase());
        return 'applied-failure';
      case 'APPLY_REFUND_SYNC':
        await this.syncRefundFromProvider(payment, obj, type);
        return 'applied-refund-sync';
      case 'DEFER_REFUND_UNTIL_CAPTURED':
        // Refund/chargeback delivered before the success event was
        // applied (round2-C5). Throwing leaves the StripeEvent
        // unprocessed and returns non-2xx, so Stripe redelivers it;
        // by then capture has applied and the sync runs. Returning
        // normally here would mark it processed and discard a real
        // clawback forever (e.g. a gift card bought with disputed
        // money staying spendable).
        throw AppError.conflict(
          `Refund event ${type} for payment ${payment.id} arrived before capture was applied (status ${payment.status}); deferring for redelivery.`,
        );
      default:
        return decision.toLowerCase().replace(/_/g, '-');
    }
  }

  private async findPaymentForEvent(obj: Record<string, unknown>): Promise<Payment | null> {
    const byMetadata = paymentIdFromMetadata(obj);
    if (byMetadata) {
      const found = await this.prisma.payment.findUnique({ where: { id: byMetadata } });
      if (found) return found;
    }
    const intentId = paymentIntentIdFromEventObject(obj);
    if (intentId) {
      return this.prisma.payment.findFirst({
        where: { providerRef: intentId },
        orderBy: { createdAt: 'desc' },
      });
    }
    return null;
  }

}
