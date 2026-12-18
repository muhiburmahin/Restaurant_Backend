import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Dashboard response DTOs (round 23B) — OpenAPI documentation of the
 * exact objects DashboardService.summary() / checklist() return.
 * Documentation only; nothing here runs at request time.
 *
 * Financial gating (verified in summary()): without reports.read the
 * revenue, payments, deposits, giftCards, giftCardLiability and
 * commissionSavedEstimate keys are DELETED (not zeroed), as are
 * comparison.totalChargedCents, orders.byType.*.totalCents and
 * timeSeries[].totalChargedCents. Those fields are therefore
 * ApiPropertyOptional with the gating stated in the description;
 * `financialsVisible` tells the client which shape it received.
 *
 * Enum values mirror prisma/schema.prisma; spelled out instead of
 * imported so the DTO file stays free of a Prisma-client dependency,
 * matching auth-response.dto.ts style.
 */

export const RANGE_PRESET_VALUES = [
  'today', 'yesterday', '7d', '30d', '90d', 'month', 'custom',
] as const;

export const RESERVATION_STATUS_VALUES = [
  'PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW',
] as const;

export const ORDER_STATUS_VALUES = [
  'NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY',
  'DELIVERED', 'COLLECTED', 'CANCELLED',
] as const;

export const PAYMENT_PURPOSE_VALUES = [
  'ORDER', 'RESERVATION_DEPOSIT', 'GIFT_CARD_PURCHASE', 'EVENT_TICKET',
  'ENQUIRY_DEPOSIT',
] as const;

export const PAYMENT_STATUS_VALUES = [
  'UNPAID', 'PENDING', 'PAID', 'PAY_AT_PICKUP', 'DEPOSIT_HELD',
  'DEPOSIT_FORFEITED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'FAILED',
] as const;

const FINANCIALS_ONLY =
  'Only present with reports.read; omitted entirely (not zeroed) ' +
  'for dashboard.read-only callers. See financialsVisible.';

const TIMESTAMP_EXAMPLE = '2026-12-18T05:00:00.000Z';

/**
 * Resolved date-range echo shared by the dashboard summary and every
 * report (reports/date-range.ts resolveRange + rangeEcho).
 */
export class ResolvedRangeDto {
  @ApiProperty({ enum: RANGE_PRESET_VALUES, example: 'today' })
  preset!: (typeof RANGE_PRESET_VALUES)[number];

  @ApiProperty({ example: 'America/New_York', description: 'Restaurant timezone the local dates are in' })
  timezone!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE, description: 'Inclusive range start instant (UTC)' })
  from!: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-19T05:00:00.000Z', description: 'Exclusive range end instant (UTC)' })
  toExclusive!: string;

  @ApiProperty({ format: 'date', example: '2026-12-18', description: 'First local date in range (YYYY-MM-DD)' })
  localFrom!: string;

  @ApiProperty({ format: 'date', example: '2026-12-19', description: 'Local date after the range ends (exclusive, YYYY-MM-DD)' })
  localToExclusive!: string;
}

/** Count + covers for one reservation status. */
export class DashboardStatusCoversDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 12 })
  count!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 34, description: 'Sum of party sizes' })
  covers!: number;
}

/**
 * Reservation counts by status. Only statuses actually present in the
 * range appear as keys (groupBy result, not zero-filled).
 */
export class DashboardReservationsByStatusDto {
  @ApiPropertyOptional({ type: DashboardStatusCoversDto })
  PENDING?: DashboardStatusCoversDto;

  @ApiPropertyOptional({ type: DashboardStatusCoversDto })
  CONFIRMED?: DashboardStatusCoversDto;

  @ApiPropertyOptional({ type: DashboardStatusCoversDto })
  SEATED?: DashboardStatusCoversDto;

  @ApiPropertyOptional({ type: DashboardStatusCoversDto })
  COMPLETED?: DashboardStatusCoversDto;

  @ApiPropertyOptional({ type: DashboardStatusCoversDto })
  CANCELLED?: DashboardStatusCoversDto;

  @ApiPropertyOptional({ type: DashboardStatusCoversDto })
  NO_SHOW?: DashboardStatusCoversDto;
}

export class DashboardReservationsDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 21, description: 'Reservations starting in range, all statuses' })
  total!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 58, description: 'Covers for CONFIRMED/SEATED/COMPLETED only' })
  coversBooked!: number;

  @ApiProperty({
    type: DashboardReservationsByStatusDto,
    description: 'Keyed by ReservationStatus; a missing key means none in range',
  })
  byStatus!: DashboardReservationsByStatusDto;
}

/**
 * Order counts by status. Only statuses actually present in the range
 * appear as keys (groupBy result, not zero-filled).
 */
export class DashboardOrdersByStatusDto {
  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 3 })
  NEW?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 2 })
  ACCEPTED?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 4 })
  PREPARING?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 1 })
  READY?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 2 })
  OUT_FOR_DELIVERY?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 9 })
  DELIVERED?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 14 })
  COLLECTED?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 1 })
  CANCELLED?: number;
}

/** Recognized-order bucket for one order type. */
export class DashboardOrderTypeBucketDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 17, description: 'Recognized (paid/completed) orders of this type' })
  count!: number;

  @ApiPropertyOptional({ type: 'integer', example: 84250, description: FINANCIALS_ONLY })
  totalCents?: number;
}

/**
 * Recognized orders by type. A missing key means no recognized orders
 * of that type in range.
 */
export class DashboardOrdersByTypeDto {
  @ApiPropertyOptional({ type: DashboardOrderTypeBucketDto })
  PICKUP?: DashboardOrderTypeBucketDto;

  @ApiPropertyOptional({ type: DashboardOrderTypeBucketDto })
  DELIVERY?: DashboardOrderTypeBucketDto;
}

export class DashboardOrdersDto {
  @ApiProperty({
    example: 'total/byStatus: all non-cancelled orders placed in range; byType money: recognized (paid/completed) orders only',
    description: 'Scope note, verbatim from the service',
  })
  scope!: string;

  @ApiProperty({ type: 'integer', minimum: 0, example: 36, description: 'Non-cancelled orders placed in range' })
  total!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 29, description: 'Recognized (paid/completed) subset of total' })
  recognizedTotal!: number;

  @ApiProperty({
    type: DashboardOrdersByStatusDto,
    description: 'Keyed by OrderStatus; a missing key means none in range',
  })
  byStatus!: DashboardOrdersByStatusDto;

  @ApiProperty({ type: DashboardOrdersByTypeDto })
  byType!: DashboardOrdersByTypeDto;
}

/** Recognized-order money for the period (reports.read only). */
export class DashboardRevenueDto {
  @ApiProperty({ type: 'integer', example: 91200, description: 'Merchandise subtotal + delivery fees' })
  grossSalesCents!: number;

  @ApiProperty({ type: 'integer', example: 86400 })
  merchandiseSubtotalCents!: number;

  @ApiProperty({ type: 'integer', example: 1200 })
  discountsCents!: number;

  @ApiProperty({ type: 'integer', example: 4800 })
  deliveryFeesCents!: number;

  @ApiProperty({ type: 'integer', example: 7110, description: 'Pass-through, not restaurant revenue' })
  taxCollectedCents!: number;

  @ApiProperty({ type: 'integer', example: 5400, description: 'Pass-through, not restaurant revenue' })
  tipsCents!: number;

  @ApiProperty({ type: 'integer', example: 2500 })
  giftCardRedeemedOnOrdersCents!: number;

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

/** One purpose+status payment facet row. */
export class DashboardPaymentFacetDto {
  @ApiProperty({ enum: PAYMENT_PURPOSE_VALUES, example: 'ORDER' })
  purpose!: (typeof PAYMENT_PURPOSE_VALUES)[number];

  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PAID' })
  status!: (typeof PAYMENT_STATUS_VALUES)[number];

  @ApiProperty({ type: 'integer', minimum: 0, example: 29 })
  count!: number;

  @ApiProperty({ type: 'integer', example: 100710 })
  amountCents!: number;
}

export class DashboardCountAmountDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 4 })
  count!: number;

  @ApiProperty({ type: 'integer', example: 10000 })
  amountCents!: number;
}

/**
 * Reservation-deposit payments by payment status. Only statuses
 * actually present in the range appear as keys.
 */
export class DashboardDepositsDto {
  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  UNPAID?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  PENDING?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  PAID?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  PAY_AT_PICKUP?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  DEPOSIT_HELD?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  DEPOSIT_FORFEITED?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  REFUNDED?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  PARTIALLY_REFUNDED?: DashboardCountAmountDto;

  @ApiPropertyOptional({ type: DashboardCountAmountDto })
  FAILED?: DashboardCountAmountDto;
}

/** Gift-card transactions in the period (reports.read only). */
export class DashboardGiftCardsDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 3 })
  soldCount!: number;

  @ApiProperty({ type: 'integer', example: 15000 })
  soldCents!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 2 })
  redeemedCount!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 2500, description: 'Absolute value of the (signed) redeem transactions' })
  redeemedCents!: number;
}

/** Current outstanding gift-card liability (reports.read only). */
export class DashboardGiftCardLiabilityDto {
  @ApiProperty({ type: 'integer', example: 42500, description: 'Sum of balances on ACTIVE/PARTIALLY_REDEEMED cards, current (not range-scoped)' })
  outstandingBalanceCents!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 11 })
  activeCards!: number;

  @ApiProperty({ example: 'Gift-card sales are a liability until redeemed; they are not counted as revenue above.' })
  note!: string;
}

/**
 * Marketplace-commission-saved estimate. Shared shape: dashboard
 * summary and the revenue report both return it.
 */
export class CommissionSavedEstimateDto {
  @ApiProperty({ type: 'integer', example: 21300 })
  amountCents!: number;

  @ApiProperty({ type: 'number', example: 25, description: 'Assumed marketplace commission rate (editable in Settings; 25 when unset/invalid)' })
  commissionRatePercent!: number;

  @ApiProperty({ example: 'direct-order commissionable base × 25% marketplace-rate assumption (editable in Settings)' })
  formula!: string;
}

/**
 * One zero-filled local-date bucket of the dashboard charts. Every
 * date in the range appears exactly once, quiet days as zeros.
 */
export class DashboardTimeSeriesBucketDto {
  @ApiProperty({ format: 'date', example: '2026-12-18', description: 'Local date in the restaurant timezone' })
  date!: string;

  @ApiProperty({ type: 'integer', minimum: 0, example: 36, description: 'Non-cancelled orders placed that day' })
  orders!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 29, description: 'Recognized (paid/completed) subset' })
  recognizedOrders!: number;

  @ApiPropertyOptional({
    type: 'integer',
    example: 100710,
    description: `Recognized-order total charged that day. ${FINANCIALS_ONLY}`,
  })
  totalChargedCents?: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 21, description: 'Reservations starting that day, all statuses' })
  reservations!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 58, description: 'CONFIRMED/SEATED/COMPLETED covers that day' })
  coversBooked!: number;
}

/**
 * Operational alert: an upcoming large party and/or allergy note.
 * partySize/startsAt are present on RESERVATION alerts only,
 * placedAt on ORDER alerts only. No phone/email is exposed.
 */
export class DashboardAlertDto {
  @ApiProperty({ enum: ['RESERVATION', 'ORDER'], example: 'RESERVATION' })
  type!: 'RESERVATION' | 'ORDER';

  @ApiProperty({
    type: [String],
    enum: ['LARGE_PARTY', 'ALLERGY'],
    example: ['LARGE_PARTY', 'ALLERGY'],
    description: 'Every flag that applies to this reservation/order',
  })
  flags!: Array<'LARGE_PARTY' | 'ALLERGY'>;

  @ApiProperty({ enum: ['high', 'medium'], example: 'high', description: 'high when an allergy note is present, otherwise medium' })
  severity!: 'high' | 'medium';

  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  id!: string;

  @ApiProperty({ example: 'R-1042', description: 'Reservation or order code' })
  code!: string;

  @ApiProperty({ example: 'Alex Morgan' })
  guestName!: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, example: 8, description: 'RESERVATION alerts only' })
  partySize?: number;

  @ApiPropertyOptional({ format: 'date-time', example: '2026-12-18T23:00:00.000Z', description: 'RESERVATION alerts only' })
  startsAt?: string;

  @ApiPropertyOptional({ format: 'date-time', example: TIMESTAMP_EXAMPLE, description: 'ORDER alerts only' })
  placedAt?: string;

  @ApiProperty({
    enum: [
      'PENDING', 'CONFIRMED', 'SEATED',
      'NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY',
    ],
    example: 'CONFIRMED',
    description: 'ReservationStatus for RESERVATION alerts, OrderStatus for ORDER alerts',
  })
  status!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'Peanut allergy',
    description: 'Null when the alert is large-party only',
  })
  allergyNote!: string | null;

  @ApiProperty({ example: 'Large party of 8 (R-1042) · Allergy note on R-1042: Peanut allergy' })
  message!: string;
}

export class DashboardAlertCountsDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 2 })
  largeParty!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 3 })
  allergy!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 4, description: 'Alerts returned (capped at 50); an alert can carry both flags' })
  total!: number;
}

export class DashboardNeedsAttentionDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 5, description: 'Current WAITING waitlist entries' })
  waitlistWaiting!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 2, description: 'NEW/CONTACTED enquiries with no first reply after 4 hours' })
  overdueEnquiries!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 7, description: 'Current pending reviews (not range-scoped)' })
  reviewsPending!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 2 })
  largeParties!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 3 })
  allergyFlags!: number;
}

/** Current vs previous equal-duration period. */
export class DashboardDeltaDto {
  @ApiProperty({ type: 'integer', example: 36 })
  current!: number;

  @ApiProperty({ type: 'integer', example: 30 })
  previous!: number;

  @ApiProperty({
    type: 'number',
    nullable: true,
    example: 20,
    description: 'Percent change rounded to 0.1; null when the previous value is 0',
  })
  changePercent!: number | null;
}

export class DashboardComparisonDto {
  @ApiProperty({ type: DashboardDeltaDto, description: 'Non-cancelled orders placed' })
  orders!: DashboardDeltaDto;

  @ApiPropertyOptional({ type: DashboardDeltaDto, description: FINANCIALS_ONLY })
  totalChargedCents?: DashboardDeltaDto;

  @ApiProperty({ type: DashboardDeltaDto, description: 'Reservations starting, all statuses' })
  reservations!: DashboardDeltaDto;

  @ApiProperty({ type: DashboardDeltaDto, description: 'CONFIRMED/SEATED/COMPLETED covers' })
  coversBooked!: DashboardDeltaDto;
}

/** Human-readable scope note per metric group, verbatim from the service. */
export class DashboardMetricScopesDto {
  @ApiProperty({ example: 'previous period is the equal-duration window immediately before the range (not the previous calendar week/month); changePercent is null when the previous value is 0' })
  comparison!: string;

  @ApiProperty({ example: 'startsAt in range (all statuses in byStatus; covers = confirmed/seated/completed)' })
  reservations!: string;

  @ApiProperty({ example: 'placedAt in range' })
  orders!: string;

  @ApiProperty({ example: 'recognized (paid/completed) orders placed in range; refunds joined to order period' })
  revenue!: string;

  @ApiProperty({ example: 'payment rows created in range' })
  payments!: string;

  @ApiProperty({ example: 'transactions in range; liability is current outstanding balance' })
  giftCards!: string;

  @ApiProperty({ example: 'current pending count (not range-scoped)' })
  reviewsPending!: string;

  @ApiProperty({ example: 'one zero-filled bucket per local date in range; orders by placedAt (money = recognized scope, reports.read only), reservations/covers by startsAt' })
  timeSeries!: string;

  @ApiProperty({ example: 'upcoming reservations in range at/over the large-party threshold or with an allergy note, plus allergy notes on still-active orders (capped at 50)' })
  alerts!: string;
}

/** data of GET /admin/dashboard/summary. */
export class DashboardSummaryResponseDto {
  @ApiProperty({ type: ResolvedRangeDto })
  range!: ResolvedRangeDto;

  @ApiProperty({ type: DashboardReservationsDto })
  reservations!: DashboardReservationsDto;

  @ApiProperty({ type: DashboardOrdersDto })
  orders!: DashboardOrdersDto;

  @ApiPropertyOptional({ type: DashboardRevenueDto, description: FINANCIALS_ONLY })
  revenue?: DashboardRevenueDto;

  @ApiPropertyOptional({
    type: [DashboardPaymentFacetDto],
    description: `Payment rows created in range, by purpose+status. ${FINANCIALS_ONLY}`,
  })
  payments?: DashboardPaymentFacetDto[];

  @ApiPropertyOptional({ type: DashboardDepositsDto, description: FINANCIALS_ONLY })
  deposits?: DashboardDepositsDto;

  @ApiPropertyOptional({ type: DashboardGiftCardsDto, description: FINANCIALS_ONLY })
  giftCards?: DashboardGiftCardsDto;

  @ApiProperty({ type: 'integer', minimum: 0, example: 6, description: 'Enquiries created in range' })
  enquiriesNew!: number;

  @ApiProperty({ type: 'integer', minimum: 0, example: 7, description: 'Current pending reviews (not range-scoped)' })
  reviewsPending!: number;

  @ApiPropertyOptional({ type: DashboardGiftCardLiabilityDto, description: FINANCIALS_ONLY })
  giftCardLiability?: DashboardGiftCardLiabilityDto;

  @ApiPropertyOptional({ type: CommissionSavedEstimateDto, description: FINANCIALS_ONLY })
  commissionSavedEstimate?: CommissionSavedEstimateDto;

  @ApiProperty({
    type: [DashboardTimeSeriesBucketDto],
    description: 'One zero-filled bucket per local date in range, ascending',
  })
  timeSeries!: DashboardTimeSeriesBucketDto[];

  @ApiProperty({
    type: [DashboardAlertDto],
    description: 'Large-party/allergy alerts, soonest first, capped at 50',
  })
  alerts!: DashboardAlertDto[];

  @ApiProperty({ type: DashboardAlertCountsDto })
  alertCounts!: DashboardAlertCountsDto;

  @ApiProperty({ type: 'integer', minimum: 1, example: 6, description: 'Party size at/over which a reservation alerts (reservation policy deposit threshold)' })
  largePartyThreshold!: number;

  @ApiProperty({ type: DashboardNeedsAttentionDto })
  needsAttention!: DashboardNeedsAttentionDto;

  @ApiProperty({ type: DashboardComparisonDto })
  comparison!: DashboardComparisonDto;

  @ApiProperty({
    example: true,
    description: 'True when the caller holds reports.read and the financial fields are present; false when they were omitted',
  })
  financialsVisible!: boolean;

  @ApiProperty({ type: DashboardMetricScopesDto })
  metricScopes!: DashboardMetricScopesDto;
}

/** Who last completed a checklist item (GET checklist only). */
export class ChecklistDoneByDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  id!: string;

  @ApiProperty({ example: 'Alex' })
  firstName!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Morgan' })
  lastName!: string | null;
}

/**
 * ChecklistItem row as returned by POST /admin/dashboard/checklist.
 * The GET list and PATCH toggle add fields (see subclasses).
 */
export class ChecklistItemDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  id!: string;

  @ApiProperty({ example: 'Unlock front door and disable alarm' })
  label!: string;

  @ApiProperty({ enum: ['OPENING', 'CLOSING'], example: 'OPENING' })
  phase!: 'OPENING' | 'CLOSING';

  @ApiProperty({ type: 'integer', example: 1 })
  sortOrder!: number;

  @ApiProperty({ example: true })
  isActive!: boolean;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    example: TIMESTAMP_EXAMPLE,
    description: 'Null when never completed or reopened',
  })
  lastDoneAt!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'clx1a2b3c0000abcd1234efgh',
    description: 'Null when never completed or reopened',
  })
  lastDoneById!: string | null;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of PATCH /admin/dashboard/checklist/:id. */
export class ChecklistItemToggleResponseDto extends ChecklistItemDto {
  @ApiProperty({ example: true, description: 'Done state just set for today' })
  doneToday!: boolean;
}

/** One item of GET /admin/dashboard/checklist. */
export class ChecklistItemResponseDto extends ChecklistItemDto {
  @ApiProperty({
    type: ChecklistDoneByDto,
    nullable: true,
    description: 'Null when never completed or reopened',
  })
  lastDoneBy!: ChecklistDoneByDto | null;

  @ApiProperty({ example: false, description: 'Completed on the current local date' })
  doneToday!: boolean;
}

/** data of GET /admin/dashboard/checklist. */
export class DashboardChecklistResponseDto {
  @ApiProperty({ format: 'date', example: '2026-12-18', description: 'Current local date doneToday is judged against' })
  date!: string;

  @ApiProperty({
    type: [ChecklistItemResponseDto],
    description: 'Active items ordered by phase then sortOrder (capped at 500)',
  })
  items!: ChecklistItemResponseDto[];
}

/**
 * ROI calculator response DTOs (round 25A) — OpenAPI documentation of
 * reports/roi.ts calculateRoi(), returned by POST /public/roi/calculate
 * and POST /admin/roi/calculate. Documentation only.
 */

/**
 * The inputs echoed back: the validated request body, with the
 * commissionPercent/cardFeePercent defaults (25 / 2.9) filled in.
 * websiteCostCents is present only when the caller sent it.
 */
export class RoiInputsDto {
  @ApiProperty({ type: 'number', minimum: 0, maximum: 100000, example: 400 })
  marketplaceOrdersPerMonth!: number;
  @ApiProperty({ type: 'integer', minimum: 0, maximum: 10000000, example: 4200 })
  avgOrderValueCents!: number;
  @ApiProperty({ type: 'number', minimum: 0, maximum: 100, example: 25, description: 'Sample assumption, editable; default 25' })
  commissionPercent!: number;
  @ApiProperty({ type: 'number', minimum: 0, maximum: 100, example: 2.9, description: 'Sample assumption, editable; default 2.9' })
  cardFeePercent!: number;
  @ApiProperty({ type: 'number', minimum: 0, maximum: 100, example: 55, description: 'Percent of marketplace orders shifted to direct ordering' })
  shiftPercent!: number;
  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000000, nullable: true, example: 250000, description: 'Absent (or null) when no website cost was supplied — no price is assumed' })
  websiteCostCents?: number | null;
}

/** Net monthly saving at one alternative shift percent. */
export class RoiSensitivityDto {
  @ApiProperty({ type: 'number', example: 50, description: 'One of 10, 25, 50, 75, 100' })
  shiftPercent!: number;
  @ApiProperty({ type: 'integer', example: 185640, description: 'Net monthly saving at this shift; negative when the card fee exceeds the commission avoided' })
  netMonthlySavingCents!: number;
}

/** data of POST /public/roi/calculate and POST /admin/roi/calculate. */
export class RoiResultResponseDto {
  @ApiProperty({ type: RoiInputsDto }) inputs!: RoiInputsDto;
  @ApiProperty({ type: 'number', example: 220, description: 'Marketplace orders shifted per month, rounded to 0.1' })
  shiftedOrdersPerMonth!: number;
  @ApiProperty({ type: 'integer', example: 924000 }) shiftedGmvCents!: number;
  @ApiProperty({ type: 'integer', example: 231000 }) commissionAvoidedCents!: number;
  @ApiProperty({ type: 'integer', example: 26796 }) cardFeesCents!: number;
  @ApiProperty({ type: 'integer', example: 204204, description: 'commissionAvoidedCents - cardFeesCents; can be zero or negative' })
  netMonthlySavingCents!: number;
  @ApiProperty({ type: 'integer', example: 2450448, description: 'netMonthlySavingCents x 12' })
  netAnnualSavingCents!: number;
  @ApiProperty({ enum: ['positive', 'zero', 'negative'], example: 'positive' })
  state!: 'positive' | 'zero' | 'negative';
  @ApiProperty({ example: 'At these assumptions, shifting orders to direct ordering saves money each month.' })
  message!: string;
  @ApiProperty({
    type: 'number',
    nullable: true,
    example: 1.3,
    description: 'websiteCostCents / netMonthlySavingCents rounded up to 0.1; null unless a cost was supplied and the saving is positive',
  })
  paybackMonths!: number | null;
  @ApiProperty({ type: [RoiSensitivityDto], description: 'Net monthly saving at 10/25/50/75/100% shift' })
  sensitivity!: RoiSensitivityDto[];
  @ApiProperty({ type: [String], description: 'The formula behind every number, in order' })
  formulas!: string[];
  @ApiProperty({ example: 'Sample assumptions — commission and card-fee rates are editable inputs, not guarantees. No website price is assumed.' })
  sampleLabel!: string;
}
