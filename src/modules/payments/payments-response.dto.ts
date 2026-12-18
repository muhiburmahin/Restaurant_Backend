import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';
import { PAYMENT_PURPOSE_VALUES, PAYMENT_STATUS_VALUES } from './payments.dto';

/**
 * Payment admin / refund / webhook response DTOs (round 24C) —
 * OpenAPI documentation of the exact shapes returned by
 * payments-intents.ts (admin reads), payments-refunds.ts and
 * payments-webhooks.ts. Documentation only. Admin reads present the
 * Payment row with providerMeta stripped, attempts with rawResponse
 * stripped and refunds with idempotencyKey stripped
 * (presentPayment / presentRefund in payments-shared.ts).
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS_EXAMPLE = '2026-12-18T00:00:00.000Z';

export const PAYMENT_PROVIDER_VALUES = [
  'STRIPE', 'CASH', 'CARD_AT_COUNTER', 'GIFT_CARD', 'LOYALTY_POINTS', 'STUB_DEMO',
] as const;

export const PAYMENT_ATTEMPT_STATUS_VALUES = [
  'PENDING', 'REQUIRES_ACTION', 'SUCCEEDED', 'FAILED', 'CANCELLED',
] as const;

export const REFUND_STATUS_VALUES = ['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const;

/** PaymentAttempt row without rawResponse (admin payment reads). */
export class PaymentAttemptResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) paymentId!: string;
  @ApiProperty({ type: 'integer', example: 1 }) attemptNumber!: number;
  @ApiProperty({ enum: PAYMENT_ATTEMPT_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof PAYMENT_ATTEMPT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'pi_3ExampleIntentId' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) failureCode!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) failureMessage!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
}

/** Refund row without idempotencyKey (admin reads). */
export class RefundResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) paymentId!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE, description: 'Set when the refunded payment belongs to an order' }) orderId!: string | null;
  @ApiProperty({ type: 'integer', example: 4599 }) amountCents!: number;
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ enum: REFUND_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof REFUND_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'Guest cancelled' }) reason!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 're_3ExampleRefundId', description: 'Provider refund id (stub_refund_… in stub mode)' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE, description: 'Admin user id that requested the refund; null for system/provider-synced refunds' }) requestedById!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
}

/** Payment row without providerMeta, with attempts and refunds (admin list item / detail). */
export class AdminPaymentResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: PAYMENT_PURPOSE_VALUES, example: 'ORDER' }) purpose!: (typeof PAYMENT_PURPOSE_VALUES)[number];
  @ApiProperty({ enum: PAYMENT_PROVIDER_VALUES, example: 'STRIPE' }) provider!: (typeof PAYMENT_PROVIDER_VALUES)[number];
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PAID' }) status!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 4599 }) amountCents!: number;
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'pi_3ExampleIntentId', description: 'Provider reference (Stripe PaymentIntent id, or stub_pi_… in stub mode)' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE, description: 'Set when purpose is ORDER' }) orderId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null, description: 'Set when purpose is RESERVATION_DEPOSIT' }) reservationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null, description: 'Set when purpose is GIFT_CARD_PURCHASE' }) giftCardId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null, description: 'Set when purpose is EVENT_TICKET' }) eventBookingId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null, description: 'Set when purpose is ENQUIRY_DEPOSIT' }) enquiryId!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
  @ApiProperty({ type: [PaymentAttemptResponseDto] }) attempts!: PaymentAttemptResponseDto[];
  @ApiProperty({ type: [RefundResponseDto] }) refunds!: RefundResponseDto[];
}

/** data of GET /admin/payments. */
export class AdminPaymentListResponseDto {
  @ApiProperty({ type: [AdminPaymentResponseDto] }) items!: AdminPaymentResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/refunds. */
export class AdminRefundListResponseDto {
  @ApiProperty({ type: [RefundResponseDto] }) items!: RefundResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/**
 * data of POST /admin/payments/:id/refund. status is SUCCEEDED, or
 * PENDING when the provider has not confirmed yet (the amount stays
 * reserved); an idempotent replay returns the original refund with
 * its current status and a note. note is present only for replays,
 * retried/capped failures and gift-card purchases.
 */
export class RefundResultResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) refundId!: string;
  @ApiProperty({ example: ID_EXAMPLE }) paymentId!: string;
  @ApiProperty({ type: 'integer', example: 4599 }) amountCents!: number;
  @ApiProperty({ enum: REFUND_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof REFUND_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 're_3ExampleRefundId' }) providerRef!: string | null;
  @ApiProperty({ example: false, description: 'True when refunded in stub/demo mode (no real money moved)' }) stub!: boolean;
  @ApiPropertyOptional({ example: 'Idempotent replay: original refund returned, no second refund issued.' }) note?: string;
}

/**
 * data of POST /payments/stripe/webhook. outcome is present only
 * when this delivery was the one that processed the event
 * (duplicate:false); duplicates are acknowledged without it.
 */
export class StripeWebhookResponseDto {
  @ApiProperty({ enum: [true], example: true }) received!: true;
  @ApiProperty({ example: false, description: 'True when the event was already processed (or is being processed) and this delivery was a no-op' }) duplicate!: boolean;
  @ApiProperty({ example: false, description: 'True in labelled stub mode (no webhook secret configured; unsigned demo events)' }) stub!: boolean;
  @ApiProperty({ example: 'evt_3ExampleEventId' }) eventId!: string;
  @ApiProperty({ example: 'payment_intent.succeeded', description: 'Stripe event type, passed through verbatim (open string)' }) type!: string;
  @ApiPropertyOptional({ example: 'applied-success', description: 'Processing outcome label; present only on the delivery that processed the event' }) outcome?: string;
}
