import type { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { providerMatchesEvent } from './webhook-logic';
import { PaymentsCollaborator } from './payments-shared';

/**
 * State application: mark captured/failed exactly once (status
 * compare-and-swap inside the transaction, purpose side effects in the
 * same transaction, auto-refund via the refund port). Moved verbatim
 * from PaymentsService (round-10 split).
 *
 * Round 50B payload strip: settlement payloads carry ids/numbers/
 * dates only — no order/reservation code (guest credential), no
 * guest name/phone/email, no providerRef. The notifications
 * handler DB-derives recipient/name/code from the aggregate row
 * when absent (round 49B), and the gift-cards handler reads only
 * paymentId. amountCents stays: it is this payment's snapshot
 * (the duplicate/after-cancel templates render {amount}, which
 * the aggregate row cannot derive — order total differs), and
 * source stays as internal provenance (fixed internal strings,
 * never guest free text).
 */
export class PaymentsSettlement extends PaymentsCollaborator {
  // ------------------------------------------------- state application

  /**
   * Mark captured + run purpose side effects, atomically and exactly
   * once (status compare-and-swap inside the transaction).
   */
  async applySucceeded(paymentId: string, source: string): Promise<boolean> {
    const result = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!payment) throw AppError.notFound('Payment');
      // Stub sources only ever confirm stub payments and vice versa.
      const stubSource = source.startsWith('stub');
      if (!providerMatchesEvent(payment.provider, stubSource)) {
        throw AppError.forbidden(
          `Payment ${paymentId} (${payment.provider}) cannot be confirmed via ${source}.`,
        );
      }
      if (stubSource) this.assertStubAllowed('Stub payment confirmation');
      let autoRefund = false;
      const capturedStatus = payment.purpose === 'RESERVATION_DEPOSIT' ? 'DEPOSIT_HELD' : 'PAID';
      const claimed = await tx.payment.updateMany({
        where: { id: paymentId, status: { in: ['PENDING', 'UNPAID', 'FAILED'] } },
        data: { status: capturedStatus },
      });
      if (claimed.count === 0) return { applied: false, autoRefund: false }; // duplicate
      await tx.paymentAttempt.updateMany({
        where: { paymentId, status: { in: ['PENDING', 'REQUIRES_ACTION'] } },
        data: { status: 'SUCCEEDED' },
      });

      if (payment.purpose === 'ORDER' && payment.orderId) {
        // Serialize on the aggregate row, not just this payment's CAS
        // (round2-C8): two different payments for one order each CAS
        // their own row, so without this lock both can read
        // paymentStatus=PENDING / otherPaid=null (the other's PAID
        // update uncommitted) and both keep the money; the same race
        // resurrects a just-cancelled order. Lock order payment ->
        // order matches refund()/syncRefundFromProvider, and cancel
        // takes only the order lock inside its transaction, so no
        // lock-order inversion. The order is read AFTER the lock, so
        // it reflects any transaction that committed while we waited.
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${payment.orderId} FOR UPDATE`;
        const order = await tx.order.findUnique({ where: { id: payment.orderId } });
        const otherPaid = order
          ? await tx.payment.findFirst({
              where: { orderId: order.id, id: { not: paymentId }, status: 'PAID' },
            })
          : null;
        // CAS on the state read under the lock (never an unconditional
        // update): if it somehow changed, roll back and let the
        // webhook/confirm retry decide against fresh state.
        const casOrder = async (data: Prisma.OrderUpdateManyMutationInput) => {
          const updated = await tx.order.updateMany({
            where: {
              id: order!.id,
              status: order!.status,
              paymentStatus: order!.paymentStatus,
            },
            data,
          });
          if (updated.count === 0) {
            throw AppError.conflict(
              `Order ${order!.id} changed while applying payment ${paymentId}; retry.`,
            );
          }
        };
        if (order && order.status !== 'CANCELLED' && (order.paymentStatus === 'PAID' || otherPaid)) {
          // Second successful payment for an already-paid order:
          // auto-refund this one, never keep both.
          autoRefund = true;
          await casOrder({ refundStatus: 'REFUND_REQUIRED_DUPLICATE_PAYMENT' });
          await this.outbox.enqueue(tx, {
            aggregateType: 'Order',
            aggregateId: order.id,
            eventType: 'payment.duplicate_paid',
            payload: { orderId: order.id, paymentId, amountCents: payment.amountCents, source },
          });
        } else if (order && order.status !== 'CANCELLED') {
          await casOrder({ paymentStatus: 'PAID' });
          await this.outbox.enqueue(tx, {
            aggregateType: 'Order',
            aggregateId: order.id,
            eventType: 'order.paid',
            payload: { orderId: order.id, paymentId, amountCents: payment.amountCents, source },
          });
        } else if (order) {
          // Paid after cancellation: auto-refund (below), flagged via
          // outbox + refundStatus in case the refund itself fails.
          autoRefund = true;
          await casOrder({ refundStatus: 'REFUND_REQUIRED_PAID_AFTER_CANCEL' });
          await this.outbox.enqueue(tx, {
            aggregateType: 'Order',
            aggregateId: order.id,
            eventType: 'payment.paid_after_cancel',
            payload: { orderId: order.id, paymentId, amountCents: payment.amountCents, source },
          });
        }
      }

      if (payment.purpose === 'RESERVATION_DEPOSIT' && payment.reservationId) {
        // Same aggregate-row serialization as orders (round2-C8): a
        // concurrent cancel/no-show must not be overwritten back to
        // CONFIRMED/DEPOSIT_HELD by an unconditional update.
        await tx.$queryRaw`SELECT id FROM "Reservation" WHERE id = ${payment.reservationId} FOR UPDATE`;
        const reservation = await tx.reservation.findUnique({
          where: { id: payment.reservationId },
        });
        if (reservation && reservation.status !== 'CANCELLED' && reservation.status !== 'NO_SHOW') {
          const confirm = reservation.status === 'PENDING';
          const updated = await tx.reservation.updateMany({
            where: {
              id: reservation.id,
              status: reservation.status,
              depositStatus: reservation.depositStatus,
            },
            data: {
              depositStatus: 'DEPOSIT_HELD',
              ...(confirm ? { status: 'CONFIRMED' as const } : {}),
              version: { increment: 1 },
            },
          });
          if (updated.count === 0) {
            throw AppError.conflict(
              `Reservation ${reservation.id} changed while applying payment ${paymentId}; retry.`,
            );
          }
          if (confirm) {
            await tx.reservationStatusHistory.create({
              data: {
                reservationId: reservation.id,
                fromStatus: 'PENDING',
                toStatus: 'CONFIRMED',
                reason: 'Deposit paid',
              },
            });
            await this.outbox.enqueue(tx, {
              aggregateType: 'Reservation',
              aggregateId: reservation.id,
              eventType: 'reservation.confirmed',
              // Round 50B: no guest identity / code credential in
              // the payload — the notifications handler DB-derives
              // recipient, name and code from the reservation row
              // when they are absent (round 49B). Ids/numbers/dates
              // the template renders from the snapshot stay:
              // startsAt/partySize/depositCents/source.
              payload: {
                reservationId: reservation.id,
                startsAt: reservation.startsAt.toISOString(),
                partySize: reservation.partySize,
                depositCents: payment.amountCents,
                source,
              },
            });
          }
        } else if (reservation) {
          autoRefund = true;
          await this.outbox.enqueue(tx, {
            aggregateType: 'Reservation',
            aggregateId: reservation.id,
            eventType: 'payment.paid_after_cancel',
            payload: { reservationId: reservation.id, paymentId, amountCents: payment.amountCents, source },
          });
        }
      }

      if (payment.purpose === 'GIFT_CARD_PURCHASE') {
        // Contract with the gift-cards module: it issues/activates the
        // card and sends delivery from this event. Emitted exactly once
        // because of the status compare-and-swap above.
        await this.outbox.enqueue(tx, {
          aggregateType: 'GiftCard',
          aggregateId: payment.giftCardId ?? payment.id,
          eventType: 'gift-card.purchase.paid',
          payload: {
            paymentId: payment.id,
            giftCardId: payment.giftCardId,
            amountCents: payment.amountCents,
            currency: payment.currency,
            stub: payment.provider === 'STUB_DEMO',
            source,
          },
        });
      }

      if (payment.purpose === 'EVENT_TICKET' || payment.purpose === 'ENQUIRY_DEPOSIT') {
        await this.outbox.enqueue(tx, {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          eventType: 'payment.succeeded',
          payload: {
            paymentId: payment.id,
            purpose: payment.purpose,
            eventBookingId: payment.eventBookingId,
            enquiryId: payment.enquiryId,
            amountCents: payment.amountCents,
            source,
          },
        });
      }
      return { applied: true, autoRefund };
    });
    if (result.autoRefund) {
      try {
        await this.refund(
          paymentId,
          {
            reason: 'Automatic refund: duplicate payment or paid after cancellation',
            idempotencyKey: `auto-refund:${paymentId}`,
          },
        );
      } catch (err) {
        this.logger.error(
          `Auto-refund for payment ${paymentId} failed; refundStatus flag remains for manual follow-up: ${String(err)}`,
        );
      }
    }
    return result.applied;
  }

  async applyFailed(paymentId: string, source: string, reason = 'failed'): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!payment) throw AppError.notFound('Payment');
      const claimed = await tx.payment.updateMany({
        where: { id: paymentId, status: { in: ['PENDING', 'UNPAID'] } },
        data: { status: 'FAILED' },
      });
      if (claimed.count === 0) return false; // captured or already failed
      await tx.paymentAttempt.updateMany({
        where: { paymentId, status: { in: ['PENDING', 'REQUIRES_ACTION'] } },
        data: { status: 'FAILED', failureMessage: `${source}: ${reason}` },
      });
      if (payment.purpose === 'ORDER' && payment.orderId) {
        const sibling = await tx.payment.findFirst({
          where: {
            orderId: payment.orderId,
            id: { not: paymentId },
            status: { in: ['PAID', 'PENDING', 'UNPAID'] },
          },
        });
        if (!sibling) {
          await tx.order.updateMany({
            where: { id: payment.orderId, paymentStatus: 'PENDING' },
            data: { paymentStatus: 'FAILED' },
          });
        }
      }
      if (payment.purpose === 'RESERVATION_DEPOSIT' && payment.reservationId) {
        await tx.reservation.updateMany({
          where: { id: payment.reservationId, depositStatus: { in: ['PENDING', 'UNPAID'] } },
          data: { depositStatus: 'FAILED' },
        });
      }
      return true;
    });
  }
}
