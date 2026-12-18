import type { Prisma } from '@prisma/client';

/** Honest seats-left: capacity minus confirmed/attended quantity. Pure. */
export function seatsLeft(capacity: number, bookedQuantity: number): number {
  return Math.max(0, capacity - bookedQuantity);
}

const BOOKED_STATUSES = ['CONFIRMED', 'ATTENDED'] as const;
export const EVENT_HOLD_MINUTES = 15;
export const EVENT_CATEGORIES = ['TASTING', 'CHEFS_TABLE', 'CLASS', 'FREE', 'SPECIAL'] as const;
export const EVENT_STATUSES = ['DRAFT', 'PUBLISHED', 'SOLD_OUT', 'CANCELLED', 'PAST'] as const;
export const BOOKING_STATUSES = [
  'CONFIRMED', 'PENDING_PAYMENT', 'WAITLISTED', 'CANCELLED', 'ATTENDED', 'NO_SHOW',
] as const;

/**
 * Paid bookings are PENDING_PAYMENT (a real DB status since migration
 * 0003) until payment.succeeded moves them to CONFIRMED. The seat-hold
 * deadline is stored in EventBooking.holdExpiresAt, set atomically with
 * the status on create/promotion and cleared on confirm/cancel/expire.
 */
export function holdDeadline(from = new Date(), cap?: Date): Date {
  const deadline = new Date(from.getTime() + EVENT_HOLD_MINUTES * 60_000);
  // A hold never extends past the event start: booking closes at
  // startsAt, so a payment completing after doors must not confirm.
  return cap && cap < deadline ? cap : deadline;
}

export function presentBooking<T extends {
  status: string; holdExpiresAt: Date | null;
}>(booking: T) {
  return {
    ...booking,
    status: booking.status,
    dbStatus: booking.status,
    holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
  };
}

/**
 * Seats actually held: confirmed/attended bookings + unexpired payment
 * holds. A PENDING_PAYMENT row with no deadline should not exist (create,
 * promotion and the 0003 backfill all set one); it is counted as held —
 * never oversell on bad data — until the expiry sweep clears it.
 */
function bookedStatusWhere(now: Date): Prisma.EventBookingWhereInput {
  return {
    OR: [
      { status: { in: [...BOOKED_STATUSES] } },
      {
        status: 'PENDING_PAYMENT',
        OR: [{ holdExpiresAt: { gt: now } }, { holdExpiresAt: null }],
      },
    ],
  };
}

export function bookedWhere(eventId: string, tierId?: string, now = new Date()): Prisma.EventBookingWhereInput {
  return {
    eventId,
    ...(tierId ? { tierId } : {}),
    ...bookedStatusWhere(now),
  };
}

/**
 * Round-31C: same booked-seats predicate for a page of events, so list
 * presentation is one groupBy by (eventId, tierId) instead of an
 * aggregate per event plus one per tier.
 */
export function bookedWhereForEvents(
  eventIds: string[], now = new Date(),
): Prisma.EventBookingWhereInput {
  return { eventId: { in: eventIds }, ...bookedStatusWhere(now) };
}
