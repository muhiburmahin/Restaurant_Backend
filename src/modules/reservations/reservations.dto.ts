import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import {
  PAYMENT_PURPOSE_VALUES,
  PAYMENT_STATUS_VALUES,
  PaymentIntentResponseDto,
} from '../payments/payments.dto';
import { PageMetaDto } from '../public-content/public-content-response.dto';

const DATE_MSG = 'date must be a calendar date in YYYY-MM-DD format';
const TIME_MSG = 'time must be a local time in HH:MM (24-hour) format';
const PHONE_MSG = 'phone must contain 10 to 15 digits (country code optional)';

export class AvailabilityDto {
  @ApiProperty({ format: 'date', example: '2026-12-19', description: 'Local date (America/New_York)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MSG })
  date!: string;

  @ApiProperty({ type: 'integer', example: 2, minimum: 1, maximum: 50 })
  @IsInt({ message: 'partySize must be a whole number' })
  @Min(1, { message: 'partySize must be at least 1' })
  @Max(50, { message: 'partySize must be at most 50 online; larger parties go through Private Dining' })
  partySize!: number;

  @ApiPropertyOptional({ example: 'dining-room', description: 'Restrict to one area slug' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  areaSlug?: string;

  @ApiPropertyOptional({ example: 'flagship', description: 'Location slug (defaults to the flagship location)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationSlug?: string;
}

export class CreateReservationDto {
  @ApiProperty({ format: 'date', example: '2026-12-19' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MSG })
  date!: string;

  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '19:30', description: 'Local slot time HH:MM' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: TIME_MSG })
  time!: string;

  @ApiProperty({ type: 'integer', example: 2, minimum: 1, maximum: 200 })
  @IsInt({ message: 'partySize must be a whole number' })
  @Min(1, { message: 'partySize must be at least 1' })
  @Max(200, { message: 'partySize must be at most 200' })
  partySize!: number;

  @ApiProperty({ example: 'Alex Morgan' })
  @IsString({ message: 'guestName is required' })
  @MinLength(1, { message: 'guestName is required' })
  @MaxLength(120, { message: 'guestName must be at most 120 characters' })
  guestName!: string;

  @ApiProperty({ example: '+1 (212) 555-0123' })
  @IsString({ message: PHONE_MSG })
  @MaxLength(32, { message: PHONE_MSG })
  guestPhone!: string;

  @ApiPropertyOptional({ format: 'email', example: 'alex@example.com', description: 'Optional' })
  @IsOptional()
  @IsEmail({}, { message: 'guestEmail must be a valid email address' })
  @MaxLength(254)
  guestEmail?: string;

  @ApiPropertyOptional({ example: 'chefs-counter' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  areaSlug?: string;

  @ApiPropertyOptional({ example: 'flagship', description: 'Location slug (defaults to the flagship location)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationSlug?: string;

  @ApiPropertyOptional({ example: 'Anniversary' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  occasion?: string;

  @ApiPropertyOptional({ example: 'Peanut allergy' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  allergyNote?: string;

  @ApiPropertyOptional({ example: 'Quiet corner table if possible.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'guestNote must be at most 1,000 characters' })
  guestNote?: string;

  @ApiPropertyOptional({ example: true, description: 'Must be true when a deposit applies (deposit policy accepted)' })
  @IsOptional()
  @IsBoolean({ message: 'policyAccepted must be true or false' })
  policyAccepted?: boolean;

  @ApiPropertyOptional({
    example: 'clx1a2b3c0000abcd1234efgh',
    description:
      'Admin create only: link a known customer (phone must match the account). Ignored on public create — send a Bearer token to link your own account.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  userId?: string;
}

export class AdminCreateReservationDto extends CreateReservationDto {
  @ApiPropertyOptional({ example: 'PHONE', enum: ['DIRECT_WEB', 'PHONE', 'GOOGLE', 'WALK_IN', 'ADMIN'] })
  @IsOptional()
  @IsEnum(['DIRECT_WEB', 'PHONE', 'GOOGLE', 'WALK_IN', 'ADMIN'], {
    message: 'source must be DIRECT_WEB, PHONE, GOOGLE, WALK_IN or ADMIN',
  })
  source?: string;

  @ApiPropertyOptional({ example: false, description: 'Waive the deposit for this booking (manager decision)' })
  @IsOptional()
  @IsBoolean()
  waiveDeposit?: boolean;
}

export class VerifyReservationDto {
  @ApiPropertyOptional({
    example: '+12125550123',
    description:
      'Deprecated: send the booking phone in the x-reservation-phone header instead of the query string',
  })
  @IsOptional()
  @IsString({ message: PHONE_MSG })
  @MaxLength(32, { message: PHONE_MSG })
  phone?: string;
}

export class CancelReservationDto {
  @ApiProperty({ example: '+12125550123', description: 'Phone used for the booking' })
  @IsString({ message: PHONE_MSG })
  @MaxLength(32, { message: PHONE_MSG })
  phone!: string;

  @ApiPropertyOptional({ example: 'Plans changed — we will rebook soon.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ModifyReservationDto {
  @ApiProperty({ example: '+12125550123', description: 'Phone used for the booking' })
  @IsString({ message: PHONE_MSG })
  @MaxLength(32, { message: PHONE_MSG })
  phone!: string;

  @ApiPropertyOptional({ format: 'date', example: '2026-12-20' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MSG })
  date?: string;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '20:00' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: TIME_MSG })
  time?: string;

  @ApiPropertyOptional({ type: 'integer', example: 4, minimum: 1, maximum: 50 })
  @IsOptional()
  @IsInt({ message: 'partySize must be a whole number' })
  @Min(1, { message: 'partySize must be at least 1' })
  @Max(50, { message: 'partySize must be at most 50' })
  partySize?: number;

  @ApiPropertyOptional({ example: 'dining-room' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  areaSlug?: string;

  @ApiPropertyOptional({ example: 'Anniversary' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  occasion?: string;

  @ApiPropertyOptional({ example: 'One guest has a shellfish allergy.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  allergyNote?: string;

  @ApiPropertyOptional({ example: 'Window table if possible, please.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'guestNote must be at most 1,000 characters' })
  guestNote?: string;
}

export class ReservationListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ format: 'date', example: '2026-12-19', description: 'Local date filter' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MSG })
  date?: string;

  @ApiPropertyOptional({ enum: ['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] })
  @IsOptional()
  @IsEnum(['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'], {
    message: 'status must be PENDING, CONFIRMED, SEATED, COMPLETED, CANCELLED or NO_SHOW',
  })
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  areaSlug?: string;

  @ApiPropertyOptional({ description: 'Restrict to one location slug' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationSlug?: string;

  @ApiPropertyOptional({ description: 'Restrict to one location id' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationId?: string;
}

export class UpdateReservationDto {
  @ApiPropertyOptional({ example: 'Alex Morgan' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'guestName cannot be empty' })
  @MaxLength(120)
  guestName?: string;

  @ApiPropertyOptional({ example: '+12125550123' })
  @IsOptional()
  @IsString()
  @MaxLength(32, { message: PHONE_MSG })
  guestPhone?: string;

  @ApiPropertyOptional({ example: 'alex@example.com', format: 'email' })
  @IsOptional()
  @IsEmail({}, { message: 'guestEmail must be a valid email address' })
  @MaxLength(254)
  guestEmail?: string;

  @ApiPropertyOptional({ example: 'Anniversary' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  occasion?: string;

  @ApiPropertyOptional({ example: 'One guest has a shellfish allergy.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  allergyNote?: string;

  @ApiPropertyOptional({ example: 'Window table if possible, please.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'guestNote must be at most 1,000 characters' })
  guestNote?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000000, example: 3, description: 'Optimistic-concurrency version from the last read' })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'version must be a whole number' })
  @Min(1) @Max(1000000000, { message: 'version must be at most 1,000,000,000' })
  version?: number;
}

export class ReservationStatusDto {
  @ApiProperty({ example: 'CONFIRMED', enum: ['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] })
  @IsEnum(['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'], {
    message: 'status must be PENDING, CONFIRMED, SEATED, COMPLETED, CANCELLED or NO_SHOW',
  })
  status!: string;

  @ApiPropertyOptional({ example: 'Confirmed by phone with the guest.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ example: false, description: 'On cancel/no-show: refund the deposit instead of forfeiting it' })
  @IsOptional()
  @IsBoolean()
  waiveDepositForfeit?: boolean;

  @ApiPropertyOptional({ example: true,
    description:
      'On confirm of an unpaid deposit hold: manager waives the deposit requirement (required, otherwise confirm is rejected)',
  })
  @IsOptional()
  @IsBoolean()
  waiveDeposit?: boolean;

  @ApiPropertyOptional({ example: false,
    description:
      'Manager override for a gated transition (e.g. no-show before startsAt+grace); reason is required with it',
  })
  @IsOptional()
  @IsBoolean()
  managerOverride?: boolean;
}

export class CreateReservationNoteDto {
  @ApiProperty({
    example: 'VIP guest — quiet corner table if possible.',
    description:
      'Internal staff note (admin only, never shown to the guest). Max 2000 characters.',
    maxLength: 2000,
  })
  @IsString({ message: 'body must be a string' })
  @MinLength(1, { message: 'body must not be empty' })
  @MaxLength(2000, { message: 'body must be at most 2,000 characters' })
  body!: string;
}

export class ResumePaymentDto {
  @ApiProperty({ example: '+12125550123', description: 'Phone used for the booking (in body, never query)' })
  @IsString({ message: PHONE_MSG })
  @MaxLength(32, { message: PHONE_MSG })
  phone!: string;
}

/**
 * Reservation response DTOs (round 22B) — OpenAPI documentation of
 * serializeReservation (reservation-presenter.ts) and the checkout
 * wrappers around it in reservations-commands.service.ts /
 * reservation-deposit.service.ts / reservations-queries.service.ts.
 * Documentation only. Enum values mirror prisma/schema.prisma
 * (ReservationStatus / ReservationSource); depositStatus is the
 * PaymentStatus enum, reused from payments.dto.ts.
 */
export const RESERVATION_STATUS_VALUES = [
  'PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW',
] as const;
export const RESERVATION_SOURCE_VALUES = [
  'DIRECT_WEB', 'PHONE', 'GOOGLE', 'WALK_IN', 'ADMIN',
] as const;

export class ReservationAreaResponseDto {
  @ApiProperty({ example: 'dining-room' }) slug!: string;
  @ApiProperty({ example: 'Dining Room' }) name!: string;
}

export class ReservationTableResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiPropertyOptional({ example: 'T12', description: 'Absent if the table row is missing' }) label?: string;
  @ApiPropertyOptional({ type: 'integer', example: 4, description: 'Absent if the table row is missing' }) seats?: number;
}

/** Guest reservation view (serializeReservation; never carries staff notes). */
export class ReservationResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'EO-RES-1001-X7K2', description: 'Human reference; with the phone it keys guest lookup' }) code!: string;
  @ApiProperty({ enum: RESERVATION_STATUS_VALUES, example: 'CONFIRMED', description: 'PENDING while a deposit hold awaits payment' }) status!: (typeof RESERVATION_STATUS_VALUES)[number];
  @ApiProperty({ enum: RESERVATION_SOURCE_VALUES, example: 'DIRECT_WEB' }) source!: (typeof RESERVATION_SOURCE_VALUES)[number];
  @ApiProperty({ example: 'Jordan Lee' }) guestName!: string;
  @ApiProperty({ example: '+12125550123' }) guestPhone!: string;
  @ApiProperty({ format: 'email', type: 'string', nullable: true }) guestEmail!: string | null;
  @ApiProperty({ type: 'integer', example: 4 }) partySize!: number;
  @ApiProperty({ format: 'date', example: '2026-12-19', description: 'Local date, YYYY-MM-DD' }) date!: string;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '19:30', description: 'Local slot time, HH:MM' }) time!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) startsAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) endsAt!: string | null;
  @ApiProperty({ example: 'America/New_York' }) timezone!: string;
  @ApiProperty({ type: 'integer', example: 105 }) durationMinutes!: number;
  @ApiProperty({ type: ReservationAreaResponseDto, nullable: true }) area!: ReservationAreaResponseDto | null;
  @ApiProperty({ type: [ReservationTableResponseDto], description: 'Blocking table assignments only' }) tables!: ReservationTableResponseDto[];
  @ApiProperty({ type: 'string', nullable: true }) occasion!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) allergyNote!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) guestNote!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) depositRequiredCents!: number;
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'UNPAID' }) depositStatus!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Deposit-hold deadline; null when no hold' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) locationId!: string | null;
  @ApiProperty({ example: 'flagship' }) locationSlug!: string;
  @ApiProperty({ type: 'integer', example: 24 }) freeCancelHours!: number;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) seatedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) completedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) cancelledAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) cancelReason!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) noShowAt!: string | null;
  @ApiProperty({ type: 'integer', example: 1 }) version!: number;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
}

/**
 * data of POST /public/reservations and POST /admin/reservations
 * (same service path): guest view plus the deposit intent. payment
 * is the FULL PaymentIntentResponseDto shape (not a subset), or
 * null when no deposit is due / intent creation was deferred to
 * the outbox (then paymentPending is true and the guest resumes
 * via resume-payment).
 */
export class CreateReservationResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: PaymentIntentResponseDto, nullable: true })
  payment!: PaymentIntentResponseDto | null;
  @ApiProperty({ example: false, description: 'True when the deposit intent could not be created inline and is queued' })
  paymentPending!: boolean;
}

export class ReservationCancellationResponseDto {
  @ApiProperty({ type: 'string', format: 'date-time' }) freeCancellationUntil!: string;
  @ApiProperty({ example: true }) freeCancellationNow!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) depositRefundableCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) depositForfeitCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) lateCancelFeeCents!: number;
}

/** data of GET /public/reservations/:code and POST …/:code/lookup. */
export class ReservationLookupResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: ReservationCancellationResponseDto }) cancellation!: ReservationCancellationResponseDto;
}

/**
 * data of POST /public/reservations/:code/resume-payment. message
 * is present only when nothing is outstanding (payment null,
 * additionalDepositDueCents 0).
 */
export class ResumeReservationPaymentResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: PaymentIntentResponseDto, nullable: true })
  payment!: PaymentIntentResponseDto | null;
  @ApiProperty({ type: 'integer', example: 4000 }) additionalDepositDueCents!: number;
  @ApiPropertyOptional({ example: 'The deposit is already covered.' }) message?: string;
}

/** data of POST /public/reservations/:code/modify. */
export class ModifyReservationResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: 'integer', example: 0 }) additionalDepositDueCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) depositRefundCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) depositForfeitCents!: number;
  @ApiProperty({ example: false }) depositRefundPending!: boolean;
  @ApiProperty({ example: false }) paymentPending!: boolean;
  @ApiProperty({ type: PaymentIntentResponseDto, nullable: true })
  payment!: PaymentIntentResponseDto | null;
}

/**
 * Admin reservation response DTOs (round 24A) — OpenAPI documentation
 * of ReservationsQueries.list/getAdmin/listNotes,
 * ReservationsAdminService.update/changeStatus/addNote/deleteNote
 * (the CANCELLED status branch delegates to the shared
 * ReservationsCommandsService.cancelReservation). Documentation only.
 * List/detail/update rows are the same serializeReservation shape as
 * the guest ReservationResponseDto. Enum values mirror
 * prisma/schema.prisma (PaymentProvider / RefundStatus);
 * PaymentPurpose/PaymentStatus are reused from payments.dto.ts.
 */
export const RESERVATION_PAYMENT_PROVIDER_VALUES = [
  'STRIPE', 'CASH', 'CARD_AT_COUNTER', 'GIFT_CARD', 'LOYALTY_POINTS', 'STUB_DEMO',
] as const;
export const RESERVATION_REFUND_STATUS_VALUES = [
  'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED',
] as const;

/**
 * Per-status facet of GET /admin/reservations, used for both
 * statusCounts (bookings) and coversByStatus (summed partySize):
 * every ReservationStatus key is always present (zero-filled),
 * scoped to the location/date/area/search filters but NOT the
 * status filter.
 */
export class ReservationStatusFacetDto {
  @ApiProperty({ type: 'integer', example: 2 }) PENDING!: number;
  @ApiProperty({ type: 'integer', example: 14 }) CONFIRMED!: number;
  @ApiProperty({ type: 'integer', example: 3 }) SEATED!: number;
  @ApiProperty({ type: 'integer', example: 21 }) COMPLETED!: number;
  @ApiProperty({ type: 'integer', example: 1 }) CANCELLED!: number;
  @ApiProperty({ type: 'integer', example: 0 }) NO_SHOW!: number;
}

/** data of GET /admin/reservations. */
export class AdminReservationListResponseDto {
  @ApiProperty({ type: [ReservationResponseDto] }) items!: ReservationResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: ReservationStatusFacetDto, description: 'Booking count per status' }) statusCounts!: ReservationStatusFacetDto;
  @ApiProperty({ type: ReservationStatusFacetDto, description: 'Summed partySize (covers) per status' }) coversByStatus!: ReservationStatusFacetDto;
}

/** Internal staff note (serializeReservationNote; admin only, never guest-facing). */
export class ReservationNoteResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) reservationId!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Staff author; null if the author account was removed' }) authorId!: string | null;
  @ApiProperty({ example: 'VIP guest — quiet corner table if possible.' }) body!: string;
  @ApiProperty({ example: true, description: 'Always true: notes are internal-only by construction' }) isInternal!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
}

/** Status-history row on the admin detail (full ReservationStatusHistory row, oldest first). */
export class ReservationStatusHistoryResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) reservationId!: string;
  @ApiProperty({ enum: RESERVATION_STATUS_VALUES, nullable: true, example: 'PENDING', description: 'Null on the initial creation entry' }) fromStatus!: (typeof RESERVATION_STATUS_VALUES)[number] | null;
  @ApiProperty({ enum: RESERVATION_STATUS_VALUES, example: 'CONFIRMED' }) toStatus!: (typeof RESERVATION_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, description: 'Staff actor; null for guest/system transitions' }) changedById!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) reason!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
}

/** Refund row inside an admin payment (presentRefund: idempotencyKey stripped). */
export class AdminReservationPaymentRefundDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) paymentId!: string;
  @ApiProperty({ type: 'string', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: 'integer', example: 4000 }) amountCents!: number;
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ enum: RESERVATION_REFUND_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof RESERVATION_REFUND_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true }) reason!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider refund reference; null while pending/stub' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Staff user who requested it; null for guest/system refunds' }) requestedById!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
}

/**
 * Payment row on the admin reservation detail (presentPayment: full
 * Payment row minus providerMeta; attempts are not loaded on this
 * route, so there is no attempts key).
 */
export class AdminReservationPaymentDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ enum: PAYMENT_PURPOSE_VALUES, example: 'RESERVATION_DEPOSIT' }) purpose!: (typeof PAYMENT_PURPOSE_VALUES)[number];
  @ApiProperty({ enum: RESERVATION_PAYMENT_PROVIDER_VALUES, example: 'STRIPE' }) provider!: (typeof RESERVATION_PAYMENT_PROVIDER_VALUES)[number];
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'DEPOSIT_HELD' }) status!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 4000 }) amountCents!: number;
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider reference (Stripe PaymentIntent id); null before intent creation' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) reservationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) giftCardId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) eventBookingId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) enquiryId!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: [AdminReservationPaymentRefundDto] }) refunds!: AdminReservationPaymentRefundDto[];
}

/** data of GET /admin/reservations/:id (notes newest first). */
export class AdminReservationDetailResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: [ReservationStatusHistoryResponseDto] }) statusHistory!: ReservationStatusHistoryResponseDto[];
  @ApiProperty({ type: [AdminReservationPaymentDto] }) payments!: AdminReservationPaymentDto[];
  @ApiProperty({ type: [ReservationNoteResponseDto], description: 'Internal staff notes, newest first (all of them, unpaginated)' }) notes!: ReservationNoteResponseDto[];
  @ApiProperty({ type: 'integer', example: 2 }) notesCount!: number;
  @ApiProperty({ type: ReservationNoteResponseDto, nullable: true, description: 'Newest note; null when there are none' }) latestNote!: ReservationNoteResponseDto | null;
}

/** One refund attempted inline by a cancel (PaymentsService.refund result). */
export class ReservationRefundResultDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) refundId!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) paymentId!: string;
  @ApiProperty({ type: 'integer', example: 4000 }) amountCents!: number;
  @ApiProperty({ enum: RESERVATION_REFUND_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof RESERVATION_REFUND_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider refund reference; null while pending/stub' }) providerRef!: string | null;
  @ApiProperty({ example: false, description: 'True = no Stripe key configured, demo only' }) stub!: boolean;
  @ApiPropertyOptional({ description: 'Present only when the refund carries a note (e.g. stub mode, idempotent replay)' }) note?: string;
}

/**
 * data of POST /admin/reservations/:id/status. Every transition
 * carries the deposit outcome (non-zero mainly on NO_SHOW/CANCELLED);
 * freeCancellation/message/refunds are present ONLY on a CANCELLED
 * transition (shared cancel path), absent otherwise.
 */
export class AdminReservationStatusResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: 'integer', example: 0, description: 'Deposit kept (forfeited) by this transition' }) depositForfeitCents!: number;
  @ApiProperty({ type: 'integer', example: 0, description: 'Deposit refunded (or queued) by this transition' }) depositRefundCents!: number;
  @ApiProperty({ example: false, description: 'True when the refund could not complete inline and is queued' }) depositRefundPending!: boolean;
  @ApiPropertyOptional({ example: true, description: 'CANCELLED only: cancelled inside the free-cancellation window' }) freeCancellation?: boolean;
  @ApiPropertyOptional({ example: 'Reservation cancelled.', description: 'CANCELLED only: guest-facing outcome message' }) message?: string;
  @ApiPropertyOptional({ type: [ReservationRefundResultDto], description: 'CANCELLED only: refunds attempted inline (empty when none due or deferred to the outbox)' }) refunds?: ReservationRefundResultDto[];
}

/**
 * data of GET /admin/reservations/:id/notes: standard paginated
 * shape plus the legacy notes/notesCount/latestNote keys (notes is
 * the same page as items; latestNote is the newest note overall,
 * not just on this page).
 */
export class ReservationNoteListResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) reservationId!: string;
  @ApiProperty({ type: [ReservationNoteResponseDto] }) items!: ReservationNoteResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: [ReservationNoteResponseDto], description: 'Same page as items (legacy key)' }) notes!: ReservationNoteResponseDto[];
  @ApiProperty({ type: 'integer', example: 2, description: 'Total notes across all pages' }) notesCount!: number;
  @ApiProperty({ type: ReservationNoteResponseDto, nullable: true, description: 'Newest note overall; null when there are none' }) latestNote!: ReservationNoteResponseDto | null;
}

/** data of DELETE /admin/reservations/:id/notes/:noteId. */
export class DeleteReservationNoteResponseDto {
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh', description: 'The deleted note id' }) id!: string;
}

/**
 * Guest cancel + availability response DTOs (round 25A) — OpenAPI
 * documentation of ReservationsCommandsService.cancelByCode (shared
 * cancelReservation) and ReservationsQueriesService.availability.
 * Documentation only.
 */

/**
 * data of POST /public/reservations/:code/cancel: the guest
 * reservation view (status CANCELLED) plus the deposit outcome.
 * Unlike the admin status response, freeCancellation/message/refunds
 * are always present here.
 */
export class CancelReservationResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: 'integer', example: 0, description: 'Deposit refunded (or queued for refund)' })
  depositRefundCents!: number;
  @ApiProperty({ type: 'integer', example: 0, description: 'Deposit kept (forfeited) by the cancellation' })
  depositForfeitCents!: number;
  @ApiProperty({ example: false, description: 'True when the refund could not complete inline and is queued' })
  depositRefundPending!: boolean;
  @ApiProperty({ example: true, description: 'Cancelled inside the free-cancellation window' })
  freeCancellation!: boolean;
  @ApiProperty({ example: 'Reservation cancelled.', description: 'Guest-facing outcome message' })
  message!: string;
  @ApiProperty({ type: [ReservationRefundResultDto], description: 'Refunds attempted inline (empty when none due or deferred to the outbox)' })
  refunds!: ReservationRefundResultDto[];
}

/** Location echo of the availability response. */
export class AvailabilityLocationDto {
  @ApiProperty({ example: 'flagship' }) slug!: string;
  @ApiProperty({ example: 'Ember & Oak' }) name!: string;
}

/** Booking policy echo of the availability response. */
export class AvailabilityPolicyDto {
  @ApiProperty({ type: 'integer', example: 60, description: 'How many days ahead bookings open' })
  bookingWindowDays!: number;
  @ApiProperty({ type: 'integer', example: 12, description: 'Largest party bookable online' })
  maxOnlinePartySize!: number;
  @ApiProperty({ type: 'integer', example: 1000, description: 'Deposit per guest where a deposit applies' })
  depositPerGuestCents!: number;
  @ApiProperty({ type: 'integer', example: 6, description: 'Party size at/over which a deposit is required' })
  depositPartyThreshold!: number;
  @ApiProperty({ type: 'integer', example: 24, description: 'Free-cancellation window, hours before the seating' })
  freeCancelHours!: number;
  @ApiProperty({ type: 'integer', example: 15, description: 'Late-arrival grace minutes' })
  graceMinutes!: number;
}

/** One dining area in the availability response. */
export class AvailabilityAreaDto {
  @ApiProperty({ example: 'dining-room' }) slug!: string;
  @ApiProperty({ example: 'Dining Room' }) name!: string;
  @ApiProperty({ example: false, description: 'This area always requires a deposit' })
  requiresDeposit!: boolean;
}

/** One area that can seat the party at a slot, with its deposit. */
export class AvailabilitySlotAreaDto {
  @ApiProperty({ example: 'dining-room' }) slug!: string;
  @ApiProperty({ example: 'Dining Room' }) name!: string;
  @ApiProperty({ type: 'integer', example: 0, description: 'Deposit required for this party in this area (0 = none)' })
  depositRequiredCents!: number;
}

/** One seating slot of the availability response. */
export class AvailabilitySlotDto {
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '19:30', description: 'Local slot time, HH:MM' }) time!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: '2026-12-20T00:30:00.000Z' })
  startsAt!: string;
  @ApiProperty({ example: 'Dinner', description: 'Service window name' }) service!: string;
  @ApiProperty({ type: 'integer', example: 105, description: 'Seating duration for this slot' })
  durationMinutes!: number;
  @ApiProperty({ example: true }) available!: boolean;
  @ApiProperty({
    type: 'string',
    nullable: true,
    example: null,
    description: 'Why the slot is unavailable (too soon / seating full / no table fits); null when available',
  })
  reason!: string | null;
  @ApiProperty({ type: [AvailabilitySlotAreaDto], description: 'Areas that can seat this party at this slot (empty when unavailable)' })
  availableAreas!: AvailabilitySlotAreaDto[];
  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 0,
    description: 'Deposit for the area that would be assigned; null when the slot is unavailable',
  })
  depositRequiredCents!: number | null;
}

/** data of POST /public/reservations/availability. */
export class ReservationAvailabilityResponseDto {
  @ApiProperty({ format: 'date', example: '2026-12-19', description: 'Requested local date, echoed' })
  date!: string;
  @ApiProperty({ type: 'integer', example: 4, description: 'Requested party size, echoed' })
  partySize!: number;
  @ApiProperty({ example: 'America/New_York', description: 'Location timezone the slot times are in' })
  timezone!: string;
  @ApiProperty({ type: AvailabilityLocationDto }) location!: AvailabilityLocationDto;
  @ApiProperty({ example: false, description: 'True when no service windows run that day (slots is empty)' })
  closed!: boolean;
  @ApiProperty({
    type: 'string',
    nullable: true,
    example: null,
    description: 'Why booking is closed that day; null when seatings run',
  })
  closedReason!: string | null;
  @ApiProperty({ type: AvailabilityPolicyDto }) policy!: AvailabilityPolicyDto;
  @ApiProperty({ type: [AvailabilityAreaDto], description: 'All dining areas at the location' })
  areas!: AvailabilityAreaDto[];
  @ApiProperty({ type: [AvailabilitySlotDto], description: 'Every seating slot that day, available or not, in time order' })
  slots!: AvailabilitySlotDto[];
  @ApiProperty({ example: true, description: 'At least one slot can seat this party' })
  anyAvailable!: boolean;
  @ApiProperty({ example: false, description: 'True when seatings run but none fits — offer the waitlist' })
  waitlistOffered!: boolean;
}
