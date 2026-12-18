import { HttpStatus } from '@nestjs/common';
import type { Payment, PaymentPurpose, Prisma } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { isAmbiguousProviderError } from '../../integrations/stripe/stripe.service';
import { paginate, type PaginatedResult } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import type { PaymentListQueryDto } from './payments.dto';
import {
  PAYMENT_INTENT_REUSE_POLL_MS,
  PAYMENT_INTENT_REUSE_POLLS,
  PaymentsCollaborator,
  presentPayment,
  type CreateIntentParams,
  type CreateIntentResult,
} from './payments-shared';

/**
 * PaymentIntent creation/reuse, guest-safe status + confirm-status, and
 * the admin payment queries. Moved verbatim from PaymentsService
 * (round-10 split); see payments-shared.ts for the wiring.
 */
export class PaymentsIntents extends PaymentsCollaborator {
  // ------------------------------------------------------------ intents

  async createIntent(params: CreateIntentParams): Promise<CreateIntentResult> {
    if (!Number.isInteger(params.amountCents) || params.amountCents <= 0) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'amountCents must be a positive whole number of cents.',
        HttpStatus.BAD_REQUEST,
        { field: 'amountCents' },
      );
    }
    const stub = !this.stripe.isConfigured;
    if (stub) this.assertStubAllowed('Stub payment creation');
    const provider = stub ? 'STUB_DEMO' : 'STRIPE';
    const currency = this.stripe.currency;

    // One live intent per order/reservation: retries reuse the pending
    // intent instead of minting unlimited new ones. The check + row
    // creation run under an advisory lock keyed to the aggregate.
    const aggregateKey = params.orderId
      ? `payment-intent:order:${params.orderId}`
      : params.reservationId
        ? `payment-intent:reservation:${params.reservationId}`
        : params.eventBookingId
          ? `payment-intent:event:${params.eventBookingId}`
          : null;
    let payment: Payment & { attempts: Array<{ id: string }> };
    let reused = false;
    if (aggregateKey) {
      const claimed = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${aggregateKey}))`;
        const siblings = await tx.payment.findMany({
          where: {
            purpose: params.purpose,
            ...(params.orderId ? { orderId: params.orderId } : {}),
            ...(params.reservationId ? { reservationId: params.reservationId } : {}),
            ...(params.eventBookingId ? { eventBookingId: params.eventBookingId } : {}),
          },
          orderBy: { createdAt: 'desc' },
          include: { attempts: true },
        });
        if (siblings.some((x) => x.status === 'PAID' || x.status === 'DEPOSIT_HELD')) {
          throw AppError.conflict('This order has already been paid.');
        }
        const pending = siblings.find(
          (x) =>
            (x.status === 'PENDING' || x.status === 'UNPAID') &&
            x.provider === provider &&
            x.amountCents === params.amountCents &&
            x.currency.toLowerCase() === currency.toLowerCase(),
        );
        if (pending) return { payment: pending, reused: true, supersededRefs: [] as string[] };
        // Supersede stale pending intents for a different amount/provider.
        const superseded = siblings.filter(
          (x) => x.status === 'PENDING' || x.status === 'UNPAID',
        );
        await tx.payment.updateMany({
          where: { id: { in: superseded.map((x) => x.id) } },
          data: { status: 'FAILED' },
        });
        const created = await tx.payment.create({
          data: {
            purpose: params.purpose,
            provider,
            status: 'PENDING',
            amountCents: params.amountCents,
            currency,
            orderId: params.orderId,
            reservationId: params.reservationId,
            giftCardId: params.giftCardId,
            eventBookingId: params.eventBookingId,
            enquiryId: params.enquiryId,
            providerMeta: { ...(params.providerMeta ?? {}), stub, ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}) } as Prisma.InputJsonValue,
            attempts: { create: { attemptNumber: 1, status: 'PENDING' } },
          },
          include: { attempts: true },
        });
        return {
          payment: created,
          reused: false,
          supersededRefs: superseded
            .map((x) => x.providerRef)
            .filter((ref): ref is string => Boolean(ref)),
        };
      });
      payment = claimed.payment;
      reused = claimed.reused;
      // Round 17: marking a superseded intent FAILED locally left it
      // live at Stripe — the old client_secret could still be paid at
      // the OLD amount, and the success webhook would settle the
      // aggregate under/overpaid. Cancel superseded intents at the
      // provider (best-effort: one that already succeeded cannot be
      // cancelled, and its webhook/duplicate-paid path settles it).
      for (const ref of claimed.supersededRefs) {
        await this.cancelSupersededIntent(ref);
      }
    } else {
      payment = await this.prisma.payment.create({
        data: {
          purpose: params.purpose,
          provider,
          status: 'PENDING',
          amountCents: params.amountCents,
          currency,
          orderId: params.orderId,
          reservationId: params.reservationId,
          giftCardId: params.giftCardId,
          eventBookingId: params.eventBookingId,
          enquiryId: params.enquiryId,
          providerMeta: { ...(params.providerMeta ?? {}), stub, ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}) } as Prisma.InputJsonValue,
          attempts: { create: { attemptNumber: 1, status: 'PENDING' } },
        },
        include: { attempts: true },
      });
    }

    if (reused) {
      const existing = await this.reusePendingIntent(payment, stub);
      if (existing) return existing;
      // Pending intent was canceled/superseded at the provider: mint a
      // fresh one for the same aggregate (the stale row is FAILED).
      return this.createIntent(params);
    }

    try {
      const intent = await this.stripe.createPaymentIntent({
        amountCents: params.amountCents,
        description: params.description,
        idempotencyKey: params.idempotencyKey ?? `payment:${payment.id}`,
        metadata: {
          ...(params.metadata ?? {}),
          paymentId: payment.id,
          purpose: params.purpose,
          ...(params.orderId ? { orderId: params.orderId } : {}),
          ...(params.reservationId ? { reservationId: params.reservationId } : {}),
          ...(params.giftCardId ? { giftCardId: params.giftCardId } : {}),
        },
      });
      await this.prisma.$transaction([
        this.prisma.payment.update({
          where: { id: payment.id },
          data: {
            providerRef: intent.id,
            providerMeta: {
              // Caller bookkeeping (gift order details) survives the
              // stamp; reserved keys below always win (round 17).
              ...(params.providerMeta ?? {}),
              stub: intent.stub,
              intentStatus: intent.status,
              ...(params.idempotencyKey
                ? { idempotencyKey: params.idempotencyKey }
                : {}),
            } as Prisma.InputJsonValue,
          },
        }),
        this.prisma.paymentAttempt.update({
          where: { id: payment.attempts[0]!.id },
          data: {
            providerRef: intent.id,
            status: intent.status === 'requires_action' ? 'REQUIRES_ACTION' : 'PENDING',
          },
        }),
      ]);
      return {
        paymentId: payment.id,
        providerRef: intent.id,
        clientSecret: intent.clientSecret,
        status: intent.status,
        amountCents: intent.amountCents,
        currency: intent.currency,
        stub: intent.stub,
      };
    } catch (err) {
      // Round 12: an ambiguous failure (provider unreachable / 5xx, or
      // the DB stamp above failing after Stripe created the intent)
      // may mean the intent EXISTS at Stripe. Marking the row FAILED
      // orphaned it and the retry minted a second intent under a new
      // idempotency key. Keep the row PENDING instead: the retry
      // reuses it and reusePendingIntent reconciles with the original
      // idempotency key, returning that same intent. Only a definitive
      // provider rejection marks FAILED.
      const ambiguous = isAmbiguousProviderError(err);
      await this.prisma.$transaction([
        this.prisma.payment.update({
          where: { id: payment.id },
          data: { status: ambiguous ? 'PENDING' : 'FAILED' },
        }),
        this.prisma.paymentAttempt.update({
          where: { id: payment.attempts[0]!.id },
          data: {
            status: ambiguous ? 'PENDING' : 'FAILED',
            failureMessage: err instanceof Error ? err.message : String(err),
          },
        }),
      ]).catch(() => undefined);
      throw new AppError(
        ErrorCodes.PAYMENT_PROVIDER_ERROR,
        ambiguous
          ? 'The payment provider did not confirm this payment. No charge was made; please try again.'
          : 'The payment provider could not start this payment. No charge was made; please try again.',
        HttpStatus.BAD_GATEWAY,
        { paymentId: payment.id },
      );
    }
  }

  /** Best-effort provider cancellation of a superseded intent. */
  private async cancelSupersededIntent(providerRef: string): Promise<void> {
    if (!this.stripe.isConfigured || !providerRef.startsWith('pi_')) return;
    try {
      // Round 43B: single attempt, no SDK network retries — this
      // cancel is best-effort and idempotent (see
      // STRIPE_BEST_EFFORT_CANCEL_WORST_CASE_MS in payments-shared),
      // so it must not hold a handler/request for the full
      // 3-attempt provider budget; the webhook backstop below
      // already covers a cancel that never lands.
      await this.stripe.getClient().paymentIntents.cancel(providerRef, {
        maxNetworkRetries: 0,
      });
    } catch (err) {
      // Already succeeded/canceled, or provider unreachable: the
      // webhook + duplicate-paid auto-refund paths remain the
      // backstop, so never block minting the replacement intent.
      this.logger.warn(
        `Could not cancel superseded PaymentIntent ${providerRef}: ${String(err)}`,
      );
    }
  }

  /** Return the live pending intent, or null if it must be replaced. */
  private async reusePendingIntent(
    payment: Payment,
    stub: boolean,
  ): Promise<CreateIntentResult | null> {
    let current = payment;
    // A concurrent creator may not have stamped providerRef yet: wait
    // briefly for it instead of minting a second intent.
    for (
      let i = 0;
      i < PAYMENT_INTENT_REUSE_POLLS && !current.providerRef;
      i++
    ) {
      await new Promise((resolve) =>
        setTimeout(resolve, PAYMENT_INTENT_REUSE_POLL_MS),
      );
      const fresh = await this.prisma.payment.findUnique({ where: { id: current.id } });
      if (!fresh) return null;
      current = fresh;
      if (current.status === 'PAID' || current.status === 'DEPOSIT_HELD') {
        throw AppError.conflict('This order has already been paid.');
      }
      if (current.status === 'FAILED') return null;
    }
    if (!current.providerRef) {
      // Round 12 recovery: a previous attempt may have created the
      // intent at Stripe but died before stamping providerRef (lost
      // response / DB blip). Re-issuing create with the SAME
      // idempotency key returns that original intent instead of a
      // second one; if it never reached Stripe, this creates it now.
      // A provider outage here throws (filter: 502/504) and the row
      // stays PENDING for the next retry — never stuck, never doubled.
      const meta = (current.providerMeta ?? {}) as Record<string, unknown>;
      const intent = await this.stripe.createPaymentIntent({
        amountCents: current.amountCents,
        currency: current.currency,
        idempotencyKey:
          typeof meta.idempotencyKey === 'string'
            ? meta.idempotencyKey
            : `payment:${current.id}`,
        metadata: { paymentId: current.id, purpose: current.purpose },
      });
      await this.prisma.payment.updateMany({
        where: { id: current.id, status: { in: ['PENDING', 'UNPAID'] }, providerRef: null },
        data: {
          providerRef: intent.id,
          providerMeta: {
            // Preserve caller bookkeeping already on the row.
            ...meta,
            stub: intent.stub,
            intentStatus: intent.status,
            ...(typeof meta.idempotencyKey === 'string'
              ? { idempotencyKey: meta.idempotencyKey }
              : {}),
          } as Prisma.InputJsonValue,
        },
      });
      return {
        paymentId: current.id,
        providerRef: intent.id,
        clientSecret: intent.clientSecret,
        status: intent.status,
        amountCents: intent.amountCents,
        currency: intent.currency,
        stub: intent.stub,
      };
    }
    if (stub) {
      return {
        paymentId: current.id,
        providerRef: current.providerRef,
        clientSecret: `${current.providerRef}_secret_stub`,
        status: 'requires_payment_method',
        amountCents: current.amountCents,
        currency: current.currency,
        stub: true,
      };
    }
    let intent;
    try {
      intent = await this.stripe.getClient().paymentIntents.retrieve(current.providerRef);
    } catch (err) {
      // The intent no longer exists at the provider (deleted, or the
      // key was rotated to another account/mode): it can never be
      // paid, so fail the row and let the caller mint a fresh intent
      // instead of 502-ing every retry forever (round 12). A provider
      // outage rethrows (filter: 502/504) with the row still PENDING.
      if ((err as { code?: string })?.code === 'resource_missing') {
        await this.applyFailed(current.id, 'stripe-retrieve', 'resource_missing');
        return null;
      }
      throw err;
    }
    if (intent.amount !== current.amountCents || intent.currency.toLowerCase() !== current.currency.toLowerCase()) {
      await this.prisma.payment.updateMany({
        where: { id: current.id, status: { in: ['PENDING', 'UNPAID'] } },
        data: { status: 'FAILED' },
      });
      // Round 17: do not leave the mismatched intent payable.
      await this.cancelSupersededIntent(intent.id);
      return null;
    }
    if (intent.status === 'succeeded') {
      await this.applySucceeded(current.id, 'stripe-retrieve');
      throw AppError.conflict('This order has already been paid.');
    }
    if (intent.status === 'canceled') {
      await this.applyFailed(current.id, 'stripe-retrieve', 'canceled');
      return null;
    }
    return {
      paymentId: current.id,
      providerRef: intent.id,
      clientSecret: intent.client_secret,
      status: intent.status,
      amountCents: intent.amount,
      currency: intent.currency,
      stub: false,
    };
  }

  /** Minimal, guest-safe payment status (no provider internals). */
  async getStatus(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw AppError.notFound('Payment');
    return {
      paymentId: payment.id,
      purpose: payment.purpose,
      status: payment.status,
      amountCents: payment.amountCents,
      currency: payment.currency,
      stub: payment.provider === 'STUB_DEMO',
      orderId: payment.orderId,
      reservationId: payment.reservationId,
      giftCardId: payment.giftCardId,
    };
  }

  /**
   * Confirm-status: the ONLY client-triggered path that can mark a
   * payment paid, and it never trusts the client. Real mode re-reads the
   * PaymentIntent from Stripe server-side; stub mode performs the
   * labelled demo confirmation (no real charge exists to verify).
   */
  async confirmStatus(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw AppError.notFound('Payment');
    if (payment.provider === 'STUB_DEMO') {
      // Stub confirmation can never confirm a real order in
      // production, nor once real Stripe is configured.
      this.assertStubAllowed('Stub payment confirmation');
      if (this.stripe.isConfigured) {
        throw AppError.forbidden(
          'Stub payments cannot be confirmed while Stripe is configured.',
        );
      }
      if (payment.status === 'PENDING' || payment.status === 'UNPAID' || payment.status === 'FAILED') {
        await this.applySucceeded(payment.id, 'stub-demo-confirm');
      }
      return { ...(await this.getStatus(paymentId)), stub: true, demoConfirmed: true };
    }
    if (payment.provider !== 'STRIPE' || !this.stripe.isConfigured) {
      throw new AppError(
        ErrorCodes.PAYMENT_PROVIDER_ERROR,
        'This payment cannot be confirmed: the payment provider is not configured.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!payment.providerRef) {
      throw new AppError(
        ErrorCodes.PAYMENT_PROVIDER_ERROR,
        'This payment has no provider reference to confirm.',
        HttpStatus.CONFLICT,
      );
    }
    const intent = await this.stripe.getClient().paymentIntents.retrieve(payment.providerRef);
    if (
      intent.amount !== payment.amountCents ||
      intent.currency.toLowerCase() !== payment.currency.toLowerCase()
    ) {
      throw new AppError(
        ErrorCodes.PAYMENT_PROVIDER_ERROR,
        'Provider amount/currency does not match this payment; refusing to confirm.',
        HttpStatus.CONFLICT,
        { paymentId: payment.id },
      );
    }
    if (intent.status === 'succeeded') {
      await this.applySucceeded(payment.id, 'stripe-retrieve');
    } else if (intent.status === 'canceled') {
      await this.applyFailed(payment.id, 'stripe-retrieve', 'canceled');
    }
    return { ...(await this.getStatus(paymentId)), providerStatus: intent.status, stub: false };
  }


  // -------------------------------------------------------------- admin

  async listPayments(query: PaymentListQueryDto): Promise<PaginatedResult<unknown>> {
    const where: Prisma.PaymentWhereInput = {
      ...(query.purpose ? { purpose: query.purpose as PaymentPurpose } : {}),
      ...(query.status ? { status: query.status as Payment['status'] } : {}),
      ...(query.orderId ? { orderId: query.orderId } : {}),
      ...(query.reservationId ? { reservationId: query.reservationId } : {}),
      ...(query.giftCardId ? { giftCardId: query.giftCardId } : {}),
      ...(query.search
        ? {
            OR: [
              { id: { contains: query.search } },
              { providerRef: { contains: query.search } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        orderBy: parseSort(query.sort, ['createdAt', 'amountCents', 'status']) as never,
        skip: query.skip,
        take: query.take,
        include: { attempts: true, refunds: true },
      }),
      this.prisma.payment.count({ where }),
    ]);
    return paginate(items.map(presentPayment), total, query.page, query.limit);
  }

  async getPayment(id: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id },
      include: { attempts: true, refunds: true },
    });
    if (!payment) throw AppError.notFound('Payment');
    return presentPayment(payment);
  }

}
