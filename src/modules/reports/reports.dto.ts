import { ApiProperty } from '@nestjs/swagger';
import {
  CommissionSavedEstimateDto,
  PAYMENT_PURPOSE_VALUES,
  PAYMENT_STATUS_VALUES,
  RESERVATION_STATUS_VALUES,
  ResolvedRangeDto,
} from '../dashboard/dashboard.dto';

/**
 * Reports response DTOs (round 23B) — OpenAPI documentation of the
 * exact objects ReportsService returns for the five admin reports.
 * Documentation only; nothing here runs at request time.
 *
 * Every report endpoint requires reports.read, so no field is
 * stripped per-caller here — except top-spender emails in the
 * customers report, which are null (present but masked) without
 * customers.read. Facet arrays (byStatus/bySource/byPurpose/...)
 * come from groupBy: only combinations present in the range appear,
 * they are not zero-filled. Daily series likewise contain only days
 * that have rows.
 *
 * Enum values mirror prisma/schema.prisma; spelled out instead of
 * imported so the DTO file stays free of a Prisma-client dependency,
 * matching auth-response.dto.ts style.
 */

export const RESERVATION_SOURCE_VALUES = [
  'DIRECT_WEB', 'PHONE', 'GOOGLE', 'WALK_IN', 'ADMIN',
] as const;

export const GIFT_CARD_STATUS_VALUES = [
  'ACTIVE', 'PARTIALLY_REDEEMED', 'FULLY_REDEEMED', 'DISABLED',
] as const;

export const PAYMENT_PROVIDER_VALUES = [
  'STRIPE', 'CASH', 'CARD_AT_COUNTER', 'GIFT_CARD', 'LOYALTY_POINTS',
  'STUB_DEMO',
] as const;

export const REFUND_STATUS_VALUES = [
  'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED',
] as const;

// ------------------------------------------------------------- revenue

/** Recognized-order money totals for the period. */
export class RevenueReportTotalsDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 29, description: 'Recognized (paid/completed) orders placed in range' })
  orders!: number;

  @ApiProperty({ type: 'integer', example: 86400 })
  merchandiseSubtotalCents!: number;

  @ApiProperty({ type: 'integer', example: 1200 })
  discountsCents!: number;

  @ApiProperty({ type: 'integer', example: 7110, description: 'Pass-through, not restaurant revenue' })
  taxCollectedCents!: number;

  @ApiProperty({ type: 'integer', example: 5400, description: 'Pass-through, not restaurant revenue' })
  tipsCents!: number;

  @ApiProperty({ type: 'integer', example: 4800 })
  deliveryFeesCents!: number;

  @ApiProperty({ type: 'integer', example: 2500 })
  giftCardRedeemedCents!: number;

  @ApiProperty({ type: 'integer', example: 300 })
  loyaltyPointsValueCents!: number;

  @ApiProperty({ type: 'integer', example: 100710 })
  totalChargedCents!: number;

  @ApiProperty({ type: 'integer', example: 4200, description: 'Succeeded refunds belonging to recognized orders placed in this period' })
  refundsCents!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 1 })
  refundsCount!: number;

  @ApiProperty({ example: 'refunds belonging to recognized orders placed in this period' })
  refundsScope!: string;

  @ApiProperty({ type: 'integer', example: 4200, description: 'Cash line: refunds actually issued in the period, whatever order they belong to' })
  refundsIssuedInPeriodCents!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 1 })
  refundsIssuedInPeriodCount!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 96510, description: 'totalChargedCents - refundsCents, floored at 0' })
  netAfterRefundsCents!: number;

  @ApiProperty({ example: 'recognized orders only: paid/refunded or delivered/collected, never unpaid or cancelled' })
  scope!: string;

  @ApiProperty({ type: 'integer', example: 85200, description: 'Base the commission-saved estimate is computed from' })
  commissionableBaseCents!: number;
}

/** Recognized orders for one direct channel (order type). */
export class RevenueReportChannelDto {
  @ApiProperty({
    enum: ['direct-pickup', 'direct-delivery'],
    example: 'direct-pickup',
    description: 'PICKUP orders are direct-pickup, DELIVERY orders direct-delivery',
  })
  channel!: 'direct-pickup' | 'direct-delivery';

  @ApiProperty({ type: 'integer', minimum: 0, example: 17 })
  orders!: number;

  @ApiProperty({ type: 'integer', example: 51200 })
  totalCents!: number;

  @ApiProperty({ type: 'integer', example: 44800 })
  subtotalCents!: number;
}

/** One local day with recognized orders (quiet days are absent). */
export class RevenueReportDayDto {
  @ApiProperty({ format: 'date', example: '2026-12-18', description: 'Local date in the restaurant timezone' })
  day!: string;

  @ApiProperty({ type: 'integer', minimum: 0, example: 29 })
  orders!: number;

  @ApiProperty({ type: 'integer', example: 86400 })
  subtotalCents!: number;

  @ApiProperty({ type: 'integer', example: 7110 })
  taxCents!: number;

  @ApiProperty({ type: 'integer', example: 5400 })
  tipsCents!: number;

  @ApiProperty({ type: 'integer', example: 100710 })
  totalCents!: number;

  @ApiProperty({ type: 'integer', example: 85200 })
  commissionableBaseCents!: number;
}

/** data of GET /admin/reports/revenue. */
export class RevenueReportResponseDto {
  @ApiProperty({ type: ResolvedRangeDto })
  range!: ResolvedRangeDto;

  @ApiProperty({ type: RevenueReportTotalsDto })
  totals!: RevenueReportTotalsDto;

  @ApiProperty({ type: CommissionSavedEstimateDto })
  commissionSavedEstimate!: CommissionSavedEstimateDto;

  @ApiProperty({
    type: [RevenueReportChannelDto],
    description: 'Only channels with recognized orders in range appear',
  })
  byChannel!: RevenueReportChannelDto[];

  @ApiProperty({
    type: [RevenueReportDayDto],
    description: 'Ascending by local day; days with no recognized orders are absent, not zero-filled',
  })
  daily!: RevenueReportDayDto[];

  @ApiProperty({ example: false, description: 'True when there are no recognized orders in the period' })
  empty!: boolean;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: null,
    description: 'Explanation shown when empty is true; null otherwise',
  })
  emptyMessage!: string | null;
}

// -------------------------------------------------------- reservations

export class ReservationsReportStatusFacetDto {
  @ApiProperty({ enum: RESERVATION_STATUS_VALUES, example: 'COMPLETED' })
  status!: (typeof RESERVATION_STATUS_VALUES)[number];

  @ApiProperty({ type: 'integer', minimum: 0, example: 14 })
  count!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 38, description: 'Sum of party sizes for this status' })
  covers!: number;
}

export class ReservationsReportSourceFacetDto {
  @ApiProperty({ enum: RESERVATION_SOURCE_VALUES, example: 'DIRECT_WEB' })
  source!: (typeof RESERVATION_SOURCE_VALUES)[number];

  @ApiProperty({ type: 'integer', minimum: 0, example: 16 })
  count!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 44 })
  covers!: number;
}

/** One local day with reservations starting (quiet days are absent). */
export class ReservationsReportDayDto {
  @ApiProperty({ format: 'date', example: '2026-12-18', description: 'Local date in the restaurant timezone' })
  day!: string;

  @ApiProperty({ type: 'integer', minimum: 0, example: 21 })
  reservations!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 61, description: 'All statuses, including cancelled/no-show' })
  covers!: number;
}

/** data of GET /admin/reports/reservations. */
export class ReservationsReportResponseDto {
  @ApiProperty({ type: ResolvedRangeDto })
  range!: ResolvedRangeDto;

  @ApiProperty({ example: 'reservations starting in range (startsAt); covers include cancelled/no-show in byStatus, totalCovers is all statuses' })
  scope!: string;

  @ApiProperty({ type: 'integer', minimum: 0, example: 21 })
  totalReservations!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 61, description: 'All statuses, including cancelled/no-show' })
  totalCovers!: number;

  @ApiProperty({
    type: 'number',
    nullable: true,
    example: 6.7,
    description: 'NO_SHOW / (COMPLETED + NO_SHOW) as a percent rounded to 0.1; null when both are 0',
  })
  noShowRatePercent!: number | null;

  @ApiProperty({
    type: [ReservationsReportStatusFacetDto],
    description: 'Only statuses present in range appear',
  })
  byStatus!: ReservationsReportStatusFacetDto[];

  @ApiProperty({
    type: [ReservationsReportSourceFacetDto],
    description: 'Only sources present in range appear',
  })
  bySource!: ReservationsReportSourceFacetDto[];

  @ApiProperty({
    type: [ReservationsReportDayDto],
    description: 'Ascending by local day; days with no reservations starting are absent, not zero-filled',
  })
  daily!: ReservationsReportDayDto[];
}

// ---------------------------------------------------------- gift cards

/** Current (all-time) gift-card count/balance for one status. */
export class GiftCardsReportStatusFacetDto {
  @ApiProperty({ enum: GIFT_CARD_STATUS_VALUES, example: 'ACTIVE' })
  status!: (typeof GIFT_CARD_STATUS_VALUES)[number];

  @ApiProperty({ type: 'integer', minimum: 0, example: 9 })
  count!: number;

  @ApiProperty({ type: 'integer', example: 34000, description: 'Current remaining balance sum' })
  balanceCents!: number;

  @ApiProperty({ type: 'integer', example: 45000, description: 'Original issued amount sum' })
  initialAmountCents!: number;
}

/** data of GET /admin/reports/gift-cards. */
export class GiftCardsReportResponseDto {
  @ApiProperty({ type: ResolvedRangeDto })
  range!: ResolvedRangeDto;

  @ApiProperty({ type: 'integer', minimum: 0, example: 3, description: 'Cards issued in range (ISSUE transactions)' })
  soldCount!: number;

  @ApiProperty({ type: 'integer', example: 15000 })
  soldCents!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 2, description: 'REDEEM transactions in range' })
  redeemedCount!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 2500, description: 'Absolute value of the (signed) redeem transactions' })
  redeemedCents!: number;

  @ApiProperty({ type: 'integer', example: 0, description: 'Signed sum of ADJUSTMENT transactions in range' })
  adjustmentsCents!: number;

  @ApiProperty({ type: 'integer', example: 0, description: 'Signed sum of REFUND transactions in range' })
  refundsCents!: number;

  @ApiProperty({ type: 'integer', example: 42500, description: 'Current ACTIVE/PARTIALLY_REDEEMED balance sum (not range-scoped)' })
  outstandingLiabilityCents!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 11, description: 'Current ACTIVE/PARTIALLY_REDEEMED card count' })
  activeCards!: number;

  @ApiProperty({
    type: [GiftCardsReportStatusFacetDto],
    description: 'Current all-time; only statuses with cards appear',
  })
  byStatus!: GiftCardsReportStatusFacetDto[];

  @ApiProperty({ example: 'sold/redeemed: transactions in range; byStatus/liability: current all-time' })
  scope!: string;

  @ApiProperty({ example: 'Sales are a liability until redeemed; revenue is recognised on redemption.' })
  note!: string;
}

// ------------------------------------------------------------ payments

export class PaymentsReportPurposeFacetDto {
  @ApiProperty({ enum: PAYMENT_PURPOSE_VALUES, example: 'ORDER' })
  purpose!: (typeof PAYMENT_PURPOSE_VALUES)[number];

  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PAID' })
  status!: (typeof PAYMENT_STATUS_VALUES)[number];

  @ApiProperty({ type: 'integer', minimum: 0, example: 29 })
  count!: number;

  @ApiProperty({ type: 'integer', example: 100710 })
  amountCents!: number;
}

export class PaymentsReportProviderFacetDto {
  @ApiProperty({ enum: PAYMENT_PROVIDER_VALUES, example: 'STRIPE' })
  provider!: (typeof PAYMENT_PROVIDER_VALUES)[number];

  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PAID' })
  status!: (typeof PAYMENT_STATUS_VALUES)[number];

  @ApiProperty({ type: 'integer', minimum: 0, example: 24 })
  count!: number;

  @ApiProperty({ type: 'integer', example: 88400 })
  amountCents!: number;
}

export class PaymentsReportRefundFacetDto {
  @ApiProperty({ enum: REFUND_STATUS_VALUES, example: 'SUCCEEDED' })
  status!: (typeof REFUND_STATUS_VALUES)[number];

  @ApiProperty({ type: 'integer', minimum: 0, example: 1 })
  count!: number;

  @ApiProperty({ type: 'integer', example: 4200 })
  amountCents!: number;
}

/** data of GET /admin/reports/payments. */
export class PaymentsReportResponseDto {
  @ApiProperty({ type: ResolvedRangeDto })
  range!: ResolvedRangeDto;

  @ApiProperty({ example: 'payment/refund rows created in range, all purposes and statuses' })
  scope!: string;

  @ApiProperty({
    type: [PaymentsReportPurposeFacetDto],
    description: 'Only purpose+status combinations present in range appear',
  })
  byPurpose!: PaymentsReportPurposeFacetDto[];

  @ApiProperty({
    type: [PaymentsReportProviderFacetDto],
    description: 'Only provider+status combinations present in range appear',
  })
  byProvider!: PaymentsReportProviderFacetDto[];

  @ApiProperty({
    type: [PaymentsReportRefundFacetDto],
    description: 'Refund rows created in range; only statuses present appear',
  })
  refunds!: PaymentsReportRefundFacetDto[];
}

// ----------------------------------------------------------- customers

export class CustomersReportLoyaltyDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 132, description: 'Current loyalty accounts of non-anonymized customers' })
  members!: number;

  @ApiProperty({ type: 'integer', example: 18450, description: 'Sum of current points balances' })
  outstandingPoints!: number;

  @ApiProperty({ type: 'integer', example: 96200, description: 'Sum of lifetime points earned' })
  lifetimePoints!: number;
}

export class CustomersReportTopSpenderDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  userId!: string;

  @ApiProperty({ example: 'Alex Morgan', description: 'First + last name (last name omitted when absent)' })
  name!: string;

  @ApiProperty({
    type: 'string',
    format: 'email',
    nullable: true,
    example: 'guest@example.com',
    description: 'Null unless the caller also holds customers.read (masked, not omitted)',
  })
  email!: string | null;

  @ApiProperty({ type: 'integer', minimum: 0, example: 14 })
  visitCount!: number;

  @ApiProperty({ type: 'integer', example: 128400 })
  lifetimeSpendCents!: number;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    example: '2026-12-10T00:30:00.000Z',
    description: 'Null when no visit is recorded',
  })
  lastVisitAt!: string | null;
}

/** data of GET /admin/reports/customers. */
export class CustomersReportResponseDto {
  @ApiProperty({ type: ResolvedRangeDto })
  range!: ResolvedRangeDto;

  @ApiProperty({ example: 'newCustomers: created in range; total/repeat/loyalty/topSpenders: current all-time, anonymized customers excluded' })
  scope!: string;

  @ApiProperty({ type: 'integer', minimum: 0, example: 18, description: 'Customer accounts created in range' })
  newCustomers!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 412, description: 'Current non-anonymized customers' })
  totalCustomers!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 96, description: 'Customers with visitCount >= 2' })
  repeatGuests!: number;

  @ApiProperty({
    type: 'number',
    nullable: true,
    example: 23.3,
    description: 'repeatGuests / totalCustomers as a percent rounded to 0.1; null when there are no customers',
  })
  repeatGuestPercent!: number | null;

  @ApiProperty({ type: CustomersReportLoyaltyDto })
  loyalty!: CustomersReportLoyaltyDto;

  @ApiProperty({
    type: [CustomersReportTopSpenderDto],
    description: 'Top 20 by lifetime spend, descending',
  })
  topSpenders!: CustomersReportTopSpenderDto[];
}
