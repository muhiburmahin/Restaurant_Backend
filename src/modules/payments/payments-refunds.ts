import { HttpStatus } from '@nestjs/common';
import type { Payment, Prisma } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { paginate, type PaginatedResult } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import type { RefundDto, RefundListQueryDto } from './payments.dto';
import { refundListStatusById, refundTargetTotalCents, scopedRefundKey } from './webhook-logic';
import { isAmbiguousProviderError } from '../../integrations/stripe/stripe.service';
import { writeAudit } from '../audit-logs/shared.util';
import { CAPTURED_STATUSES, PaymentsCollaborator, presentRefund } from './payments-shared';
import { formatCents } from '../../common/utils/money.util';

/**
 * Refunds: provider refund/chargeback sync (monotonic, row-locked) and
 * the admin refund path (scoped idempotency keys, ledger rows), plus the
 * admin refund query. Moved verbatim from PaymentsService (round-10
 * split); syncRefundFromProvider is public only so the webhook
 * collaborator can reach it through the ports.
 */
export class PaymentsRefunds extends PaymentsCollaborator {
  /**
   * Provider refund/chargeback sync: monotonic (never un-refunds),
   * writes refund ledger rows for the delta, and notifies gift-cards
   * on both refund paths (admin refund() and provider sync).
   */
  async syncRefundFromProvider(
    payment: Payment,
    obj: Record<string, unknown>,
    eventType = 'charge.refunded',
  ): Promise<void> {
    const providerRef = typeof obj.id === 'string' ? obj.id : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`;
      const fresh = await tx.payment.findUniqueOrThrow({
        where: { id: payment.id },
        include: { refunds: true },
      });
      // Re-check under the row lock (round2-C5): the decision read a
      // snapshot outside this transaction. If capture has not applied
      // yet, abort so the event stays unprocessed and is redelivered,
      // instead of recording a refund against an uncaptured payment
      // (whose later success would then be ignored as a duplicate).
      const captured = ['PAID', 'DEPOSIT_HELD', 'REFUNDED', 'PARTIALLY_REFUNDED', 'DEPOSIT_FORFEITED'];
      if (!captured.includes(fresh.status)) {
        throw AppError.conflict(
          `Refund event ${eventType} for payment ${fresh.id} arrived before capture was applied (status ${fresh.status}); deferring for redelivery.`,
        );
      }
      const recorded = fresh.refunds
        .filter((r) => r.status === 'SUCCEEDED')
        .reduce((sum, r) => sum + r.amountCents, 0);
      const target = refundTargetTotalCents({
        eventType,
        obj,
        paymentAmountCents: fresh.amountCents,
        alreadyRecordedCents: recorded,
        providerRefAlreadyRecorded: providerRef
          ? fresh.refunds.some((r) => r.providerRef === providerRef && r.status === 'SUCCEEDED')
          : false,
      });
      const delta = target - recorded;
      // Round 56B: ledger rows this delta flips/creates, named
      // in the payment.refunded payload so the notifications
      // handler derives the rendered amount from those bound
      // Refund rows instead of trusting the payload delta.
      const deltaRefundIds: string[] = [];
      if (delta > 0) {
        // Round 17: the delta may BE an admin refund still PENDING
        // locally — charge.refunded routinely beats refund()'s
        // finalization transaction, and an ambiguous refund stays
        // PENDING by design (round 12). Creating a fresh SUCCEEDED
        // row for the same money double-counted it when the pending
        // row later flipped (gift cards over-clawed, payment marked
        // fully refunded early), and even without the flip the
        // PENDING row kept reserving balance in refund() forever.
        // Consume oldest PENDING rows first; only the remainder is a
        // genuinely new provider-side refund row. A pending row
        // larger than the delta is left alone: the provider total
        // does not cover it yet, so it is not this money.
        let remainder = delta;
        // Round 18: when the charge carries a complete refunds list,
        // a local PENDING row the provider still reports pending is
        // NOT this succeeded money and must not be flipped; rows the
        // provider reports succeeded (or this event's own refund id)
        // are consumed first.
        const listStatus =
          eventType === 'charge.refunded' ? refundListStatusById(obj) : null;
        const isProviderSucceeded = (r: (typeof fresh.refunds)[number]) =>
          Boolean(
            r.providerRef &&
              (r.providerRef === providerRef ||
                listStatus?.get(r.providerRef) === 'succeeded'),
          );
        const pending = fresh.refunds
          .filter((r) => r.status === 'PENDING')
          .filter(
            (r) =>
              !r.providerRef ||
              !listStatus ||
              listStatus.get(r.providerRef) !== 'pending',
          )
          .sort((a, b) => {
            const rank = Number(isProviderSucceeded(b)) - Number(isProviderSucceeded(a));
            return rank !== 0
              ? rank
              : new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          });
        for (const row of pending) {
          if (row.amountCents > remainder) continue;
          const flipped = await tx.refund.updateMany({
            where: { id: row.id, status: 'PENDING' },
            data: {
              status: 'SUCCEEDED',
              ...(row.providerRef
                ? {}
                : providerRef && eventType.startsWith('refund.')
                  ? { providerRef }
                  : {}),
            },
          });
          if (flipped.count > 0) {
            remainder -= row.amountCents;
            deltaRefundIds.push(row.id);
          }
        }
        if (remainder > 0) {
          const created = await tx.refund.create({
            data: {
              paymentId: fresh.id,
              orderId: fresh.orderId,
              amountCents: remainder,
              currency: fresh.currency,
              status: 'SUCCEEDED',
              reason: `Provider sync: ${eventType}`,
              providerRef,
              idempotencyKey: providerRef
                ? `provider-sync:${fresh.id}:${providerRef}:${target}`
                : null,
            },
          });
          if (created?.id) deltaRefundIds.push(created.id);
        }
      }
      const status =
        target >= fresh.amountCents
          ? 'REFUNDED'
          : target > 0
            ? 'PARTIALLY_REFUNDED'
            : fresh.status;
      if (status !== fresh.status) {
        await tx.payment.update({ where: { id: fresh.id }, data: { status } });
      }
      if (fresh.orderId && (status === 'REFUNDED' || status === 'PARTIALLY_REFUNDED')) {
        // Monotonic on the order too: never downgrade REFUNDED.
        await tx.order.updateMany({
          where: {
            id: fresh.orderId,
            paymentStatus: { in: ['PAID', 'PARTIALLY_REFUNDED'] },
          },
          data: { paymentStatus: status, refundStatus: status },
        });
      }
      if (fresh.reservationId && (status === 'REFUNDED' || status === 'PARTIALLY_REFUNDED')) {
        await tx.reservation.updateMany({
          where: {
            id: fresh.reservationId,
            depositStatus: { in: ['DEPOSIT_HELD', 'PAID', 'PARTIALLY_REFUNDED'] },
          },
          data: { depositStatus: status },
        });
      }
      // Round 50B: no free-text reason in refund payloads — the
      // gift-cards handler reads only paymentId and the
      // payment.refunded template renders name/amount/code
      // (DB-derived); the admin refund() payload never carried
      // one. The reason stays on the Refund row / audit log.
      if (fresh.purpose === 'GIFT_CARD_PURCHASE' && delta > 0) {
        await this.outbox.enqueue(tx, {
          aggregateType: 'GiftCard',
          aggregateId: fresh.giftCardId ?? fresh.id,
          eventType: 'gift-card.purchase.refunded',
          payload: {
            paymentId: fresh.id,
            giftCardId: fresh.giftCardId,
            amountCents: delta,
            totalRefundedCents: target,
            fullyRefunded: target >= fresh.amountCents,
          },
        });
      }
      // Round 16: provider-synced refunds/chargebacks notified
      // nobody (only the admin refund() path emitted
      // payment.refunded), and gift-card refunds were emailed twice
      // (gift-card.purchase.refunded was also notification-mapped).
      // One guest refund email, from here and from refund() alike.
      if (delta > 0) {
        await this.outbox.enqueue(tx, {
          aggregateType: 'Payment',
          aggregateId: fresh.id,
          eventType: 'payment.refunded',
          payload: {
            paymentId: fresh.id,
            purpose: fresh.purpose,
            amountCents: delta,
            refundIds: deltaRefundIds,
            fullyRefunded: target >= fresh.amountCents,
          },
        });
      }
    });
  }

  // ------------------------------------------------------------ refunds

  async refund(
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
  }> {
    // Idempotency keys are scoped to this payment: the same client key
    // on a different payment is a different refund.
    const scopedKey = scopedRefundKey(paymentId, dto.idempotencyKey);
    if (scopedKey) {
      const existing = await this.prisma.refund.findUnique({
        where: { idempotencyKey: scopedKey },
      });
      if (existing) {
        if (dto.amountCents !== undefined && dto.amountCents !== existing.amountCents) {
          throw AppError.conflict(
            'idempotencyKey was already used for a refund of a different amount on this payment.',
          );
        }
        // A FAILED refund moved no money: replaying it forever would
        // make fixed keys (order-cancel:<id>, event-cancel:<id>)
        // permanently unrefundable after one provider failure
        // (round2-C7). Fall through and retry it below; only
        // PENDING/SUCCEEDED rows are replayed as-is.
        if (existing.status !== 'FAILED') {
          return {
            refundId: existing.id,
            paymentId: existing.paymentId,
            amountCents: existing.amountCents,
            status: existing.status,
            providerRef: existing.providerRef,
            stub: existing.providerRef?.startsWith('stub_') ?? false,
            note: 'Idempotent replay: original refund returned, no second refund issued.',
          };
        }
      }
    }

    // Reserve the refund under the payment row lock so concurrent
    // refunds cannot both pass the remaining-balance check.
    const reserved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`;
      const payment = await tx.payment.findUnique({
        where: { id: paymentId },
        include: { refunds: true },
      });
      if (!payment) throw AppError.notFound('Payment');
      if (!CAPTURED_STATUSES.includes(payment.status as (typeof CAPTURED_STATUSES)[number])) {
        throw new AppError(
          ErrorCodes.CONFLICT,
          `Payment ${paymentId} is ${payment.status}; only a captured payment (PAID / DEPOSIT_HELD) can be refunded.`,
          HttpStatus.CONFLICT,
          { field: 'paymentId', status: payment.status },
        );
      }
      // Provider check: a real payment is never "refunded" by the stub
      // path just because Stripe is currently unconfigured, and stub
      // refunds are hard-disabled in production.
      const stub = payment.provider === 'STUB_DEMO';
      if (stub) {
        this.assertStubAllowed('Stub refund');
        if (this.stripe.isConfigured) {
          throw AppError.forbidden('Stub payments cannot be refunded while Stripe is configured.');
        }
      } else if (payment.provider !== 'STRIPE' || !this.stripe.isConfigured) {
        throw new AppError(
          ErrorCodes.PAYMENT_PROVIDER_ERROR,
          'This payment was captured by a real provider that is not configured; refusing a stub refund.',
          HttpStatus.SERVICE_UNAVAILABLE,
          { paymentId },
        );
      }
      // Re-check the key under the payment lock: the snapshot above
      // may be stale (a concurrent attempt may have created/reset the
      // row while this transaction waited for the lock).
      const prior = scopedKey
        ? payment.refunds.find((r) => r.idempotencyKey === scopedKey)
        : undefined;
      if (prior && dto.amountCents !== undefined && dto.amountCents !== prior.amountCents) {
        throw AppError.conflict(
          'idempotencyKey was already used for a refund of a different amount on this payment.',
        );
      }
      if (prior && prior.status !== 'FAILED') {
        return { kind: 'replay' as const, replay: prior };
      }
      const alreadyRefunded = payment.refunds
        .filter((r) => r.status === 'SUCCEEDED' || r.status === 'PENDING')
        .reduce((sum, r) => sum + r.amountCents, 0);
      const remaining = payment.amountCents - alreadyRefunded;
      // Retrying a FAILED row refunds its original amount (not a
      // recomputed remainder, which other refunds may have changed).
      // Round 18: if an intervening partial refund shrank the
      // remaining balance below that amount, the fixed key
      // (order-cancel:<id>) died forever on the balance check even
      // though money was still refundable. When the caller did not
      // pin an amount, cap the retry at the remaining balance; an
      // explicitly pinned amount still errors below as before.
      const cappedFromCents =
        prior && dto.amountCents === undefined && remaining > 0 &&
        prior.amountCents > remaining
          ? prior.amountCents
          : null;
      const amountCents =
        dto.amountCents ??
        (cappedFromCents !== null ? remaining : prior?.amountCents) ??
        remaining;
      if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > remaining) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `Refund amount must be at least ${formatCents(1)} and no more than the remaining refundable balance of ${formatCents(remaining)}.`,
          HttpStatus.BAD_REQUEST,
          { field: 'amountCents', remainingCents: remaining },
        );
      }
      let refund;
      if (prior) {
        // Claim the FAILED row for this retry (its idempotencyKey is
        // unique, so a second row cannot be created under the same
        // key). The payment lock already serializes retries; the CAS
        // is the belt-and-braces guard. Round 18: the provider call
        // uses a per-retry idempotency key (scoped key + the FAILED
        // row's updatedAt). Reusing the first attempt's key is wrong
        // now that a retry may carry a capped amount (Stripe would
        // reject the key as a parameter mismatch for 24h, and replay
        // a definitively-failed response). It is also unnecessary:
        // FAILED is only recorded on a definitive provider answer —
        // a lost response stays PENDING (round 12) and replays
        // without a second provider call, so a fresh key here cannot
        // double-refund.
        const claimed = await tx.refund.updateMany({
          where: { id: prior.id, status: 'FAILED' },
          data: {
            status: 'PENDING', providerRef: null, reason: dto.reason,
            requestedById,
            // Re-amount the (money-less) FAILED row to the capped
            // retry so the ledger row matches what is issued.
            amountCents,
          },
        });
        if (claimed.count === 0) {
          throw AppError.conflict(
            'This refund is already being retried; please check its status shortly.',
          );
        }
        refund = { ...prior, status: 'PENDING' as const, providerRef: null, amountCents };
      } else {
        refund = await tx.refund.create({
          data: {
            paymentId: payment.id,
            orderId: payment.orderId,
            amountCents,
            currency: payment.currency,
            status: 'PENDING',
            reason: dto.reason,
            idempotencyKey: scopedKey,
            requestedById,
          },
        });
      }
      return {
        kind: 'reserved' as const, payment, refund, amountCents,
        alreadyRefunded, stub, retried: Boolean(prior), cappedFromCents,
        providerIdempotencyKey: prior
          ? `${scopedKey}:retry:${prior.updatedAt?.getTime() ?? 'retry'}`
          : (scopedKey ?? `refund:${refund.id}`),
      };
    });
    if (reserved.kind === 'replay') {
      const prior = reserved.replay;
      return {
        refundId: prior.id,
        paymentId: prior.paymentId,
        amountCents: prior.amountCents,
        status: prior.status,
        providerRef: prior.providerRef,
        stub: prior.providerRef?.startsWith('stub_') ?? false,
        note: 'Idempotent replay: original refund returned, no second refund issued.',
      };
    }
    const { payment, refund, amountCents, stub, retried, cappedFromCents, providerIdempotencyKey } = reserved;

    let providerRef: string | null = null;
    let providerStatus: string | null = null;
    let providerAmountCents: number | null = null;
    try {
      if (stub) {
        providerRef = `stub_re_${refund.id.slice(-16)}`;
        this.logger.warn(
          `Stripe stub mode: demo refund ${providerRef} for ${amountCents} cents (no real money moved).`,
        );
      } else {
        if (!payment.providerRef) {
          throw new Error('Payment has no Stripe PaymentIntent reference to refund.');
        }
        const created = await this.stripe.getClient().refunds.create(
          { payment_intent: payment.providerRef, amount: amountCents, reason: 'requested_by_customer' },
          { idempotencyKey: providerIdempotencyKey },
        );
        providerRef = created.id;
        providerStatus =
          typeof created.status === 'string' ? created.status : null;
        providerAmountCents =
          typeof created.amount === 'number' ? created.amount : null;
      }
    } catch (err) {
      // Round 12: an ambiguous failure (connection lost / provider
      // 5xx after the request was sent) may mean the refund EXISTS at
      // Stripe. Marking it FAILED freed the reserved balance and a
      // retry without the same idempotency key issued a SECOND refund
      // of real money, while the message falsely claimed "was not
      // refunded". Keep the row PENDING (it still counts against the
      // remaining balance): a retry with the same key replays it, the
      // charge.refunded webhook syncs the true total, and no second
      // refund can be issued against the reserved amount. Only a
      // definitive provider rejection marks FAILED.
      // No providerRef = no provider call was made: definitive.
      const ambiguous =
        !stub && Boolean(payment.providerRef) && isAmbiguousProviderError(err);
      if (!ambiguous) {
        await this.failPendingRefund(refund.id);
      }
      throw new AppError(
        ErrorCodes.PAYMENT_PROVIDER_ERROR,
        ambiguous
          ? 'The payment provider did not confirm this refund. Its outcome is unknown and the amount stays reserved; check the refund status before retrying.'
          : 'The payment provider could not process this refund. The payment was not refunded; please retry.',
        HttpStatus.BAD_GATEWAY,
        { refundId: refund.id, detail: err instanceof Error ? err.message : String(err) },
      );
    }

    // Round 18: refunds.create can return a refund that has not
    // succeeded (pending on insufficient balance / requires_action)
    // or has already failed. Recording either as SUCCEEDED overstated
    // money returned, clawed gift cards early and understated the
    // remaining balance; the later refund.updated/failed could never
    // reverse the monotonic sync. Pending stays PENDING (stamped with
    // the provider ref; the succeeded webhook sync flips it), failed
    // marks FAILED so the key can retry. A missing status (stub
    // fakes) keeps the previous behaviour.
    if (providerStatus === 'failed' || providerStatus === 'canceled') {
      await this.failPendingRefund(refund.id, providerRef);
      throw new AppError(
        ErrorCodes.PAYMENT_PROVIDER_ERROR,
        'The payment provider could not process this refund. The payment was not refunded; please retry.',
        HttpStatus.BAD_GATEWAY,
        { refundId: refund.id, providerStatus },
      );
    }
    if (
      providerStatus === 'pending' || providerStatus === 'requires_action' ||
      (providerAmountCents !== null && providerAmountCents !== amountCents)
    ) {
      await this.prisma.refund.updateMany({
        where: { id: refund.id, status: 'PENDING' },
        data: { providerRef },
      });
      return {
        refundId: refund.id,
        paymentId: payment.id,
        amountCents,
        status: 'PENDING',
        providerRef,
        stub,
        note: 'Provider refund is pending confirmation; the amount stays reserved until the provider confirms it.',
      };
    }

    // Round 39B: finalization extracted verbatim into
    // finalizePendingRefund, shared with the reconciliation job.
    await this.finalizePendingRefund({
      payment,
      refundId: refund.id,
      amountCents,
      providerRef,
      reason: dto.reason,
      stub,
      // Round-6 audit invariant: an admin-requested refund leaves an
      // AuditLog row in the same transaction that finalizes it.
      audit: requestedById
        ? { action: 'payment.refund', actorId: requestedById }
        : null,
    });

    return {
      refundId: refund.id,
      paymentId: payment.id,
      amountCents,
      status: 'SUCCEEDED',
      providerRef,
      stub,
      ...(payment.purpose === 'GIFT_CARD_PURCHASE'
        ? { note: 'Gift-card purchase refunded; gift-cards module notified via outbox to disable/adjust the card.' }
        : cappedFromCents !== null
          ? { note: `Previously failed refund of ${cappedFromCents} cents retried capped at the remaining refundable balance of ${amountCents} cents; no second refund issued.` }
          : retried
            ? { note: 'Previously failed refund retried and succeeded; no second refund issued.' }
            : {}),
    };
  }


  /**
   * Round 39B: the one PENDING -> SUCCEEDED refund finalization,
   * extracted verbatim from refund() so the stale-refund
   * reconciliation job flips a provider-confirmed refund through
   * exactly the same CAS, monotonic totals, gift-card clawback,
   * audit and payment.refunded outbox — never a parallel copy that
   * can drift. Public only so collaborators reach it via the ports.
   * `claimed: false` means a concurrent webhook / refund() flipped
   * the row first; the totals below still recompute monotonically
   * but no outbox/audit side effect runs a second time.
   */
  async finalizePendingRefund(params: {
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
  }> {
    const { payment, refundId, amountCents, providerRef, stub } = params;
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`;
      const claimed = await tx.refund.updateMany({
        where: { id: refundId, status: 'PENDING' },
        data: { status: 'SUCCEEDED', providerRef },
      });
      const succeeded = await tx.refund.findMany({
        where: { paymentId: payment.id, status: 'SUCCEEDED' },
        select: { amountCents: true },
      });
      const totalRefunded = succeeded.reduce((sum, r) => sum + r.amountCents, 0);
      const fully = totalRefunded >= payment.amountCents;
      const paymentStatus = fully ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      // Monotonic: only move captured -> partially -> fully refunded.
      await tx.payment.updateMany({
        where: {
          id: payment.id,
          status: fully
            ? { in: ['PAID', 'DEPOSIT_HELD', 'PARTIALLY_REFUNDED'] }
            : { in: ['PAID', 'DEPOSIT_HELD'] },
        },
        data: { status: paymentStatus },
      });
      if (payment.orderId) {
        await tx.order.updateMany({
          where: {
            id: payment.orderId,
            paymentStatus: fully
              ? { in: ['PAID', 'PARTIALLY_REFUNDED'] }
              : { in: ['PAID'] },
          },
          data: { paymentStatus, refundStatus: paymentStatus },
        });
      }
      if (payment.reservationId) {
        await tx.reservation.updateMany({
          where: {
            id: payment.reservationId,
            depositStatus: fully
              ? { in: ['DEPOSIT_HELD', 'PAID', 'PARTIALLY_REFUNDED'] }
              : { in: ['DEPOSIT_HELD', 'PAID'] },
          },
          data: { depositStatus: paymentStatus },
        });
      }
      if (claimed.count > 0 && payment.purpose === 'GIFT_CARD_PURCHASE') {
        // The gift-cards module disables/adjusts the card: a refunded
        // purchase must not leave spendable balance behind.
        await this.outbox.enqueue(tx, {
          aggregateType: 'GiftCard',
          aggregateId: payment.giftCardId ?? payment.id,
          eventType: 'gift-card.purchase.refunded',
          payload: {
            paymentId: payment.id,
            refundId,
            giftCardId: payment.giftCardId,
            amountCents,
            totalRefundedCents: totalRefunded,
            fullyRefunded: fully,
          },
        });
      }
      if (claimed.count > 0 && params.audit) {
        await writeAudit(tx, {
          actorId: params.audit.actorId, action: params.audit.action,
          entityType: 'Payment', entityId: payment.id,
          before: { status: payment.status },
          after: {
            status: paymentStatus, refundId, amountCents,
            totalRefundedCents: totalRefunded, reason: params.reason,
          },
        });
      }
      if (claimed.count > 0) {
        await this.outbox.enqueue(tx, {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          eventType: 'payment.refunded',
          payload: {
            paymentId: payment.id,
            refundId,
            purpose: payment.purpose,
            amountCents,
            fullyRefunded: fully,
            stub,
          },
        });
      }
      return {
        claimed: claimed.count > 0,
        totalRefundedCents: totalRefunded,
        fullyRefunded: fully,
      };
    });
  }

  /**
   * Round 39B: CAS PENDING -> FAILED for a refund the provider
   * definitively did not process. Shared by refund() (definitive
   * rejection / failed create response) and reconciliation
   * (retrieve reports failed/canceled). Frees the reserved balance
   * so the fixed idempotency key can retry; false = a concurrent
   * path already flipped the row.
   */
  async failPendingRefund(
    refundId: string,
    providerRef?: string | null,
  ): Promise<boolean> {
    const flipped = await this.prisma.refund.updateMany({
      where: { id: refundId, status: 'PENDING' },
      data: {
        status: 'FAILED',
        ...(providerRef ? { providerRef } : {}),
      },
    });
    return flipped.count > 0;
  }

  // ------------------------------------------------------ admin (refunds)

  async listRefunds(query: RefundListQueryDto): Promise<PaginatedResult<unknown>> {
    const where: Prisma.RefundWhereInput = {
      ...(query.status ? { status: query.status as never } : {}),
      ...(query.paymentId ? { paymentId: query.paymentId } : {}),
      ...(query.minAmountCents !== undefined
        ? { amountCents: { gte: query.minAmountCents } }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.refund.findMany({
        where,
        orderBy: parseSort(query.sort, ['createdAt', 'amountCents', 'status']) as never,
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.refund.count({ where }),
    ]);
    return paginate(items.map(presentRefund), total, query.page, query.limit);
  }
}
