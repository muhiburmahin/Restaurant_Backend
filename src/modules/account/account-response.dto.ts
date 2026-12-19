import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';
import { PAYMENT_STATUS_VALUES } from '../payments/payments.dto';
import {
  RESERVATION_SOURCE_VALUES,
  RESERVATION_STATUS_VALUES,
  ReservationAreaResponseDto,
  ReservationResponseDto,
  ReservationTableResponseDto,
} from '../reservations/reservations.dto';
import { ORDER_TYPE_VALUES, OrderResponseDto } from '../orders/orders.dto';

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';

export class AccountReservationResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-RES-1001-X7K2', description: 'Human reference code' }) code!: string;
  @ApiProperty({ enum: RESERVATION_STATUS_VALUES, example: 'CONFIRMED' }) status!: (typeof RESERVATION_STATUS_VALUES)[number];
  @ApiProperty({ enum: RESERVATION_SOURCE_VALUES, example: 'DIRECT_WEB' }) source!: (typeof RESERVATION_SOURCE_VALUES)[number];
  @ApiProperty({ example: 'Jordan Lee' }) guestName!: string;
  @ApiProperty({ example: '••• ••• 0123', description: 'Masked' }) guestPhone!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Masked; null when not given' }) guestEmail!: string | null;
  @ApiProperty({ type: 'integer', example: 4 }) partySize!: number;
  @ApiProperty({ format: 'date', example: '2026-12-19', description: 'Local date, YYYY-MM-DD' }) date!: string;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '19:30', description: 'Local slot time, HH:MM' }) time!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) startsAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) endsAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'America/New_York' }) timezone!: string | null;
  @ApiProperty({ type: 'integer', example: 105 }) durationMinutes!: number;
  @ApiProperty({ type: ReservationAreaResponseDto, nullable: true }) area!: ReservationAreaResponseDto | null;
  @ApiProperty({ type: [ReservationTableResponseDto], description: 'Blocking table assignments only' }) tables!: ReservationTableResponseDto[];
  @ApiProperty({ type: 'string', nullable: true }) occasion!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) allergyNote!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) guestNote!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) depositRequiredCents!: number;
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'UNPAID' }) depositStatus!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 15000, description: 'Net deposit actually captured for this booking: captured deposit payments minus succeeded refunds (includes deposit applied to the bill at completion and forfeited deposit). 0 when no deposit was captured or it was fully refunded. Deposit only — the in-person bill total is not recorded, so this is not total spend.' }) depositPaidCents!: number;
  @ApiProperty({ type: 'integer', example: 150, description: 'Loyalty points earned for this booking (EARN_RESERVATION ledger entries; earn basis is the deposit credit applied at completion). 0 until earned — not yet completed, no deposit credit applied, or earn still queued.' }) loyaltyPointsEarned!: number;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Deposit-hold deadline; null when no hold' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) locationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'flagship' }) locationSlug!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Ember & Oak' }) locationName!: string | null;
  @ApiProperty({ example: true, description: 'PENDING/CONFIRMED and not yet started' }) canModify!: boolean;
  @ApiProperty({ example: true, description: 'Same rule as canModify' }) canCancel!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) seatedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) completedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) cancelledAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) cancelReason!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) noShowAt!: string | null;
  @ApiProperty({ type: 'integer', example: 1 }) version!: number;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
}

/** data of GET /account/reservations. */
export class AccountReservationListResponseDto {
  @ApiProperty({ type: [AccountReservationResponseDto] }) items!: AccountReservationResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** One refund attempted inline by a cancel (PaymentsService.refund result). */
export class AccountRefundResultDto {
  @ApiProperty({ example: ID_EXAMPLE }) refundId!: string;
  @ApiProperty({ example: ID_EXAMPLE }) paymentId!: string;
  @ApiProperty({ type: 'integer', example: 4000 }) amountCents!: number;
  @ApiProperty({
    enum: ['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED'],
    example: 'SUCCEEDED',
    description: 'RefundStatus (prisma/schema.prisma)',
  })
  status!: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider refund reference; null while pending/stub' }) providerRef!: string | null;
  @ApiProperty({ example: false, description: 'True = no Stripe key configured, demo only' }) stub!: boolean;
  @ApiPropertyOptional({ description: 'Present only when the refund carries a note (e.g. stub mode)' }) note?: string;
}

export class AccountCancelReservationResponseDto extends ReservationResponseDto {
  @ApiProperty({ type: 'integer', example: 4000 }) depositRefundCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) depositForfeitCents!: number;
  @ApiProperty({ example: false, description: 'True when the refund could not complete inline and is queued' }) depositRefundPending!: boolean;
  @ApiProperty({ example: true, description: 'True when cancelled inside the free-cancellation window' }) freeCancellation!: boolean;
  @ApiProperty({ example: 'Reservation cancelled.' }) message!: string;
  @ApiProperty({ type: [AccountRefundResultDto] }) refunds!: AccountRefundResultDto[];
}

/** Reorder line inside an own-order view (snapshot data, not re-priced). */
export class AccountReorderItemDto {
  @ApiProperty({ type: 'string', nullable: true, description: 'Null if the menu item row was later deleted' }) menuItemId!: string | null;
  @ApiProperty({ example: 'Wood-fired ribeye (Large)', description: 'Name snapshot at order time' }) name!: string;
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;
  @ApiProperty({ type: [String], description: 'Surviving modifier option ids only' }) modifierOptionIds!: string[];
  @ApiProperty({ type: 'string', nullable: true }) note!: string | null;
}

export class AccountOrderResponseDto extends OrderResponseDto {
  @ApiProperty({ example: true, description: 'True only while the order is NEW' }) canCancel!: boolean;
  @ApiProperty({ example: true, description: 'True when the order has at least one item' }) canReorder!: boolean;
  @ApiProperty({ type: [AccountReorderItemDto], description: 'Cart-ready snapshot lines; POST …/reorder re-prices against today\'s menu' }) reorderItems!: AccountReorderItemDto[];
}

/** data of GET /account/orders. */
export class AccountOrderListResponseDto {
  @ApiProperty({ type: [AccountOrderResponseDto] }) items!: AccountOrderResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** One re-priced reorder line (OrdersService.reorder). */
export class AccountReorderLineResponseDto {
  @ApiProperty({ type: 'string', nullable: true }) menuItemId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Recovered by variant name from the snapshot; null when no variant applies or it is gone' }) variantId!: string | null;
  @ApiProperty({ example: 'Wood-fired ribeye (Large)', description: 'Name snapshot at order time' }) name!: string;
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;
  @ApiProperty({ type: [String] }) modifierOptionIds!: string[];
  @ApiProperty({ type: 'string', nullable: true }) note!: string | null;
  @ApiProperty({ type: 'integer', example: 4200, description: 'Unit price when originally ordered' }) priceAtOrderCents!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: 4500, description: 'Current base price; null when the dish no longer exists' }) currentBasePriceCents!: number | null;
  @ApiProperty({ example: true }) available!: boolean;
  @ApiProperty({ type: 'string', nullable: true, example: null, description: 'Why the line cannot be reordered as-is; null when available' }) unavailableReason!: string | null;
}

/** data of POST /account/orders/:id/reorder. */
export class AccountReorderResponseDto {
  @ApiProperty({ example: 'EO-ORD-1001-X7K2' }) originalCode!: string;
  @ApiProperty({ enum: ORDER_TYPE_VALUES, example: 'PICKUP' }) type!: (typeof ORDER_TYPE_VALUES)[number];
  @ApiProperty({ type: [AccountReorderLineResponseDto] }) items!: AccountReorderLineResponseDto[];
}

export class AccountCancelOrderResponseDto extends OrderResponseDto {
  @ApiProperty({ type: [AccountRefundResultDto] }) refunds!: AccountRefundResultDto[];
  @ApiProperty({ example: false, description: 'True when a refund slice failed or is still pending at the provider (round 44C)' })
  refundPending!: boolean;
}
