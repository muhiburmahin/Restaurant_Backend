/**
 * Events booking service — guests book event tickets, pay or cancel; admins
 * can also cancel a booking.
 */
import type { Logger } from '@nestjs/common';
import type { EventBooking } from '@prisma/client';
import { codeRef, restaurantName } from '../../config/brand';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import {
  assertPhone, enqueueOutbox, isUniqueViolation, normalizePhoneE164,
  parseReferenceSuffix, validationError, writeAudit,
} from '../audit-logs/shared.util';
import { PaymentsService } from '../payments/payments.service';
import type { BookEventDto } from './events.dto';
import { bookedWhere, holdDeadline, seatsLeft } from './events-helpers';
import { EventsCapacityService } from './events-capacity.service';

/**
 * Booking commands: book, guest payment-intent re-issue, stub
 * confirmation and the shared cancel path. Composed by EventsService.
 */
export class EventsBookingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly capacity: EventsCapacityService,
    private readonly logger: Logger,
  ) {}

  async book(eventId: string, dto: BookEventDto, userId?: string) {
    assertPhone(dto.guestPhone, 'guestPhone');
    const guestPhone = normalizePhoneE164(dto.guestPhone) ?? dto.guestPhone;
    await this.capacity.expireStaleHolds(eventId);
    // Whole-transaction retry (finding 14): a P2002 on the reference code
    // aborts the Postgres tx, so retrying inside it can never work. The
    // event row lock inside each attempt prevents overselling.
    let outcome: {
      booking: EventBooking; isFree: boolean; waitlisted: boolean;
      seatsLeftAfter: number;
    } | null = null;
    for (let attempt = 0; attempt < 5 && !outcome; attempt++) {
      try {
        outcome = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
          const event = await tx.event.findFirst({
            where: { id: eventId, deletedAt: null },
            include: { tiers: true },
          });
          if (!event) throw AppError.notFound('Event');
          if (event.status !== 'PUBLISHED' && event.status !== 'SOLD_OUT') {
            throw AppError.conflict(`"${event.title}" is not open for booking.`);
          }
          if (event.startsAt <= new Date()) {
            throw AppError.conflict(`"${event.title}" has already started; booking is closed.`);
          }
          const tier = dto.tierId
            ? event.tiers.find((t) => t.id === dto.tierId && t.isActive)
            // Round-10: deterministic default tier — sortOrder, then
            // cheapest, then id. Ties on sortOrder (the create default
            // is 0) previously picked arbitrary DB order, so a guest
            // who chose no tier could be charged the VIP price.
            : event.tiers.filter((t) => t.isActive).sort((a, b) =>
                a.sortOrder - b.sortOrder ||
                a.priceCents - b.priceCents ||
                a.id.localeCompare(b.id))[0];
          if (dto.tierId && !tier) {
            throw validationError('tierId does not match an available ticket tier for this event.', 'tierId');
          }
          if (!event.isFree && !tier) {
            throw AppError.conflict('This event has no ticket tiers configured yet.');
          }
          const bookedAgg = await tx.eventBooking.aggregate({
            where: bookedWhere(eventId), _sum: { quantity: true },
          });
          const left = seatsLeft(event.capacity, bookedAgg._sum?.quantity ?? 0);
          let tierLeft = left;
          if (tier?.capacity != null) {
            const tierAgg = await tx.eventBooking.aggregate({
              where: bookedWhere(eventId, tier.id), _sum: { quantity: true },
            });
            tierLeft = Math.min(left, seatsLeft(tier.capacity, tierAgg._sum?.quantity ?? 0));
          }
          // Round-10: a party larger than the whole event/tier
          // capacity can never be promoted; waitlisting it forever
          // (and quoting a position) is a dead end — reject up front.
          const maxCapacity = Math.min(
            event.capacity, tier?.capacity ?? Number.POSITIVE_INFINITY,
          );
          if (dto.quantity > maxCapacity) {
            throw validationError(
              `Only ${maxCapacity} seat(s) exist in total for "${event.title}"; a party of ${dto.quantity} can never fit. Reduce the quantity or contact the restaurant.`,
              'quantity',
            );
          }
          const isFree = event.isFree || (tier?.priceCents ?? 0) === 0;
          if (dto.quantity > tierLeft && !dto.joinWaitlist) {
            throw validationError(
              tierLeft === 0
                ? `"${event.title}" is sold out. Join the waitlist and we will email you if seats open.`
                : `Only ${tierLeft} seat(s) left for "${event.title}"; you asked for ${dto.quantity}. Reduce the quantity or join the waitlist.`,
              'quantity',
            );
          }
          const waitlisted = dto.quantity > tierLeft;
          const subtotalCents = isFree ? 0 : (tier!.priceCents * dto.quantity);
          const prefix = codeRef(isFree ? 'RSVP' : 'EVT');
          const last = await tx.eventBooking.findFirst({
            where: { code: { startsWith: `${prefix}-` } },
            orderBy: { code: 'desc' }, select: { code: true },
          });
          const code = `${prefix}-${String(
            parseReferenceSuffix(last?.code, prefix) + 1 + attempt,
          ).padStart(4, '0')}`;
          let waitlistPosition: number | null = null;
          if (waitlisted) {
            // Round-10: max+1, not count+1 — after a mid-queue cancel
            // count+1 reissues a position still held by another party.
            const tail = await tx.eventBooking.findFirst({
              where: { eventId, status: 'WAITLISTED', waitlistPosition: { not: null } },
              orderBy: { waitlistPosition: 'desc' },
              select: { waitlistPosition: true },
            });
            waitlistPosition = (tail?.waitlistPosition ?? 0) + 1;
          }
          const booking = await tx.eventBooking.create({
            data: {
              code,
              eventId,
              tierId: tier?.id ?? null,
              userId: userId ?? null,
              guestName: dto.guestName.trim(),
              guestEmail: dto.guestEmail.trim().toLowerCase(),
              guestPhone,
              quantity: dto.quantity,
              dietaryNote: dto.dietaryNote ?? null,
              status: waitlisted
                ? 'WAITLISTED'
                : isFree ? 'CONFIRMED' : 'PENDING_PAYMENT',
              holdExpiresAt: !waitlisted && !isFree ? holdDeadline(new Date(), event.startsAt) : null,
              subtotalCents,
              taxCents: 0,
              totalCents: subtotalCents,
              paymentStatus: isFree || waitlisted ? 'UNPAID' : 'PENDING',
              waitlistPosition,
            },
          });
          if (waitlisted) {
            // Round 16: waitlisted guests got no email until (maybe)
            // promotion; confirm the waitlist place + position.
            // Round 53C: ids/numbers only — recipient, name and code
            // derive from the EventBooking row at drain time.
            await enqueueOutbox(tx, 'EventBooking', booking.id, 'event.booking.waitlisted', {
              bookingId: booking.id, eventId, waitlistPosition,
            });
          }
          if (!waitlisted && isFree) {
            await enqueueOutbox(tx, 'EventBooking', booking.id, 'event.booking.confirmed', {
              bookingId: booking.id, eventId,
            });
          }
          if (!waitlisted && !isFree) {
            await enqueueOutbox(tx, 'EventBooking', booking.id, 'event.booking.payment_pending', {
              bookingId: booking.id, eventId,
              holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
            });
          }
          return {
            booking, isFree, waitlisted,
            seatsLeftAfter: waitlisted ? tierLeft : tierLeft - dto.quantity,
          };
        });
      } catch (err) {
        if (isUniqueViolation(err) && attempt < 4) continue;
        throw err;
      }
    }
    if (!outcome) throw AppError.conflict('Could not allocate a booking reference. Please retry.');
    const { booking, isFree, waitlisted } = outcome;
    let payment: Record<string, unknown> | null = null;
    if (!isFree && !waitlisted) {
      try {
        const intent = await this.payments.createIntent({
          purpose: 'EVENT_TICKET',
          amountCents: booking.totalCents,
          eventBookingId: booking.id,
          description: `${restaurantName()} event tickets ${booking.code}`,
        });
        payment = {
          paymentId: intent.paymentId, clientSecret: intent.clientSecret,
          providerRef: intent.providerRef, stub: intent.stub,
        };
      } catch (err) {
        // Release the hold immediately; do not strand seats on a dead intent.
        await this.prisma.eventBooking.updateMany({
          where: { id: booking.id, status: 'PENDING_PAYMENT', paymentStatus: 'PENDING' },
          data: { status: 'CANCELLED', cancelledAt: new Date(), holdExpiresAt: null },
        }).catch(() => undefined);
        throw err;
      }
    }
    return {
      reference: booking.code,
      bookingId: booking.id,
      status: booking.status,
      quantity: booking.quantity,
      subtotalCents: booking.subtotalCents,
      taxCents: booking.taxCents,
      bookingFeeCents: 0,
      totalCents: booking.totalCents,
      paymentStatus: booking.paymentStatus,
      waitlistPosition: booking.waitlistPosition,
      holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
      seatsLeft: outcome.seatsLeftAfter,
      payment,
    };
  }

  /** Guest re-issues a payment intent for a pending/promoted booking. */
  async guestPaymentIntent(bookingId: string, guestEmail: string) {
    await this.capacity.expireStaleHolds();
    const booking = await this.prisma.eventBooking.findUnique({ where: { id: bookingId } });
    if (!booking || booking.guestEmail !== guestEmail.trim().toLowerCase()) {
      throw AppError.notFound('Event booking');
    }
    if (booking.status !== 'PENDING_PAYMENT') {
      throw AppError.conflict(
        `Booking is ${booking.status}; no payment is due.`,
      );
    }
    const intent = await this.payments.createIntent({
      purpose: 'EVENT_TICKET',
      amountCents: booking.totalCents,
      eventBookingId: booking.id,
      description: `${restaurantName()} event tickets ${booking.code}`,
    });
    return {
      reference: booking.code,
      status: 'PENDING_PAYMENT',
      holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
      payment: {
        paymentId: intent.paymentId, clientSecret: intent.clientSecret,
        providerRef: intent.providerRef, stub: intent.stub,
      },
    };
  }

  /**
   * Demo-only stub payment confirmation (finding 5): hard-disabled in
   * production, and only for a live PENDING_PAYMENT hold with a stub
   * payment. Real payments confirm via Stripe webhook / confirm-status.
   */
  async confirmStubBooking(bookingId: string) {
    if (process.env.NODE_ENV === 'production') {
      throw AppError.forbidden('Stub confirmation is disabled in production.');
    }
    const booking = await this.prisma.eventBooking.findUnique({ where: { id: bookingId } });
    if (!booking) throw AppError.notFound('Event booking');
    if (booking.status !== 'PENDING_PAYMENT') {
      throw AppError.conflict(
        `Booking is ${booking.status}; stub confirmation needs a pending-payment hold.`,
      );
    }
    const expiry = booking.holdExpiresAt;
    if (expiry && expiry <= new Date()) {
      await this.capacity.expireStaleHolds(booking.eventId);
      throw AppError.conflict('This payment hold has expired. Please book again.');
    }
    const payment = await this.prisma.payment.findFirst({
      where: { eventBookingId: bookingId, status: { in: ['PENDING', 'UNPAID'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (!payment || payment.provider !== 'STUB_DEMO') {
      throw AppError.forbidden('Stub confirmation is only available for stub/demo payments.');
    }
    await this.payments.confirmStatus(payment.id);
    const claimed = await this.prisma.eventBooking.updateMany({
      where: {
        id: bookingId, status: 'PENDING_PAYMENT',
        paymentStatus: { in: ['PENDING', 'UNPAID', 'FAILED'] },
        // Live-hold predicate repeated in the CAS: the expiry check
        // above is not atomic with this update.
        OR: [{ holdExpiresAt: { gt: new Date() } }, { holdExpiresAt: null }],
      },
      data: { status: 'CONFIRMED', paymentStatus: 'PAID', holdExpiresAt: null },
    });
    return {
      reference: booking.code, status: 'CONFIRMED',
      paymentStatus: 'PAID', stub: true, alreadyConfirmed: claimed.count === 0,
    };
  }

  /**
   * Shared cancel path: conditional cancel under the event lock,
   * tier-aware promotion, then refund of any captured payment. Refund
   * failure never un-cancels; it is reported for manual follow-up.
   */
  private async cancelBooking(
    bookingId: string,
    actor: { actorId: string | null; guestEmail?: string },
  ) {
    let promoted: EventBooking[] = [];
    const cancelled = await this.prisma.$transaction(async (tx) => {
      const booking = await tx.eventBooking.findUnique({ where: { id: bookingId } });
      if (!booking) throw AppError.notFound('Event booking');
      if (actor.guestEmail !== undefined
        && booking.guestEmail !== actor.guestEmail.trim().toLowerCase()) {
        throw AppError.notFound('Event booking');
      }
      if (booking.status === 'CANCELLED') return booking;
      if (booking.status === 'ATTENDED') {
        throw AppError.conflict('An attended booking cannot be cancelled.');
      }
      await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${booking.eventId} FOR UPDATE`;
      // Round-10: guests cannot cancel after the event has started or
      // once marked NO_SHOW — that path refunded a no-show in full.
      // Admins keep the goodwill-refund path.
      if (actor.guestEmail !== undefined) {
        if (booking.status === 'NO_SHOW') {
          throw AppError.conflict(
            'This booking was marked no-show and cannot be cancelled online. Please contact the restaurant.',
          );
        }
        const eventRow = await tx.event.findUnique({
          where: { id: booking.eventId }, select: { startsAt: true },
        });
        if (eventRow && eventRow.startsAt <= new Date()) {
          throw AppError.conflict(
            'This event has already started; the booking can no longer be cancelled online. Please contact the restaurant.',
          );
        }
      }
      const claimed = await tx.eventBooking.updateMany({
        where: {
          id: bookingId,
          status: { in: ['CONFIRMED', 'PENDING_PAYMENT', 'WAITLISTED', 'NO_SHOW'] },
        },
        data: {
          status: 'CANCELLED', cancelledAt: new Date(),
          waitlistPosition: null, holdExpiresAt: null,
        },
      });
      if (claimed.count === 0) return booking;
      const updated = await tx.eventBooking.findUniqueOrThrow({ where: { id: bookingId } });
      await writeAudit(tx, {
        actorId: actor.actorId, action: 'event.booking_cancel',
        entityType: 'EventBooking', entityId: bookingId,
        before: { status: booking.status, paymentStatus: booking.paymentStatus },
        after: { status: 'CANCELLED' },
      });
      await enqueueOutbox(tx, 'EventBooking', bookingId, 'event.booking.cancelled', {
        bookingId, eventId: booking.eventId,
      });
      const event = await tx.event.findUnique({
        where: { id: booking.eventId }, include: { tiers: true },
      });
      if (event && event.startsAt > new Date()) {
        promoted = await this.capacity.promoteWaitlist(tx, event);
      }
      return updated;
    });
    await this.capacity.notifyPromoted(promoted);
    // Refund path: captured money goes back via the payments module.
    let refund: Record<string, unknown> | null = null;
    let refundError: string | null = null;
    if (['PAID', 'PARTIALLY_REFUNDED'].includes(cancelled.paymentStatus)
      && cancelled.totalCents > 0) {
      const payment = await this.prisma.payment.findFirst({
        where: {
          eventBookingId: bookingId,
          status: { in: ['PAID', 'PARTIALLY_REFUNDED'] },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (payment) {
        try {
          const result = await this.payments.refund(payment.id, {
            reason: 'Event booking cancelled',
            idempotencyKey: `event-cancel:${bookingId}`,
          }, actor.actorId ?? undefined);
          await this.prisma.eventBooking.updateMany({
            where: { id: bookingId },
            data: { paymentStatus: 'REFUNDED' },
          });
          refund = { refundId: result.refundId, amountCents: result.amountCents, status: result.status };
        } catch (err) {
          refundError = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `Event booking ${cancelled.code} cancelled but refund failed: ${refundError}`,
          );
        }
      }
    }
    return {
      reference: cancelled.code,
      status: 'CANCELLED',
      promotedFromWaitlist: promoted.map((b) => b.code),
      refund,
      ...(refundError ? { refundError, refundRequired: true } : {}),
    };
  }

  async adminCancelBooking(bookingId: string, actorId: string) {
    return this.cancelBooking(bookingId, { actorId });
  }

  /** Guest cancel: booking id + matching guest email. Refunds if paid. */
  async guestCancelBooking(bookingId: string, guestEmail: string) {
    return this.cancelBooking(bookingId, { actorId: null, guestEmail });
  }
}
