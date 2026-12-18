import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import {
  PAYMENT_PURPOSE_VALUES,
  PAYMENT_STATUS_VALUES,
  PaymentIntentResponseDto,
} from '../payments/payments.dto';
import { PageMetaDto } from '../public-content/public-content-response.dto';

export class OrderLineDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Menu item id (from the public menu)' })
  @IsString({ message: 'menuItemId is required for every item' })
  @MaxLength(64)
  menuItemId!: string;

  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh', description: 'Variant id (size/portion); omit for the default' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  variantId?: string;

  @ApiProperty({ type: 'integer', example: 1, minimum: 1, maximum: 50 })
  @IsInt({ message: 'quantity must be a whole number' })
  @Min(1, { message: 'quantity must be at least 1' })
  @Max(50, { message: 'quantity must be at most 50 per item' })
  quantity!: number;

  @ApiPropertyOptional({
    type: [String],
    example: ['clx1a2b3c0002abcd1234efgh'],
    description: 'Chosen modifier option ids (validated against the item modifier groups)',
  })
  @IsOptional()
  @IsArray({ message: 'modifierOptionIds must be a list of option ids' })
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  modifierOptionIds?: string[];

  @ApiPropertyOptional({ example: 'No peanuts — allergy' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class DeliveryAddressDto {
  @ApiProperty({ example: '128 Grove Street' })
  @IsString({ message: 'deliveryAddress.line1 is required for delivery' })
  @MinLength(1, { message: 'deliveryAddress.line1 is required for delivery' })
  @MaxLength(200)
  line1!: string;

  @ApiPropertyOptional({ example: 'Apt 4B' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  line2?: string;

  @ApiProperty({ example: 'New York' })
  @IsString({ message: 'deliveryAddress.city is required for delivery' })
  @MinLength(1, { message: 'deliveryAddress.city is required for delivery' })
  @MaxLength(100)
  city!: string;

  @ApiPropertyOptional({ example: 'NY' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  state?: string;

  @ApiProperty({ example: '10014' })
  @IsString({ message: 'deliveryAddress.postalCode is required for delivery' })
  @MinLength(3, { message: 'deliveryAddress.postalCode is required for delivery' })
  @MaxLength(20)
  postalCode!: string;

  @ApiPropertyOptional({ example: 'Leave at the front desk' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class QuoteOrderDto {
  @ApiProperty({ enum: ['PICKUP', 'DELIVERY'], example: 'DELIVERY' })
  @IsEnum(['PICKUP', 'DELIVERY'], { message: 'type must be PICKUP or DELIVERY' })
  type!: 'PICKUP' | 'DELIVERY';

  @ApiProperty({
    type: [OrderLineDto],
    example: [{ menuItemId: 'clx1a2b3c0000abcd1234efgh', quantity: 2, modifierOptionIds: ['clx1a2b3c0002abcd1234efgh'], note: 'No peanuts — allergy' }],
  })
  @IsArray({ message: 'items must be a list' })
  @ArrayMinSize(1, { message: 'items must contain at least one dish' })
  @ArrayMaxSize(50, { message: 'items must contain at most 50 lines' })
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  items!: OrderLineDto[];

  @ApiPropertyOptional({ example: 'WELCOME10' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  promoCode?: string;

  @ApiPropertyOptional({ example: 'EO-GIFT-EXAMPLE-1234', description: 'Gift-card redemption code (secret shown at purchase)' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  giftCardCode?: string;

  @ApiPropertyOptional({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Account id; loyalty redemption also requires a Bearer token for this account' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  userId?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 500, description: 'Points the guest wants to redeem' })
  @IsOptional()
  @IsInt({ message: 'pointsToRedeem must be a whole number' })
  @Min(0, { message: 'pointsToRedeem cannot be negative' })
  @Max(1_000_000, { message: 'pointsToRedeem must be at most 1,000,000' })
  pointsToRedeem?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1500, description: 'Tip in cents ($15.00); none pre-selected by design' })
  @IsOptional()
  @IsInt({ message: 'tipCents must be a whole number of cents' })
  @Min(0, { message: 'tipCents must be at least $0.00' })
  @Max(100_000, { message: 'tipCents must be at most $1,000.00' })
  tipCents?: number;

  @ApiPropertyOptional({ example: 'flagship', description: 'Location slug (defaults to the flagship location)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationSlug?: string;

  @ApiPropertyOptional({ format: 'date-time', example: '2026-12-19T19:00:00-05:00', description: 'ISO 8601 timestamp with timezone offset for a scheduled order; menu availability is checked at this time' })
  @IsOptional()
  @IsISO8601({}, { message: 'scheduledFor must be an ISO 8601 timestamp' })
  scheduledFor?: string;
}

export class CreateOrderDto extends QuoteOrderDto {
  @ApiProperty({ example: 'Alex Morgan' })
  @IsString({ message: 'guestName is required' })
  @MinLength(1, { message: 'guestName is required' })
  @MaxLength(120)
  guestName!: string;

  @ApiProperty({ example: '+1 (212) 555-0123' })
  @IsString({ message: 'guestPhone must contain 10 to 15 digits' })
  @MaxLength(32, { message: 'guestPhone must contain 10 to 15 digits' })
  guestPhone!: string;

  @ApiPropertyOptional({ format: 'email', example: 'alex@example.com', description: 'Optional' })
  @IsOptional()
  @IsEmail({}, { message: 'guestEmail must be a valid email address' })
  @MaxLength(254)
  guestEmail?: string;

  @ApiProperty({
    enum: ['CARD', 'PAY_AT_PICKUP'],
    example: 'CARD',
    description: 'CARD returns a Stripe payment intent; PAY_AT_PICKUP is pickup-only',
  })
  @IsEnum(['CARD', 'PAY_AT_PICKUP'], { message: 'paymentMethod must be CARD or PAY_AT_PICKUP' })
  paymentMethod!: 'CARD' | 'PAY_AT_PICKUP';

  @ApiPropertyOptional({
    type: DeliveryAddressDto,
    description: 'Required for DELIVERY, must be omitted for PICKUP',
    example: { line1: '128 Grove Street', line2: 'Apt 4B', city: 'New York', state: 'NY', postalCode: '10014', note: 'Leave at the front desk' },
  })
  @IsOptional()
  @IsObject({ message: 'deliveryAddress must be an object' })
  @ValidateNested()
  @Type(() => DeliveryAddressDto)
  deliveryAddress?: DeliveryAddressDto;

  @ApiPropertyOptional({ example: 'Peanut allergy' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  allergyNote?: string;

  @ApiPropertyOptional({ example: 'Please ring the bell on arrival.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'customerNote must be at most 1,000 characters' })
  customerNote?: string;
}

export class VerifyOrderDto {
  @ApiProperty({ example: '+12125550123' })
  @IsString({ message: 'phone must contain 10 to 15 digits' })
  @MaxLength(32)
  phone!: string;
}

export class CancelOrderDto extends VerifyOrderDto {
  @ApiPropertyOptional({ example: 'Ordered by mistake.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class OrderListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    enum: ['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED'],
  })
  @IsOptional()
  @IsEnum(
    ['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED'],
    { message: 'status is not a valid order status' },
  )
  status?: string;

  @ApiPropertyOptional({ enum: ['PICKUP', 'DELIVERY'] })
  @IsOptional()
  @IsEnum(['PICKUP', 'DELIVERY'], { message: 'type must be PICKUP or DELIVERY' })
  type?: string;
}

export class OrderStatusDto {
  @ApiProperty({ example: 'PREPARING',
    enum: ['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED'],
  })
  @IsEnum(
    ['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED'],
    { message: 'status is not a valid order status' },
  )
  status!: string;

  @ApiPropertyOptional({ example: 'Moved to the kitchen after the guest confirmed by phone.', description: 'Required when cancelling' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 5, maximum: 120, example: 25, description: 'Prep minutes quoted on accept (5–120)' })
  @IsOptional()
  @IsInt({ message: 'prepMinutes must be a whole number' })
  @Min(5, { message: 'prepMinutes must be at least 5' })
  @Max(120, { message: 'prepMinutes must be at most 120' })
  prepMinutes?: number;

  @ApiPropertyOptional({ example: 'Sam Carter', description: 'Driver name when sending out for delivery' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  driverName?: string;
}

/**
 * Order response DTOs (round 22B) — OpenAPI documentation of the exact
 * shapes returned by orders-checkout.commands.ts (quote/create/retry)
 * and OrdersPricingPresenter.serialize (create + guest track).
 * Documentation only. Enum values mirror prisma/schema.prisma
 * (OrderType / OrderStatus / PromoType); PaymentStatus values are
 * reused from payments.dto.ts.
 */
export const ORDER_TYPE_VALUES = ['PICKUP', 'DELIVERY'] as const;
export const ORDER_STATUS_VALUES = [
  'NEW', 'ACCEPTED', 'PREPARING', 'READY',
  'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED',
] as const;
export const PROMO_TYPE_VALUES = ['PERCENT', 'FIXED_AMOUNT', 'FREE_DELIVERY'] as const;

/** Modifier snapshot on a placed order item (serialize shape). */
export class OrderItemModifierResponseDto {
  @ApiProperty({ type: 'string', nullable: true, description: 'Null if the option row was later deleted' })
  modifierOptionId!: string | null;
  @ApiProperty({ example: 'Cooking preference' }) group!: string;
  @ApiProperty({ example: 'Medium rare' }) option!: string;
  @ApiProperty({ type: 'integer', example: 0 }) priceDeltaCents!: number;
}

export class OrderItemResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ type: 'string', nullable: true }) menuItemId!: string | null;
  @ApiProperty({ example: 'Wood-fired ribeye (Large)', description: 'Name snapshot at order time (variant folded in)' }) name!: string;
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;
  @ApiProperty({ type: 'integer', example: 4200 }) unitPriceCents!: number;
  @ApiProperty({ type: 'integer', example: 8400 }) lineTotalCents!: number;
  @ApiProperty({ type: 'string', nullable: true }) note!: string | null;
  @ApiProperty({ type: [OrderItemModifierResponseDto] }) modifiers!: OrderItemModifierResponseDto[];
}

/**
 * Guest order view (serialize with admin=false): phone/email masked,
 * pickupCode only once visible for the status. Same shape is the
 * track response and the base of the create response.
 */
export class OrderResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'EO-ORD-1001-X7K2', description: 'Human reference; with the phone it keys guest tracking' }) code!: string;
  @ApiProperty({ enum: ORDER_TYPE_VALUES, example: 'PICKUP' }) type!: (typeof ORDER_TYPE_VALUES)[number];
  @ApiProperty({ enum: ORDER_STATUS_VALUES, example: 'NEW' }) status!: (typeof ORDER_STATUS_VALUES)[number];
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PENDING' }) paymentStatus!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({
    type: 'string', nullable: true, example: null,
    description: 'Open string flag set by refund flows (e.g. REFUND_PENDING, REFUND_FAILED, a PaymentStatus value); not a Prisma enum',
  })
  refundStatus!: string | null;
  @ApiProperty({ example: 'Jordan Lee' }) guestName!: string;
  @ApiProperty({ example: '••• ••• 0123', description: 'Masked in guest-facing payloads' }) guestPhone!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Masked in guest-facing payloads; null when not given' }) guestEmail!: string | null;
  @ApiProperty({ type: [OrderItemResponseDto] }) items!: OrderItemResponseDto[];
  @ApiProperty({ type: 'integer', example: 8400 }) subtotalCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) discountCents!: number;
  @ApiProperty({ type: 'integer', example: 8875, description: 'Tax rate snapshot in milli-percent (8875 = 8.875%)' }) taxRateMilliPercent!: number;
  @ApiProperty({ type: 'integer', example: 746 }) taxCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) deliveryFeeCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) tipCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) giftCardAppliedCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) pointsRedeemed!: number;
  @ApiProperty({ type: 'integer', example: 0 }) pointsValueCents!: number;
  @ApiProperty({ type: 'integer', example: 9146, description: 'Amount still to pay by card / at pickup' }) totalCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) loyaltyPointsEarned!: number;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Null = ASAP' }) scheduledFor!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) promisedAt!: string | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 25 }) prepMinutes!: number | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Null until the order status makes it guest-visible' }) pickupCode!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) driverName!: string | null;
  @ApiProperty({ type: DeliveryAddressDto, nullable: true, description: 'As submitted at checkout; null for pickup' }) deliveryAddress!: DeliveryAddressDto | null;
  @ApiProperty({ type: 'string', nullable: true }) allergyNote!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) customerNote!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) cancelReason!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) placedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) acceptedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) readyAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) completedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) cancelledAt!: string | null;
  @ApiProperty({ type: 'integer', example: 1 }) version!: number;
}

/**
 * data of POST /public/orders: the guest order view plus the card
 * intent. payment is the FULL PaymentIntentResponseDto shape, or
 * null for pay-at-pickup / zero-total / intent creation failure
 * (then paymentError explains and paymentStatus is FAILED).
 */
export class CreateOrderResponseDto extends OrderResponseDto {
  @ApiProperty({ type: PaymentIntentResponseDto, nullable: true })
  payment!: PaymentIntentResponseDto | null;
  @ApiProperty({ type: 'string', nullable: true, example: null })
  paymentError!: string | null;
}

/** data of POST /public/orders/:code/payment-intent (retry). */
export class OrderPaymentIntentResponseDto {
  @ApiProperty({ example: 'EO-ORD-1001-X7K2' }) code!: string;
  @ApiProperty({ type: PaymentIntentResponseDto }) payment!: PaymentIntentResponseDto;
}

/** Modifier on a quote line — note groupName/optionName keys, unlike the placed-order snapshot. */
export class QuoteOrderModifierResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) modifierOptionId!: string;
  @ApiProperty({ example: 'Cooking preference' }) groupName!: string;
  @ApiProperty({ example: 'Medium rare' }) optionName!: string;
  @ApiProperty({ type: 'integer', example: 0 }) priceDeltaCents!: number;
}

export class QuoteOrderItemResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) menuItemId!: string;
  @ApiProperty({ example: 'Wood-fired ribeye (Large)' }) name!: string;
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;
  @ApiProperty({ type: 'integer', example: 4200 }) unitPriceCents!: number;
  @ApiProperty({ type: 'integer', example: 8400 }) lineTotalCents!: number;
  @ApiProperty({ type: [QuoteOrderModifierResponseDto] }) modifiers!: QuoteOrderModifierResponseDto[];
}

export class QuotePromoResponseDto {
  @ApiProperty({ example: 'WELCOME10' }) code!: string;
  @ApiProperty({ enum: PROMO_TYPE_VALUES, example: 'PERCENT' }) type!: (typeof PROMO_TYPE_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 840 }) discountCents!: number;
}

export class QuoteGiftCardResponseDto {
  @ApiProperty({ example: 'X7K2' }) codeLast4!: string;
  @ApiProperty({ type: 'integer', example: 5000 }) balanceCents!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) appliedCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) remainingBalanceCents!: number;
}

export class QuoteLoyaltyResponseDto {
  @ApiProperty({ type: 'integer', example: 1200 }) pointsBalance!: number;
  @ApiProperty({ type: 'integer', example: 500 }) pointsRedeemed!: number;
  @ApiProperty({ type: 'integer', example: 2500 }) pointsValueCents!: number;
  @ApiProperty({ type: 'integer', example: 700 }) pointsRemaining!: number;
  @ApiProperty({ type: 'integer', example: 500, description: 'Points per redemption block' }) redeemPoints!: number;
  @ApiProperty({ type: 'integer', example: 2500, description: 'Value per redemption block, in cents' }) redeemValueCents!: number;
}

export class QuoteDeliveryResponseDto {
  @ApiProperty({ type: 'integer', example: 495 }) feeCents!: number;
  @ApiProperty({ type: 'integer', example: 2000 }) minimumCents!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: 7500 }) freeDeliveryThresholdCents!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Null for pickup' }) etaMinutes!: number | null;
}

/**
 * data of POST /public/orders/quote: priced lines + the full
 * PricingBreakdown spread flat, then promo/giftCard/loyalty blocks.
 * promoNotApplied is present ONLY when a submitted promo granted
 * nothing (key absent otherwise).
 */
export class QuoteOrderResponseDto {
  @ApiProperty({ enum: ORDER_TYPE_VALUES, example: 'PICKUP' }) type!: (typeof ORDER_TYPE_VALUES)[number];
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ type: [QuoteOrderItemResponseDto] }) items!: QuoteOrderItemResponseDto[];
  @ApiProperty({ type: 'integer', example: 8400 }) subtotalCents!: number;
  @ApiProperty({ type: 'integer', example: 840 }) discountCents!: number;
  @ApiProperty({ example: true }) promoApplied!: boolean;
  @ApiProperty({ example: false }) freeDeliveryApplied!: boolean;
  @ApiProperty({ type: 'integer', example: 8875, description: 'Milli-percent (8875 = 8.875%)' }) taxRateMilliPercent!: number;
  @ApiProperty({ type: 'integer', example: 671 }) taxCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) deliveryFeeCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) tipCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) giftCardAppliedCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) pointsRedeemed!: number;
  @ApiProperty({ type: 'integer', example: 0 }) pointsValueCents!: number;
  @ApiProperty({ type: 'integer', example: 8231, description: 'Amount still to pay by card / at pickup' }) totalCents!: number;
  @ApiProperty({ type: 'integer', example: 7560, description: 'Excludes tax, tip, delivery and gift redemption' }) commissionableBaseCents!: number;
  @ApiProperty({ type: QuotePromoResponseDto, nullable: true }) promo!: QuotePromoResponseDto | null;
  @ApiProperty({ type: QuoteGiftCardResponseDto, nullable: true }) giftCard!: QuoteGiftCardResponseDto | null;
  @ApiProperty({ type: QuoteLoyaltyResponseDto, nullable: true, description: 'Null for guests / no loyalty account' }) loyalty!: QuoteLoyaltyResponseDto | null;
  @ApiProperty({ type: 'integer', example: 75 }) pointsEarnedOnCompletion!: number;
  @ApiProperty({ type: QuoteDeliveryResponseDto }) delivery!: QuoteDeliveryResponseDto;
  @ApiPropertyOptional({ example: 'That promo code gives no discount on this order; it was not used.', description: 'Present only when a submitted promo was not applied' })
  promoNotApplied?: string;
  @ApiProperty({
    type: [String],
    enum: ['promo', 'tax', 'delivery+tip', 'gift-card', 'loyalty-points'],
    example: ['promo', 'tax', 'delivery+tip', 'gift-card', 'loyalty-points'],
  })
  stackingOrder!: string[];
}

/**
 * Admin order response DTOs (round 24A) — OpenAPI documentation of
 * OrdersQueries.list/getAdmin and OrdersLifecycleCommands.changeStatus
 * (incl. the CANCELLED branch and the dedicated admin-cancel route,
 * which both run cancelOrder). Documentation only.
 * Admin rows are serialize(order, admin=true): identical fields to
 * the guest OrderResponseDto, but guestPhone/guestEmail are unmasked
 * and pickupCode is always the stored value. Enum values mirror
 * prisma/schema.prisma (PaymentProvider / RefundStatus);
 * PaymentPurpose/PaymentStatus are reused from payments.dto.ts.
 */
export const ORDER_PAYMENT_PROVIDER_VALUES = [
  'STRIPE', 'CASH', 'CARD_AT_COUNTER', 'GIFT_CARD', 'LOYALTY_POINTS', 'STUB_DEMO',
] as const;
export const ORDER_REFUND_STATUS_VALUES = [
  'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED',
] as const;

/** Admin order view (serialize with admin=true; PII unmasked). */
export class AdminOrderResponseDto extends OrderResponseDto {
  @ApiProperty({ example: '+12125550123', description: 'Unmasked in admin payloads' })
  declare guestPhone: string;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'jordan@example.com', description: 'Unmasked in admin payloads; null when not given' })
  declare guestEmail: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Stored pickup code, always shown to admin; null until generated (READY pickup)' })
  declare pickupCode: string | null;
}

/**
 * statusCounts facet of GET /admin/orders: every OrderStatus key is
 * always present (zero-filled), scoped to the type/search filters
 * but NOT the status filter.
 */
export class OrderStatusCountsDto {
  @ApiProperty({ type: 'integer', example: 3 }) NEW!: number;
  @ApiProperty({ type: 'integer', example: 2 }) ACCEPTED!: number;
  @ApiProperty({ type: 'integer', example: 1 }) PREPARING!: number;
  @ApiProperty({ type: 'integer', example: 1 }) READY!: number;
  @ApiProperty({ type: 'integer', example: 0 }) OUT_FOR_DELIVERY!: number;
  @ApiProperty({ type: 'integer', example: 12 }) DELIVERED!: number;
  @ApiProperty({ type: 'integer', example: 9 }) COLLECTED!: number;
  @ApiProperty({ type: 'integer', example: 1 }) CANCELLED!: number;
}

/** data of GET /admin/orders. */
export class AdminOrderListResponseDto {
  @ApiProperty({ type: [AdminOrderResponseDto] }) items!: AdminOrderResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: OrderStatusCountsDto }) statusCounts!: OrderStatusCountsDto;
}

/** Refund row inside an admin payment (presentRefund: idempotencyKey stripped). */
export class AdminOrderPaymentRefundDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) paymentId!: string;
  @ApiProperty({ type: 'string', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: 'integer', example: 9146 }) amountCents!: number;
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ enum: ORDER_REFUND_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof ORDER_REFUND_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true }) reason!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider refund reference; null while pending/stub' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Staff user who requested it; null for guest/system refunds' }) requestedById!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
}

/**
 * Payment row on the admin order detail (presentPayment: full Payment
 * row minus providerMeta; attempts are not loaded on this route, so
 * there is no attempts key).
 */
export class AdminOrderPaymentDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ enum: PAYMENT_PURPOSE_VALUES, example: 'ORDER' }) purpose!: (typeof PAYMENT_PURPOSE_VALUES)[number];
  @ApiProperty({ enum: ORDER_PAYMENT_PROVIDER_VALUES, example: 'STRIPE' }) provider!: (typeof ORDER_PAYMENT_PROVIDER_VALUES)[number];
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PAID' }) status!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 9146 }) amountCents!: number;
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider reference (Stripe PaymentIntent id); null before intent creation' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) reservationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) giftCardId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) eventBookingId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) enquiryId!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: [AdminOrderPaymentRefundDto] }) refunds!: AdminOrderPaymentRefundDto[];
}

/** data of GET /admin/orders/:id. */
export class AdminOrderDetailResponseDto extends AdminOrderResponseDto {
  @ApiProperty({ type: [AdminOrderPaymentDto] }) payments!: AdminOrderPaymentDto[];
}

/** One refund attempted inline by a cancel (PaymentsService.refund result). */
export class OrderRefundResultDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) refundId!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) paymentId!: string;
  @ApiProperty({ type: 'integer', example: 9146 }) amountCents!: number;
  @ApiProperty({ enum: ORDER_REFUND_STATUS_VALUES, example: 'SUCCEEDED' }) status!: (typeof ORDER_REFUND_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider refund reference; null while pending/stub' }) providerRef!: string | null;
  @ApiProperty({ example: false, description: 'True = no Stripe key configured, demo only' }) stub!: boolean;
  @ApiPropertyOptional({ description: 'Present only when the refund carries a note (e.g. stub mode, idempotent replay)' }) note?: string;
}

/**
 * data of POST /admin/orders/:id/status. Non-cancel transitions
 * return the plain admin order view; a CANCELLED transition runs the
 * cancel path and additionally carries refunds (key absent otherwise).
 */
export class AdminOrderStatusResponseDto extends AdminOrderResponseDto {
  @ApiPropertyOptional({ type: [OrderRefundResultDto], description: 'Present only on a CANCELLED transition: card refunds attempted inline (empty when nothing was captured or every refund failed)' })
  refunds?: OrderRefundResultDto[];
  @ApiPropertyOptional({ example: false, description: 'CANCELLED only (round 44C): true when a refund slice failed or is still pending at the provider' })
  refundPending?: boolean;
}

/**
 * data of POST /admin/orders/:id/cancel: admin order view plus the
 * card refunds attempted inline (always present, possibly empty).
 */
export class AdminCancelOrderResponseDto extends AdminOrderResponseDto {
  @ApiProperty({ type: [OrderRefundResultDto] }) refunds!: OrderRefundResultDto[];
  @ApiProperty({ example: false, description: 'True when a refund slice failed or is still pending at the provider (round 44C)' })
  refundPending!: boolean;
}

/**
 * Guest cancel + reorder response DTOs (round 25A) — OpenAPI
 * documentation of OrdersLifecycleCommands.cancelByCode (shared
 * cancelOrder with admin=false) and OrdersQueries.reorder.
 * Documentation only.
 */

/**
 * data of POST /public/orders/:code/cancel: the guest order view
 * (status CANCELLED, phone/email masked) plus the card refunds
 * attempted inline (always present, possibly empty).
 */
export class GuestCancelOrderResponseDto extends OrderResponseDto {
  @ApiProperty({ type: [OrderRefundResultDto], description: 'Card refunds attempted inline (empty when nothing was captured or every refund failed)' })
  refunds!: OrderRefundResultDto[];
  @ApiProperty({ example: false, description: 'True when a refund slice failed or is still pending at the provider (round 44C)' })
  refundPending!: boolean;
}

/** One line of a reorder cart, repriced against today's menu. */
export class ReorderItemResponseDto {
  @ApiProperty({ type: 'string', nullable: true, description: 'Null when the original line has no menu item (deleted since)' })
  menuItemId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Recovered from the name snapshot; null when the dish has no variants or the ordered variant is gone' })
  variantId!: string | null;
  @ApiProperty({ example: 'Wood-fired ribeye (Large)', description: 'Name snapshot at order time (variant folded in)' })
  name!: string;
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;
  @ApiProperty({ type: [String], description: 'Modifier option ids from the original line, still-existing or not' })
  modifierOptionIds!: string[];
  @ApiProperty({ type: 'string', nullable: true }) note!: string | null;
  @ApiProperty({ type: 'integer', example: 4200, description: 'Unit price when originally ordered' })
  priceAtOrderCents!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: 4500, description: "Today's base price; null when the dish is gone" })
  currentBasePriceCents!: number | null;
  @ApiProperty({ example: true, description: 'False when the dish is deleted/not LIVE, the variant is gone, or a modifier option is unavailable' })
  available!: boolean;
  @ApiProperty({ type: 'string', nullable: true, example: null, description: 'Why the line cannot be reordered as-is; null when available' })
  unavailableReason!: string | null;
}

/** data of POST /public/orders/:code/reorder (cart data, no order is placed). */
export class ReorderOrderResponseDto {
  @ApiProperty({ example: 'EO-ORD-1001-X7K2', description: 'Code of the order being reordered' })
  originalCode!: string;
  @ApiProperty({ enum: ORDER_TYPE_VALUES, example: 'PICKUP', description: 'Fulfilment type of the original order' })
  type!: (typeof ORDER_TYPE_VALUES)[number];
  @ApiProperty({ type: [ReorderItemResponseDto] }) items!: ReorderItemResponseDto[];
}
