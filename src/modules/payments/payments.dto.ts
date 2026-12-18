import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';

export class RefundDto {
  @ApiPropertyOptional({ type: 'integer', maximum: 100000000, example: 2400,
    description: 'Partial refund amount in cents; omit for a full refund of the remaining balance',
    minimum: 1,
  })
  @IsOptional()
  @IsInt({ message: 'amountCents must be a whole number of cents' })
  @Min(1, { message: 'amountCents must be at least $0.01' })
  @Max(100_000_000, { message: 'amountCents must be at most $1,000,000.00' })
  amountCents?: number;

  @ApiProperty({ example: 'Guest cancelled outside the free-cancel window was waived by manager' })
  @IsString({ message: 'reason is required' })
  @MaxLength(500, { message: 'reason must be at most 500 characters' })
  reason!: string;

  @ApiPropertyOptional({ example: 'refund-example-0001', description: 'Client-generated key so a retried refund never double-refunds' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  idempotencyKey?: string;
}

export class PaymentListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: ['ORDER', 'RESERVATION_DEPOSIT', 'GIFT_CARD_PURCHASE', 'EVENT_TICKET', 'ENQUIRY_DEPOSIT'] })
  @IsOptional()
  @IsEnum(['ORDER', 'RESERVATION_DEPOSIT', 'GIFT_CARD_PURCHASE', 'EVENT_TICKET', 'ENQUIRY_DEPOSIT'], {
    message: 'purpose must be ORDER, RESERVATION_DEPOSIT, GIFT_CARD_PURCHASE, EVENT_TICKET or ENQUIRY_DEPOSIT',
  })
  purpose?: string;

  @ApiPropertyOptional({ enum: ['UNPAID', 'PENDING', 'PAID', 'PAY_AT_PICKUP', 'DEPOSIT_HELD', 'DEPOSIT_FORFEITED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'FAILED'] })
  @IsOptional()
  @IsEnum(
    ['UNPAID', 'PENDING', 'PAID', 'PAY_AT_PICKUP', 'DEPOSIT_HELD', 'DEPOSIT_FORFEITED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'FAILED'],
    { message: 'status is not a valid payment status' },
  )
  status?: string;

  @ApiPropertyOptional({ description: 'Filter by order id' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderId?: string;

  @ApiPropertyOptional({ description: 'Filter by reservation id' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  reservationId?: string;

  @ApiPropertyOptional({ description: 'Filter by gift card id' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  giftCardId?: string;
}

export class RefundListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: ['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] })
  @IsOptional()
  @IsEnum(['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED'], {
    message: 'status must be PENDING, SUCCEEDED, FAILED or CANCELLED',
  })
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  paymentId?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0, { message: 'minAmountCents must be at least $0.00' }) @Max(100000000, { message: 'minAmountCents must be at most $1,000,000.00' })
  minAmountCents?: number;
}

/**
 * Payment response DTOs (round 21B) — OpenAPI documentation of the
 * exact shapes returned by payments-intents.ts. Documentation only.
 * Enum values mirror prisma/schema.prisma (PaymentPurpose /
 * PaymentStatus), spelled out like the query DTOs above.
 */

export const PAYMENT_PURPOSE_VALUES = [
  'ORDER',
  'RESERVATION_DEPOSIT',
  'GIFT_CARD_PURCHASE',
  'EVENT_TICKET',
  'ENQUIRY_DEPOSIT',
] as const;

export const PAYMENT_STATUS_VALUES = [
  'UNPAID',
  'PENDING',
  'PAID',
  'PAY_AT_PICKUP',
  'DEPOSIT_HELD',
  'DEPOSIT_FORFEITED',
  'REFUNDED',
  'PARTIALLY_REFUNDED',
  'FAILED',
] as const;

/**
 * Result of creating (or reusing) a payment intent —
 * CreateIntentResult in payments-shared.ts. There is no standalone
 * "create intent" endpoint: checkout flows (order, reservation
 * deposit, gift card, event ticket, enquiry deposit) embed this
 * shape, or a subset of it, in their own responses. Declared via
 * @ApiExtraModels on PaymentsController so the schema is available
 * to generated clients until those endpoints type their payloads.
 */
export class PaymentIntentResponseDto {
  @ApiProperty({
    example: 'clx1a2b3c0000abcd1234efgh',
    description: 'Internal payment id — use it for GET /payments/:id/status',
  })
  paymentId!: string;

  @ApiProperty({
    example: 'pi_3ExampleIntentId',
    description: 'Provider reference (Stripe PaymentIntent id, or stub_pi_… in stub mode)',
  })
  providerRef!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'pi_3ExampleIntentId_secret_example',
    description:
      'Stripe client secret for confirming the payment in the browser. ' +
      'Nullable because Stripe may return none; in stub mode it is the ' +
      'labelled "<providerRef>_secret_stub" placeholder.',
  })
  clientSecret!: string | null;

  @ApiProperty({
    example: 'requires_payment_method',
    description:
      'Provider (Stripe PaymentIntent) status, passed through verbatim — ' +
      'not the internal PaymentStatus enum. Typical values: ' +
      'requires_payment_method, requires_confirmation, requires_action, ' +
      'processing, succeeded, canceled. Treat as an open string.',
  })
  status!: string;

  @ApiProperty({ type: 'integer', example: 4599, description: 'Amount in minor units (cents)' })
  amountCents!: number;

  @ApiProperty({
    example: 'usd',
    description: 'ISO currency code as reported by the provider (lowercase from Stripe)',
  })
  currency!: string;

  @ApiProperty({
    example: false,
    description:
      'True when no Stripe key is configured: demo intent only, never a ' +
      'real charge. The UI must label stub payments as demo.',
  })
  stub!: boolean;
}

/** data of GET /payments/:id/status (guest-safe projection). */
export class PaymentStatusResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  paymentId!: string;

  @ApiProperty({ enum: PAYMENT_PURPOSE_VALUES, example: 'ORDER' })
  purpose!: (typeof PAYMENT_PURPOSE_VALUES)[number];

  @ApiProperty({
    enum: PAYMENT_STATUS_VALUES,
    example: 'PENDING',
    description: 'Internal payment status (not the Stripe intent status)',
  })
  status!: (typeof PAYMENT_STATUS_VALUES)[number];

  @ApiProperty({ type: 'integer', example: 4599, description: 'Amount in minor units (cents)' })
  amountCents!: number;

  @ApiProperty({ example: 'usd' })
  currency!: string;

  @ApiProperty({
    example: false,
    description: 'True when this payment was created in stub/demo mode (provider STUB_DEMO)',
  })
  stub!: boolean;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'clx1a2b3c0000abcd1234efgh',
    description: 'Set when purpose is ORDER; otherwise null',
  })
  orderId!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: null,
    description: 'Set when purpose is RESERVATION_DEPOSIT; otherwise null',
  })
  reservationId!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: null,
    description: 'Set when purpose is GIFT_CARD_PURCHASE; otherwise null',
  })
  giftCardId!: string | null;
}

/**
 * data of POST /payments/:id/confirm-status. Union by mode, flattened
 * honestly: stub mode adds demoConfirmed:true (and stub:true); real
 * Stripe mode adds providerStatus (and stub:false). Exactly one of
 * demoConfirmed / providerStatus is present.
 */
export class ConfirmPaymentStatusResponseDto extends PaymentStatusResponseDto {
  @ApiPropertyOptional({
    enum: [true],
    example: true,
    description: 'Present (true) only in stub/demo mode, after the labelled demo confirmation',
  })
  demoConfirmed?: true;

  @ApiPropertyOptional({
    example: 'succeeded',
    description:
      'Present only in real Stripe mode: the PaymentIntent status read ' +
      'back from Stripe server-side (open string, as in ' +
      'PaymentIntentResponseDto.status)',
  })
  providerStatus?: string;
}
