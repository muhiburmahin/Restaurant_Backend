import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEnum, IsInt, IsOptional,
  IsString, Max, MaxLength, Min,
} from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { PAYMENT_STATUS_VALUES } from '../payments/payments.dto';

export class BookEventDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Ticket tier id; omit for the default tier' })
  @IsOptional() @IsString() @MaxLength(128) tierId?: string;
  @ApiProperty({ maxLength: 120, example: 'Alex Morgan' })
  @IsString() @MaxLength(120) guestName!: string;
  @ApiProperty({ format: 'email', example: 'alex@example.com' })
  @IsEmail() guestEmail!: string;
  @ApiProperty({ maxLength: 30, example: '+1 (212) 555-0123' })
  @IsString() @MaxLength(30) guestPhone!: string;
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 20, example: 2, description: 'Seats to book' })
  @IsInt() @Min(1) @Max(20) quantity!: number;
  @ApiPropertyOptional({ maxLength: 1000, example: 'One guest is vegetarian.' })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'dietaryNote must be at most 1,000 characters' }) dietaryNote?: string;
  @ApiPropertyOptional({ example: false, description: 'True to join the waitlist if the tier is sold out instead of failing' })
  @IsOptional() @IsBoolean() joinWaitlist?: boolean;
}

export enum EventCategoryDto {
  TASTING = 'TASTING', CHEFS_TABLE = 'CHEFS_TABLE', CLASS = 'CLASS',
  FREE = 'FREE', SPECIAL = 'SPECIAL',
}
export enum EventStatusDto {
  DRAFT = 'DRAFT', PUBLISHED = 'PUBLISHED', SOLD_OUT = 'SOLD_OUT',
  CANCELLED = 'CANCELLED', PAST = 'PAST',
}

export class UpsertEventDto {
  @ApiPropertyOptional({ example: 'chefs-counter-tasting', maxLength: 120 })
  @IsOptional() @IsString() @MaxLength(120) slug?: string;
  @ApiProperty({ example: 'Chef\'s Counter Tasting', maxLength: 200 })
  @IsString() @MaxLength(200) title!: string;
  @ApiPropertyOptional({ example: 'Five courses at the chef counter, cooked over oak fire.', maxLength: 5000 })
  @IsOptional() @IsString() @MaxLength(5000, { message: 'description must be at most 5,000 characters' }) description?: string;
  @ApiProperty({ example: 'TASTING', enum: EventCategoryDto })
  @IsEnum(EventCategoryDto) category!: EventCategoryDto;
  @ApiPropertyOptional({ example: 'PUBLISHED', enum: EventStatusDto })
  @IsOptional() @IsEnum(EventStatusDto) status?: EventStatusDto;
  @ApiPropertyOptional({ example: 'Private dining room', maxLength: 120 })
  @IsOptional() @IsString() @MaxLength(120) roomLabel?: string;
  @ApiProperty({ example: '2026-12-20T19:00:00.000Z', format: 'date-time' })
  @IsString() @MaxLength(64) startsAt!: string;
  @ApiPropertyOptional({ example: '2026-12-20T22:00:00.000Z', format: 'date-time' })
  @IsOptional() @IsString() @MaxLength(64) endsAt?: string;
  @ApiProperty({ example: 12, type: 'integer', minimum: 1, maximum: 10000 })
  @IsInt() @Min(1) @Max(10000, { message: 'capacity must be at most 10,000' }) capacity!: number;
  @ApiPropertyOptional({ example: 'https://example.com/images/chefs-counter.jpg', maxLength: 500 })
  @IsOptional() @IsString() @MaxLength(500) imageUrl?: string;
  @ApiPropertyOptional({ example: 'Chef plating a course at the counter', maxLength: 300 })
  @IsOptional() @IsString() @MaxLength(300) imageAlt?: string;
  @ApiPropertyOptional({ example: ['Five-course menu', 'Welcome drink'], type: [String] })
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(50) @MaxLength(200, { each: true }) includes?: string[];
  @ApiPropertyOptional({ example: 'One guest is vegetarian.', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'dietaryNote must be at most 1,000 characters' }) dietaryNote?: string;
  @ApiPropertyOptional({ example: 'Free cancellation up to 48 hours before the event; after that the ticket is non-refundable.', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'cancellationPolicy must be at most 1,000 characters' }) cancellationPolicy?: string;
  @ApiPropertyOptional({ example: false })
  @IsOptional() @IsBoolean() isFree?: boolean;
}

export class UpsertTierDto {
  @ApiProperty({ example: 'Counter seat', maxLength: 120 })
  @IsString() @MaxLength(120) name!: string;
  @ApiProperty({ example: 12000, type: 'integer', minimum: 0 })
  @IsInt() @Min(0, { message: 'priceCents must be at least $0.00' }) @Max(1000000, { message: 'priceCents must be at most $10,000.00' }) priceCents!: number;
  @ApiPropertyOptional({ example: 12, type: 'integer', minimum: 1 })
  @IsOptional() @IsInt() @Min(1) @Max(100000, { message: 'capacity must be at most 100,000' }) capacity?: number;
  @ApiPropertyOptional({ example: 1, type: 'integer' })
  @IsOptional() @IsInt() @Max(1000000, { message: 'sortOrder must be at most 1,000,000' }) sortOrder?: number;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateEventDto extends PartialType(UpsertEventDto) {}
export class UpdateTierDto extends PartialType(UpsertTierDto) {}
export class EventQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) category?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
}
export class BookingQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(128) eventId?: string;
}
export class GuestBookingActionDto {
  @ApiProperty({ example: 'alex@example.com', format: 'email' })
  @IsEmail() guestEmail!: string;
}

/**
 * Event booking response DTOs (round 22B) — exact shapes of
 * EventsBookingService.book / guestPaymentIntent. Documentation
 * only. Enum values mirror prisma/schema.prisma
 * (EventBookingStatus); paymentStatus is the PaymentStatus enum,
 * reused from payments.dto.ts. NOTE: payment here is a 4-field
 * SUBSET of PaymentIntentResponseDto (no status/amountCents/
 * currency) — do not type it as the full DTO.
 */
export const EVENT_BOOKING_STATUS_VALUES = [
  'CONFIRMED', 'WAITLISTED', 'CANCELLED', 'ATTENDED', 'NO_SHOW',
  'PENDING_PAYMENT',
] as const;

export class EventBookingPaymentResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Internal payment id' }) paymentId!: string;
  @ApiProperty({
    type: 'string', nullable: true, example: 'pi_3ExampleIntentId_secret_example',
    description: 'Stripe client secret; nullable because Stripe may return none',
  })
  clientSecret!: string | null;
  @ApiProperty({ example: 'pi_3ExampleIntentId', description: 'Provider reference (Stripe PaymentIntent id, or stub_pi_… in stub mode)' }) providerRef!: string;
  @ApiProperty({ example: false, description: 'True when no Stripe key is configured: demo intent only' }) stub!: boolean;
}

/**
 * data of POST /public/events/:id/bookings. payment is null for
 * free RSVPs and waitlisted bookings.
 */
export class CreateEventBookingResponseDto {
  @ApiProperty({ example: 'EO-EVT-1001', description: 'Human booking reference (EO-RSVP-… for free events)' }) reference!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) bookingId!: string;
  @ApiProperty({ enum: EVENT_BOOKING_STATUS_VALUES, example: 'PENDING_PAYMENT' }) status!: (typeof EVENT_BOOKING_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;
  @ApiProperty({ type: 'integer', example: 12000 }) subtotalCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) taxCents!: number;
  @ApiProperty({ type: 'integer', enum: [0], example: 0 }) bookingFeeCents!: number;
  @ApiProperty({ type: 'integer', example: 12000 }) totalCents!: number;
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PENDING' }) paymentStatus!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Set only when WAITLISTED' }) waitlistPosition!: number | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Payment-hold deadline; null for free/waitlisted' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: 'integer', example: 18, description: 'Seats left in the booked tier after this booking' }) seatsLeft!: number;
  @ApiProperty({ type: EventBookingPaymentResponseDto, nullable: true }) payment!: EventBookingPaymentResponseDto | null;
}

/** data of POST /public/events/bookings/:bookingId/payment-intent. */
export class EventBookingPaymentIntentResponseDto {
  @ApiProperty({ example: 'EO-EVT-1001' }) reference!: string;
  @ApiProperty({ enum: ['PENDING_PAYMENT'], example: 'PENDING_PAYMENT' }) status!: 'PENDING_PAYMENT';
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) holdExpiresAt!: string | null;
  @ApiProperty({ type: EventBookingPaymentResponseDto }) payment!: EventBookingPaymentResponseDto;
}
