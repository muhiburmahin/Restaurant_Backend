import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';
import { PAYMENT_STATUS_VALUES } from '../payments/payments.dto';
import { REFUND_STATUS_VALUES } from '../payments/payments-response.dto';
import { EVENT_BOOKING_STATUS_VALUES } from './events.dto';

/**
 * Event response DTOs (round 24C) — OpenAPI documentation of the
 * exact shapes returned by the events queries / admin / booking
 * services. Documentation only. List/detail/create/update present
 * the full Event row plus its tiers (each with honest seatsLeft),
 * bookedQuantity, seatsLeft, isSoldOut and displayStatus
 * (EventsCapacityService.present). Public lists include active
 * tiers only; admin reads include inactive tiers too.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS_EXAMPLE = '2026-12-18T00:00:00.000Z';

export const EVENT_CATEGORY_VALUES = [
  'TASTING', 'CHEFS_TABLE', 'CLASS', 'FREE', 'SPECIAL',
] as const;

export const EVENT_STATUS_VALUES = [
  'DRAFT', 'PUBLISHED', 'SOLD_OUT', 'CANCELLED', 'PAST',
] as const;

/** Full EventTier row. */
export class EventTierResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) eventId!: string;
  @ApiProperty({ example: 'Standard' }) name!: string;
  @ApiProperty({ type: 'integer', example: 6000 }) priceCents!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Null = shares the event capacity' }) capacity!: number | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
}

/** Tier row plus honest seats-left (inside a presented event). */
export class PresentedEventTierResponseDto extends EventTierResponseDto {
  @ApiProperty({ type: 'integer', example: 18, description: 'Never more than the event itself has left' }) seatsLeft!: number;
}

/** Presented event: full Event row plus capacity presentation. */
export class EventResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'winter-tasting-menu' }) slug!: string;
  @ApiProperty({ example: 'Winter Tasting Menu' }) title!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Seven courses from the hearth.' }) description!: string | null;
  @ApiProperty({ enum: EVENT_CATEGORY_VALUES, example: 'TASTING' }) category!: (typeof EVENT_CATEGORY_VALUES)[number];
  @ApiProperty({ enum: EVENT_STATUS_VALUES, example: 'PUBLISHED' }) status!: (typeof EVENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: null }) locationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Oak Room' }) roomLabel!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) startsAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null }) endsAt!: string | null;
  @ApiProperty({ type: 'integer', example: 40 }) capacity!: number;
  @ApiProperty({ type: 'string', nullable: true, example: null }) imageUrl!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) imageAlt!: string | null;
  @ApiProperty({ type: [String], example: ['Welcome drink'] }) includes!: string[];
  @ApiProperty({ type: 'string', nullable: true, example: null }) dietaryNote!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) cancellationPolicy!: string | null;
  @ApiProperty({ example: false }) isFree!: boolean;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null, description: 'Always null in these responses (deleted events are filtered out)' }) deletedAt!: string | null;
  @ApiProperty({ type: 'integer', example: 1, description: 'Optimistic-concurrency version' }) version!: number;
  @ApiProperty({ type: [PresentedEventTierResponseDto], description: 'Public reads: active tiers only. Admin reads: all tiers.' }) tiers!: PresentedEventTierResponseDto[];
  @ApiProperty({ type: 'integer', example: 22, description: 'Confirmed/attended seats plus unexpired payment holds' }) bookedQuantity!: number;
  @ApiProperty({ type: 'integer', example: 18 }) seatsLeft!: number;
  @ApiProperty({ example: false }) isSoldOut!: boolean;
  @ApiProperty({ enum: EVENT_STATUS_VALUES, example: 'PUBLISHED', description: 'SOLD_OUT when a PUBLISHED event has no seats left; otherwise the stored status' }) displayStatus!: (typeof EVENT_STATUS_VALUES)[number];
}

/** data of GET /public/events, GET /public/events/past and GET /admin/events. */
export class EventListResponseDto {
  @ApiProperty({ type: [EventResponseDto] }) items!: EventResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/**
 * data of PATCH /admin/events/:id. bookingsCancelled (and
 * refundFailures, when a cascade refund failed) appear only when
 * the update cancelled the event; promotedFromWaitlist only when
 * freed seats promoted waitlisted bookings.
 */
export class AdminUpdateEventResponseDto extends EventResponseDto {
  @ApiPropertyOptional({ type: [String], example: ['EO-EVT-1001'], description: 'Booking references cancelled by an event cancellation' }) bookingsCancelled?: string[];
  @ApiPropertyOptional({ type: [String], example: ['EO-EVT-1002'], description: 'Booking references whose cascade refund failed and needs manual follow-up' }) refundFailures?: string[];
  @ApiPropertyOptional({ type: [String], example: ['EO-EVT-1003'], description: 'Booking references promoted from the waitlist by this update' }) promotedFromWaitlist?: string[];
}

/** data of DELETE /admin/events/:id (soft delete). */
export class EventDeletedResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
}

/** data of PATCH /admin/events/tiers/:tierId (promotedFromWaitlist only when seats freed). */
export class AdminUpdateEventTierResponseDto extends EventTierResponseDto {
  @ApiPropertyOptional({ type: [String], example: ['EO-EVT-1003'], description: 'Booking references promoted from the waitlist by this update' }) promotedFromWaitlist?: string[];
}

/**
 * data of DELETE /admin/events/tiers/:tierId. A tier with bookings
 * is deactivated instead of deleted and returns the full tier row
 * plus note; an unused tier returns only { id, deleted:true }.
 * Fields other than id are therefore branch-dependent.
 */
export class EventTierDeletedResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only when the tier was actually deleted' }) deleted?: true;
  @ApiPropertyOptional({ example: 'Tier has bookings, so it was deactivated instead of deleted.', description: 'Present only when deactivated instead of deleted' }) note?: string;
  @ApiPropertyOptional({ example: ID_EXAMPLE, description: 'Tier fields below are present only in the deactivated branch' }) eventId?: string;
  @ApiPropertyOptional({ example: 'Standard' }) name?: string;
  @ApiPropertyOptional({ type: 'integer', example: 6000 }) priceCents?: number;
  @ApiPropertyOptional({ type: 'integer', nullable: true, example: null }) capacity?: number | null;
  @ApiPropertyOptional({ type: 'integer', example: 0 }) sortOrder?: number;
  @ApiPropertyOptional({ enum: [false], example: false, description: 'False in the deactivated branch' }) isActive?: false;
}

/** Event summary inside an admin booking list item. */
export class EventBookingEventSummaryResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Winter Tasting Menu' }) title!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) startsAt!: string;
}

/** Tier summary inside an admin booking list item. */
export class EventBookingTierSummaryResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Standard' }) name!: string;
}

/**
 * Admin booking list item: the full EventBooking row (presentBooking
 * adds dbStatus, an alias of status, and serialises holdExpiresAt)
 * plus event/tier summaries.
 */
export class AdminEventBookingResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-EVT-1001', description: 'Human booking reference (EO-RSVP-… for free events)' }) code!: string;
  @ApiProperty({ example: ID_EXAMPLE }) eventId!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) tierId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) userId!: string | null;
  @ApiProperty({ example: 'Jordan Lee' }) guestName!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) guestEmail!: string;
  @ApiProperty({ example: '+12125550123' }) guestPhone!: string;
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;
  @ApiProperty({ type: 'string', nullable: true, example: null }) dietaryNote!: string | null;
  @ApiProperty({ enum: EVENT_BOOKING_STATUS_VALUES, example: 'CONFIRMED' }) status!: (typeof EVENT_BOOKING_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 12000 }) subtotalCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) taxCents!: number;
  @ApiProperty({ type: 'integer', example: 12000 }) totalCents!: number;
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PAID' }) paymentStatus!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null, description: 'Payment-hold deadline; null unless PENDING_PAYMENT' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Set only when WAITLISTED' }) waitlistPosition!: number | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null }) cancelledAt!: string | null;
  @ApiProperty({ type: EventBookingEventSummaryResponseDto }) event!: EventBookingEventSummaryResponseDto;
  @ApiProperty({ type: EventBookingTierSummaryResponseDto, nullable: true }) tier!: EventBookingTierSummaryResponseDto | null;
  @ApiProperty({ enum: EVENT_BOOKING_STATUS_VALUES, example: 'CONFIRMED', description: 'Alias of status (the stored DB status)' }) dbStatus!: (typeof EVENT_BOOKING_STATUS_VALUES)[number];
}

/** data of GET /admin/events/bookings. */
export class AdminEventBookingListResponseDto {
  @ApiProperty({ type: [AdminEventBookingResponseDto] }) items!: AdminEventBookingResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of POST /public/events/bookings/:bookingId/confirm-stub. */
export class ConfirmStubEventBookingResponseDto {
  @ApiProperty({ example: 'EO-EVT-1001' }) reference!: string;
  @ApiProperty({ enum: ['CONFIRMED'], example: 'CONFIRMED' }) status!: 'CONFIRMED';
  @ApiProperty({ enum: ['PAID'], example: 'PAID' }) paymentStatus!: 'PAID';
  @ApiProperty({ enum: [true], example: true, description: 'Demo payment, no real charge' }) stub!: true;
  @ApiProperty({ example: false, description: 'True when the booking was already confirmed by a concurrent path' }) alreadyConfirmed!: boolean;
}

/** Refund summary inside a booking-cancellation result. */
export class EventBookingRefundSummaryResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) refundId!: string;
  @ApiProperty({ type: 'integer', example: 12000 }) amountCents!: number;
  @ApiProperty({ enum: REFUND_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof REFUND_STATUS_VALUES)[number];
}

/**
 * data of POST /public/events/bookings/:bookingId/cancel and
 * POST /admin/events/bookings/:bookingId/cancel. refund is null
 * when nothing captured was refunded; refundError/refundRequired
 * appear only when a refund was due but failed (the cancellation
 * itself still stands).
 */
export class CancelEventBookingResponseDto {
  @ApiProperty({ example: 'EO-EVT-1001' }) reference!: string;
  @ApiProperty({ enum: ['CANCELLED'], example: 'CANCELLED' }) status!: 'CANCELLED';
  @ApiProperty({ type: [String], example: [], description: 'Booking references promoted from the waitlist into the freed seats' }) promotedFromWaitlist!: string[];
  @ApiProperty({ type: EventBookingRefundSummaryResponseDto, nullable: true }) refund!: EventBookingRefundSummaryResponseDto | null;
  @ApiPropertyOptional({ example: 'Provider refund failed', description: 'Present only when a due refund failed' }) refundError?: string;
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only when a due refund failed and needs manual follow-up' }) refundRequired?: true;
}

/** data of POST /admin/events/bookings/:bookingId/check-in. */
export class CheckInEventBookingResponseDto {
  @ApiProperty({ example: 'EO-EVT-1001' }) reference!: string;
  @ApiProperty({ enum: ['ATTENDED'], example: 'ATTENDED' }) status!: 'ATTENDED';
}
