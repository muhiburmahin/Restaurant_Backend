/**
 * Dashboard service — admin home-page numbers, opening/closing checklist and
 * the ROI calculator. Exception: this file also holds the DTOs, controllers
 * and module.
 */
import {
  Body, Controller, Get, Header, HttpCode, HttpStatus, Injectable, Module, Param,
  Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiProperty, ApiPropertyOptional, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  ChecklistItemDto, ChecklistItemToggleResponseDto,
  DashboardChecklistResponseDto, DashboardSummaryResponseDto,
  RoiResultResponseDto,
} from './dashboard.dto';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { AppError } from '../../common/errors/app-error';
import { Public } from '../../common/decorators/public.decorator';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { getSetting, validationError, writeAudit } from '../audit-logs/shared.util';
import {
  addLocalDays, localDateString, resolveRange, type ResolvedRange,
} from '../reports/date-range';
import { calculateRoi } from '../reports/roi';
import { restaurantTimezone } from '../../config/brand';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  checklistToggleSchema,
  createChecklistItemSchema,
  phaseQuerySchema,
  rangeQuerySchema,
  roiSchema,
} from './dashboard.validation';

export class RangeQueryDto {
  @ApiPropertyOptional({ description: 'Preset: today, yesterday, 7d, 30d, 90d, month or custom (default today; custom when from/to are given). A non-custom preset wins: from/to sent alongside it are ignored — omit range or send range=custom to use from/to' })
  @IsOptional() @IsString() @MaxLength(64) range?: string;
  @ApiPropertyOptional({ description: 'Custom range start date, inclusive (YYYY-MM-DD, restaurant timezone). Ignored when range is a non-custom preset' })
  @IsOptional() @IsString() @MaxLength(64) from?: string;
  @ApiPropertyOptional({ description: 'Custom range end date, inclusive (YYYY-MM-DD, restaurant timezone). Ignored when range is a non-custom preset' })
  @IsOptional() @IsString() @MaxLength(64) to?: string;
}

export class RoiDto {
  @ApiProperty({ example: 300, type: 'number', minimum: 0, maximum: 100000 })
  @IsNumber() @Min(0) @Max(100000, { message: 'marketplaceOrdersPerMonth must be at most 100,000' }) marketplaceOrdersPerMonth!: number;
  @ApiProperty({ example: 4500, type: 'integer', minimum: 0, maximum: 10000000 })
  @IsInt() @Min(0, { message: 'avgOrderValueCents must be at least $0.00' }) @Max(10000000, { message: 'avgOrderValueCents must be at most $100,000.00' }) avgOrderValueCents!: number;
  @ApiProperty({ example: 25, type: 'number', minimum: 0, maximum: 100, default: 25 })
  @IsNumber() @Min(0) @Max(100) commissionPercent = 25;
  @ApiProperty({ example: 2.9, type: 'number', minimum: 0, maximum: 100, default: 2.9 })
  @IsNumber() @Min(0) @Max(100) cardFeePercent = 2.9;
  @ApiProperty({ example: 40, type: 'number', minimum: 0, maximum: 100 })
  @IsNumber() @Min(0) @Max(100) shiftPercent!: number;
  @ApiPropertyOptional({ example: 250000, type: 'integer', minimum: 0, maximum: 1000000000 })
  @IsOptional() @IsInt() @Min(0, { message: 'websiteCostCents must be at least $0.00' }) @Max(1000000000, { message: 'websiteCostCents must be at most $10,000,000.00' }) websiteCostCents?: number;
}

export class ChecklistToggleDto {
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() done?: boolean;
}
export class CreateChecklistItemDto {
  @ApiProperty({ example: 'Check the pass is clear', maxLength: 300 })
  @IsString() @MaxLength(300) label!: string;
  @ApiProperty({ example: 'OPENING' })
  @IsString() @MaxLength(64) phase!: string;
}

/**
 * Revenue recognition (audit finding 10): an order counts toward revenue
 * only when it is paid (or was paid and later refunded) or completed
 * (delivered/collected, e.g. pay-at-pickup). Unpaid/cancelled orders never
 * inflate revenue.
 */
export const RECOGNIZED_ORDER_WHERE: Prisma.OrderWhereInput = {
  status: { not: 'CANCELLED' },
  OR: [
    { status: { in: ['DELIVERED', 'COLLECTED'] } },
    { paymentStatus: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
  ],
};


export const DEFAULT_LARGE_PARTY_THRESHOLD = 6;
export const MAX_DASHBOARD_ALERTS = 50;

export interface DashboardDayBucket {
  date: string; // local YYYY-MM-DD (America/New_York)
  orders: number; // non-cancelled orders placed that day
  recognizedOrders: number; // paid/completed subset (revenue scope)
  totalChargedCents?: number; // recognized only; omitted without reports.read
  reservations: number; // reservations starting that day (all statuses)
  coversBooked: number; // confirmed/seated/completed covers
}

export interface OrderDayRow {
  day: Date; orders: bigint; recognized: bigint; total: bigint;
}
export interface ReservationDayRow {
  day: Date; reservations: bigint; covers: bigint;
}

/**
 * Zero-filled daily series for the dashboard charts: one bucket per
 * local date in the resolved range (quiet days are explicit zeros,
 * never gaps the frontend must guess). Money is present only when the
 * caller may see financials — the SQL sum is not even selected then.
 */
export function buildDashboardTimeSeries(
  range: Pick<ResolvedRange, 'localFrom' | 'localToExclusive'>,
  orderRows: OrderDayRow[],
  reservationRows: ReservationDayRow[],
  financialsVisible: boolean,
): DashboardDayBucket[] {
  const byDate = new Map<string, DashboardDayBucket>();
  for (
    let date = range.localFrom;
    date < range.localToExclusive;
    date = addLocalDays(date, 1)
  ) {
    byDate.set(date, {
      date, orders: 0, recognizedOrders: 0,
      ...(financialsVisible ? { totalChargedCents: 0 } : {}),
      reservations: 0, coversBooked: 0,
    });
  }
  for (const row of orderRows) {
    const bucket = byDate.get(row.day.toISOString().slice(0, 10));
    if (!bucket) continue;
    bucket.orders = Number(row.orders);
    bucket.recognizedOrders = Number(row.recognized);
    if (financialsVisible) bucket.totalChargedCents = Number(row.total);
  }
  for (const row of reservationRows) {
    const bucket = byDate.get(row.day.toISOString().slice(0, 10));
    if (!bucket) continue;
    bucket.reservations = Number(row.reservations);
    bucket.coversBooked = Number(row.covers);
  }
  return [...byDate.values()];
}

export interface DashboardAlert {
  type: 'RESERVATION' | 'ORDER';
  flags: Array<'LARGE_PARTY' | 'ALLERGY'>;
  severity: 'high' | 'medium';
  id: string;
  code: string;
  guestName: string;
  partySize?: number;
  startsAt?: string;
  placedAt?: string;
  status: string;
  allergyNote: string | null;
  message: string;
}

interface AlertReservation {
  id: string; code: string; guestName: string; partySize: number;
  startsAt: Date; status: string; allergyNote: string | null;
}
interface AlertOrder {
  id: string; code: string; guestName: string;
  placedAt: Date; status: string; allergyNote: string | null;
}

/**
 * Operational alerts for the dashboard: upcoming large parties
 * (partySize >= the reservation policy's deposit threshold) and
 * allergy flags on upcoming reservations + still-active orders. One
 * entry per reservation/order carrying every flag that applies;
 * allergy entries are severity "high". No phone/email is exposed.
 */
export function buildDashboardAlerts(
  reservations: AlertReservation[],
  orders: AlertOrder[],
  largePartyThreshold: number,
): DashboardAlert[] {
  const alerts: DashboardAlert[] = [];
  for (const r of reservations) {
    const allergyNote = r.allergyNote?.trim() ? r.allergyNote.trim() : null;
    const flags: DashboardAlert['flags'] = [];
    if (r.partySize >= largePartyThreshold) flags.push('LARGE_PARTY');
    if (allergyNote) flags.push('ALLERGY');
    if (flags.length === 0) continue;
    alerts.push({
      type: 'RESERVATION', flags,
      severity: allergyNote ? 'high' : 'medium',
      id: r.id, code: r.code, guestName: r.guestName,
      partySize: r.partySize, startsAt: r.startsAt.toISOString(),
      status: r.status, allergyNote,
      message: [
        flags.includes('LARGE_PARTY')
          ? `Large party of ${r.partySize} (${r.code})`
          : null,
        allergyNote ? `Allergy note on ${r.code}: ${allergyNote}` : null,
      ].filter(Boolean).join(' · '),
    });
  }
  for (const o of orders) {
    const allergyNote = o.allergyNote?.trim() ? o.allergyNote.trim() : null;
    if (!allergyNote) continue;
    alerts.push({
      type: 'ORDER', flags: ['ALLERGY'], severity: 'high',
      id: o.id, code: o.code, guestName: o.guestName,
      placedAt: o.placedAt.toISOString(),
      status: o.status, allergyNote,
      message: `Allergy note on order ${o.code}: ${allergyNote}`,
    });
  }
  const when = (a: DashboardAlert) => a.startsAt ?? a.placedAt ?? '';
  return alerts
    .sort((a, b) => when(a).localeCompare(when(b)))
    .slice(0, MAX_DASHBOARD_ALERTS);
}

/**
 * Commission-rate setting guard (round 19A): the setting is validated
 * 0-100 on write, but a corrupted/manual DB value (NaN, "abc", 999)
 * must not turn the commission-saved estimate into NaN or absurd
 * money. Anything not a finite 0-100 number falls back to the
 * documented 25% sample default.
 */
export function sanitizeCommissionRatePercent(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= 0 && value <= 100
    ? value
    : 25;
}

export function sanitizeLargePartyThreshold(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= 1 && value <= 200
    ? value
    : DEFAULT_LARGE_PARTY_THRESHOLD;
}

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One period of dashboard metrics (round-3 perf pass).
   *
   * Query count: 8 with financials, 4 without (was 14 either way).
   * Redundant aggregates are derived from groupBy rows already fetched:
   * covers from reservationsByStatus, order totals/recognized count from
   * the by-type groupBy (which now carries every money sum), the
   * non-cancelled order count from ordersByStatus, deposits from
   * paymentsByPurpose, and gift-card issue/redeem from one groupBy.
   * reviewsPending is not range-scoped, so summary() fetches it once
   * instead of once per period.
   *
   * When `financials` is false the money queries are not run at all
   * (previously they ran and were stripped afterwards); the money
   * fields below are zero/empty placeholders that summary() deletes
   * before returning, so they are never exposed.
   */
  private async periodMetrics(from: Date, to: Date, financials: boolean) {
    const orderWhere = {
      placedAt: { gte: from, lt: to },
      ...RECOGNIZED_ORDER_WHERE,
    };
    const moneySums = {
      subtotalCents: true, discountCents: true, taxCents: true,
      deliveryFeeCents: true, tipCents: true, giftCardAppliedCents: true,
      pointsValueCents: true, totalCents: true, commissionableBaseCents: true,
    } as const;
    const [
      reservationsByStatus, ordersByStatus, ordersByType, enquiriesNew,
      paymentsByPurpose, refundsAgg, refundsIssuedAgg, giftTxByType,
    ] = await Promise.all([
      this.prisma.reservation.groupBy({
        by: ['status'],
        where: { startsAt: { gte: from, lt: to } },
        _count: { _all: true },
        _sum: { partySize: true },
      }),
      this.prisma.order.groupBy({
        by: ['status'],
        where: { placedAt: { gte: from, lt: to } },
        _count: { _all: true },
      }),
      this.prisma.order.groupBy({
        by: ['type'],
        where: orderWhere,
        _count: { _all: true },
        ...(financials ? { _sum: moneySums } : {}),
      }),
      this.prisma.enquiry.count({ where: { createdAt: { gte: from, lt: to } } }),
      financials
        ? this.prisma.payment.groupBy({
            by: ['purpose', 'status'],
            where: { createdAt: { gte: from, lt: to } },
            _count: { _all: true },
            _sum: { amountCents: true },
          })
        : Promise.resolve([]),
      financials
        ? // Refunds netted against THIS period are those belonging to
          // RECOGNIZED orders placed in this period (joined via the
          // order), so a refund issued next month does not
          // double-subtract across periods, and a refund attached to an
          // unpaid/unrecognized order never subtracts from revenue it
          // never entered (round-16).
          this.prisma.refund.aggregate({
            where: {
              status: 'SUCCEEDED',
              order: { placedAt: { gte: from, lt: to }, ...RECOGNIZED_ORDER_WHERE },
            },
            _count: { _all: true },
            _sum: { amountCents: true },
          })
        : Promise.resolve(null),
      financials
        ? // Separate cash line: refunds actually issued in the period.
          this.prisma.refund.aggregate({
            where: { status: 'SUCCEEDED', createdAt: { gte: from, lt: to } },
            _count: { _all: true },
            _sum: { amountCents: true },
          })
        : Promise.resolve(null),
      financials
        ? this.prisma.giftCardTransaction.groupBy({
            by: ['type'],
            where: {
              type: { in: ['ISSUE', 'REDEEM'] },
              createdAt: { gte: from, lt: to },
            },
            _count: { _all: true },
            _sum: { amountCents: true },
          })
        : Promise.resolve([]),
    ]);
    // Money totals are the sum over the (<=2) by-type rows.
    const sum: Record<string, number> = {};
    for (const key of Object.keys(moneySums)) {
      sum[key] = ordersByType.reduce(
        (n, row) => n + ((row._sum as Record<string, number | null> | undefined)?.[key] ?? 0),
        0,
      );
    }
    const grossSalesCents = (sum.subtotalCents ?? 0) + (sum.deliveryFeeCents ?? 0);
    const refundsCents = refundsAgg?._sum.amountCents ?? 0;
    const giftIssued = giftTxByType.find((t) => t.type === 'ISSUE');
    const giftRedeemed = giftTxByType.find((t) => t.type === 'REDEEM');
    return {
      reservations: {
        total: reservationsByStatus.reduce((n, r) => n + r._count._all, 0),
        coversBooked: reservationsByStatus
          .filter((r) => ['CONFIRMED', 'SEATED', 'COMPLETED'].includes(r.status))
          .reduce((n, r) => n + (r._sum.partySize ?? 0), 0),
        byStatus: Object.fromEntries(
          reservationsByStatus.map((r) => [
            r.status,
            { count: r._count._all, covers: r._sum.partySize ?? 0 },
          ]),
        ),
      },
      orders: {
        scope: 'total/byStatus: all non-cancelled orders placed in range; byType money: recognized (paid/completed) orders only',
        total: ordersByStatus
          .filter((o) => o.status !== 'CANCELLED')
          .reduce((n, o) => n + o._count._all, 0),
        recognizedTotal: ordersByType.reduce(
          (n, o) => n + (((o._count as { _all?: number } | undefined)?._all) ?? 0), 0,
        ),
        byStatus: Object.fromEntries(ordersByStatus.map((o) => [o.status, o._count._all])),
        byType: Object.fromEntries(
          ordersByType.map((o) => [
            o.type,
            { count: (o._count as { _all?: number } | undefined)?._all ?? 0, totalCents: o._sum?.totalCents ?? 0 },
          ]),
        ),
      },
      revenue: {
        // Distinguished, never blended: gift-card sales are a liability until
        // redeemed; tax and tips are pass-through, not restaurant revenue.
        grossSalesCents,
        merchandiseSubtotalCents: sum.subtotalCents ?? 0,
        discountsCents: sum.discountCents ?? 0,
        deliveryFeesCents: sum.deliveryFeeCents ?? 0,
        taxCollectedCents: sum.taxCents ?? 0,
        tipsCents: sum.tipCents ?? 0,
        giftCardRedeemedOnOrdersCents: sum.giftCardAppliedCents ?? 0,
        loyaltyPointsValueCents: sum.pointsValueCents ?? 0,
        totalChargedCents: sum.totalCents ?? 0,
        refundsCents,
        refundsCount: refundsAgg?._count._all ?? 0,
        refundsScope: 'refunds belonging to recognized orders placed in this period',
        refundsIssuedInPeriodCents: refundsIssuedAgg?._sum.amountCents ?? 0,
        refundsIssuedInPeriodCount: refundsIssuedAgg?._count._all ?? 0,
        // Never negative: a fully-refunded/cancelled period floors at 0.
        netAfterRefundsCents: Math.max(0, (sum.totalCents ?? 0) - refundsCents),
        scope: 'recognized orders only: paid/refunded or delivered/collected, never unpaid or cancelled',
        commissionableBaseCents: sum.commissionableBaseCents ?? 0,
      },
      payments: paymentsByPurpose.map((p) => ({
        purpose: p.purpose, status: p.status,
        count: p._count._all, amountCents: p._sum.amountCents ?? 0,
      })),
      deposits: Object.fromEntries(
        paymentsByPurpose
          .filter((p) => p.purpose === 'RESERVATION_DEPOSIT')
          .map((d) => [
            d.status,
            { count: d._count._all, amountCents: d._sum.amountCents ?? 0 },
          ]),
      ),
      giftCards: {
        soldCount: giftIssued?._count._all ?? 0,
        soldCents: giftIssued?._sum.amountCents ?? 0,
        redeemedCount: giftRedeemed?._count._all ?? 0,
        redeemedCents: Math.abs(giftRedeemed?._sum.amountCents ?? 0),
      },
      enquiriesNew,
    };
  }


  /**
   * Daily time-series for the charts + operational alerts, fetched
   * alongside periodMetrics. Series scope matches the headline
   * metrics: orders by placedAt (non-cancelled; money/recognized =
   * paid/completed scope), reservations/covers by startsAt. Alerts
   * are upcoming-within-range reservations (large party per the
   * reservation policy threshold, allergy notes) plus allergy notes
   * on still-active orders, whatever the selected range.
   */
  private async timeSeriesAndAlerts(
    range: ResolvedRange,
    financialsVisible: boolean,
    now = new Date(),
  ) {
    // NOTE: the recognized-order predicate is spelled out in both
    // branches — interpolating a plain string into $queryRaw would
    // bind it as a parameter, not splice SQL.
    // Day bucketing (round-16 fix): Prisma DateTime columns are
    // `timestamp without time zone` holding UTC wall time, so the
    // instant must be recovered with AT TIME ZONE 'UTC' BEFORE
    // converting to the restaurant zone. The previous single
    // AT TIME ZONE <tz> read the UTC wall time AS restaurant wall
    // time, shifting afternoon/evening orders/reservations into the
    // next local day (and last-day rows out of the series entirely,
    // so the series sum fell short of the headline revenue). The
    // range bounds get the same treatment: $queryRaw binds JS Dates
    // as timestamptz, and comparing those to a timestamp column
    // converts via the DB session timezone — so a non-UTC session
    // silently shifted the window. AT TIME ZONE 'UTC' pins both the
    // bucketing and the bounds to UTC wall time, session-proof.
    const [policy, orderRows, reservationRows] = await Promise.all([
      this.prisma.reservationPolicy.findFirst({
        where: { isActive: true },
        orderBy: { updatedAt: 'desc' },
        select: { depositPartyThreshold: true },
      }),
      financialsVisible
        ? this.prisma.$queryRaw<OrderDayRow[]>`
            SELECT date_trunc('day', ("placedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${restaurantTimezone()}) AS day,
                   COUNT(*) FILTER (WHERE status <> 'CANCELLED') AS orders,
                   COUNT(*) FILTER (
                     WHERE status <> 'CANCELLED'
                       AND (status IN ('DELIVERED', 'COLLECTED')
                            OR "paymentStatus" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'))
                   ) AS recognized,
                   COALESCE(SUM("totalCents") FILTER (
                     WHERE status <> 'CANCELLED'
                       AND (status IN ('DELIVERED', 'COLLECTED')
                            OR "paymentStatus" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'))
                   ), 0) AS total
            FROM "Order"
            WHERE "placedAt" >= (${range.from} AT TIME ZONE 'UTC') AND "placedAt" < (${range.to} AT TIME ZONE 'UTC')
            GROUP BY day ORDER BY day ASC`
        : this.prisma.$queryRaw<OrderDayRow[]>`
            SELECT date_trunc('day', ("placedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${restaurantTimezone()}) AS day,
                   COUNT(*) FILTER (WHERE status <> 'CANCELLED') AS orders,
                   COUNT(*) FILTER (
                     WHERE status <> 'CANCELLED'
                       AND (status IN ('DELIVERED', 'COLLECTED')
                            OR "paymentStatus" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'))
                   ) AS recognized,
                   0 AS total
            FROM "Order"
            WHERE "placedAt" >= (${range.from} AT TIME ZONE 'UTC') AND "placedAt" < (${range.to} AT TIME ZONE 'UTC')
            GROUP BY day ORDER BY day ASC`,
      this.prisma.$queryRaw<ReservationDayRow[]>`
        SELECT date_trunc('day', ("startsAt" AT TIME ZONE 'UTC') AT TIME ZONE ${restaurantTimezone()}) AS day,
               COUNT(*) AS reservations,
               COALESCE(SUM("partySize") FILTER (
                 WHERE status IN ('CONFIRMED', 'SEATED', 'COMPLETED')
               ), 0) AS covers
        FROM "Reservation"
        WHERE "startsAt" >= (${range.from} AT TIME ZONE 'UTC') AND "startsAt" < (${range.to} AT TIME ZONE 'UTC')
        GROUP BY day ORDER BY day ASC`,
    ]);
    const largePartyThreshold = sanitizeLargePartyThreshold(
      policy?.depositPartyThreshold,
    );
    const alertFrom = now > range.from ? now : range.from;
    const [alertReservations, alertOrders] = await Promise.all([
      alertFrom < range.to
        ? this.prisma.reservation.findMany({
            where: {
              status: { in: ['PENDING', 'CONFIRMED', 'SEATED'] },
              startsAt: { gte: alertFrom, lt: range.to },
              OR: [
                { partySize: { gte: largePartyThreshold } },
                {
                  AND: [
                    { allergyNote: { not: null } },
                    { allergyNote: { not: '' } },
                  ],
                },
              ],
            },
            orderBy: { startsAt: 'asc' },
            take: 100,
            select: {
              id: true, code: true, guestName: true, partySize: true,
              startsAt: true, status: true, allergyNote: true,
            },
          })
        : Promise.resolve([]),
      this.prisma.order.findMany({
        where: {
          status: {
            in: ['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY'],
          },
          AND: [
            { allergyNote: { not: null } },
            { allergyNote: { not: '' } },
          ],
        },
        orderBy: { placedAt: 'asc' },
        take: MAX_DASHBOARD_ALERTS,
        select: {
          id: true, code: true, guestName: true,
          placedAt: true, status: true, allergyNote: true,
        },
      }),
    ]);
    const alerts = buildDashboardAlerts(
      alertReservations, alertOrders, largePartyThreshold,
    );
    return {
      timeSeries: buildDashboardTimeSeries(
        range, orderRows, reservationRows, financialsVisible,
      ),
      alerts,
      alertCounts: {
        largeParty: alerts.filter((a) => a.flags.includes('LARGE_PARTY')).length,
        allergy: alerts.filter((a) => a.flags.includes('ALLERGY')).length,
        total: alerts.length,
      },
      largePartyThreshold,
    };
  }

  /**
   * Financial fields require reports.read (audit finding 7): HOST/KITCHEN/
   * STAFF hold dashboard.read only, so revenue/payments/deposits/gift-card
   * money is stripped for them. A dedicated dashboard.financials permission
   * would be cleaner but permissions.ts is owned by the auth module.
   * Round-3 perf: for those roles the money queries are skipped entirely
   * (periodMetrics financials=false, no liability/setting fetch) instead
   * of being computed and then deleted.
   */
  async summary(q: RangeQueryDto, actor?: Pick<AuthenticatedUser, 'permissions'>) {
    const financialsVisible = actor?.permissions.includes('reports.read') ?? false;
    const range: ResolvedRange = resolveRange({
      preset: q.range, from: q.from, to: q.to,
    });
    const [current, previous, liability, waitlistWaiting, overdueEnquiries, ordering, reviewsPending, series] =
      await Promise.all([
        this.periodMetrics(range.from, range.to, financialsVisible),
        this.periodMetrics(range.previous.from, range.previous.to, financialsVisible),
        financialsVisible
          ? this.prisma.giftCard.aggregate({
              where: { status: { in: ['ACTIVE', 'PARTIALLY_REDEEMED'] } },
              _sum: { balanceCents: true },
              _count: { _all: true },
            })
          : Promise.resolve(null),
        this.prisma.waitlistEntry.count({ where: { status: 'WAITING' } }),
        this.prisma.enquiry.count({
          where: {
            firstReplyAt: null,
            status: { in: ['NEW', 'CONTACTED'] },
            createdAt: { lt: new Date(Date.now() - 4 * 3600 * 1000) },
          },
        }),
        financialsVisible
          ? getSetting(this.prisma, 'ordering.config', {
              commissionRatePercent: 25,
            } as Record<string, unknown>)
          : Promise.resolve({ commissionRatePercent: 25 } as Record<string, unknown>),
        // Current pending count, not range-scoped: fetched once here
        // (previously once per period inside periodMetrics).
        this.prisma.review.count({ where: { status: 'PENDING', deletedAt: null } }),
        this.timeSeriesAndAlerts(range, financialsVisible),
      ]);
    const commissionRatePercent = sanitizeCommissionRatePercent(ordering.commissionRatePercent);
    const commissionSavedCents = Math.round(
      (current.revenue.commissionableBaseCents * commissionRatePercent) / 100,
    );
    const delta = (now: number, before: number) => ({
      current: now,
      previous: before,
      changePercent: before === 0 ? null : Math.round(((now - before) / before) * 1000) / 10,
    });
    const result: Record<string, unknown> = {
      range: {
        preset: range.preset,
        timezone: range.timezone,
        from: range.from.toISOString(),
        toExclusive: range.to.toISOString(),
        localFrom: range.localFrom,
        localToExclusive: range.localToExclusive,
      },
      ...current,
      reviewsPending,
      giftCardLiability: {
        outstandingBalanceCents: liability?._sum.balanceCents ?? 0,
        activeCards: liability?._count._all ?? 0,
        note: 'Gift-card sales are a liability until redeemed; they are not counted as revenue above.',
      },
      commissionSavedEstimate: {
        amountCents: commissionSavedCents,
        commissionRatePercent,
        formula: `direct-order commissionable base × ${commissionRatePercent}% marketplace-rate assumption (editable in Settings)`,
      },
      timeSeries: series.timeSeries,
      alerts: series.alerts,
      alertCounts: series.alertCounts,
      largePartyThreshold: series.largePartyThreshold,
      needsAttention: {
        waitlistWaiting,
        overdueEnquiries,
        reviewsPending,
        largeParties: series.alertCounts.largeParty,
        allergyFlags: series.alertCounts.allergy,
      },
      comparison: {
        orders: delta(current.orders.total, previous.orders.total),
        totalChargedCents: delta(
          current.revenue.totalChargedCents, previous.revenue.totalChargedCents,
        ),
        reservations: delta(current.reservations.total, previous.reservations.total),
        coversBooked: delta(current.reservations.coversBooked, previous.reservations.coversBooked),
      },
      financialsVisible,
      metricScopes: {
        comparison: 'previous period is the equal-duration window immediately before the range (not the previous calendar week/month); changePercent is null when the previous value is 0',
        reservations: 'startsAt in range (all statuses in byStatus; covers = confirmed/seated/completed)',
        orders: 'placedAt in range',
        revenue: 'recognized (paid/completed) orders placed in range; refunds joined to order period',
        payments: 'payment rows created in range',
        giftCards: 'transactions in range; liability is current outstanding balance',
        reviewsPending: 'current pending count (not range-scoped)',
        timeSeries: 'one zero-filled bucket per local date in range; orders by placedAt (money = recognized scope, reports.read only), reservations/covers by startsAt',
        alerts: 'upcoming reservations in range at/over the large-party threshold or with an allergy note, plus allergy notes on still-active orders (capped at 50)',
      },
    };
    if (!financialsVisible) {
      delete result.revenue;
      delete result.payments;
      delete result.deposits;
      delete result.giftCards;
      delete result.giftCardLiability;
      delete result.commissionSavedEstimate;
      const comparison = result.comparison as Record<string, unknown>;
      delete comparison.totalChargedCents;
      const orders = result.orders as { byType: Record<string, Record<string, unknown>> };
      for (const bucket of Object.values(orders.byType)) delete bucket.totalCents;
    }
    return result;
  }

  // ------------------------------------------------------------- checklist
  async checklist(phase?: string) {
    if (phase !== undefined && !['OPENING', 'CLOSING'].includes(phase)) {
      throw validationError('phase must be OPENING or CLOSING.', 'phase');
    }
    const items = await this.prisma.checklistItem.findMany({
      where: { isActive: true, ...(phase ? { phase } : {}) },
      orderBy: [{ phase: 'asc' }, { sortOrder: 'asc' }],
      // Guardrail cap: an opening/closing checklist is tens of items;
      // this only bounds a pathological table, never a real checklist.
      take: 500,
      include: { lastDoneBy: { select: { id: true, firstName: true, lastName: true } } },
    });
    const today = localDateString(new Date());
    return {
      date: today,
      items: items.map((item) => ({
        ...item,
        doneToday: item.lastDoneAt !== null && localDateString(item.lastDoneAt) === today,
      })),
    };
  }

  async toggleChecklistItem(id: string, done: boolean, actorId: string) {
    const item = await this.prisma.checklistItem.findFirst({ where: { id, isActive: true } });
    if (!item) throw AppError.notFound('Checklist item');
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.checklistItem.update({
        where: { id },
        data: done
          ? { lastDoneAt: new Date(), lastDoneById: actorId }
          : { lastDoneAt: null, lastDoneById: null },
      });
      await writeAudit(tx, {
        actorId, action: done ? 'checklist.complete' : 'checklist.reopen',
        entityType: 'ChecklistItem', entityId: id, after: { label: item.label, phase: item.phase },
      });
      return u;
    });
    return { ...updated, doneToday: done };
  }

  async createChecklistItem(dto: CreateChecklistItemDto, actorId: string) {
    if (!['OPENING', 'CLOSING'].includes(dto.phase)) {
      throw validationError('phase must be OPENING or CLOSING.', 'phase');
    }
    if (!dto.label?.trim()) throw validationError('label is required.', 'label');
    const max = await this.prisma.checklistItem.aggregate({
      where: { phase: dto.phase }, _max: { sortOrder: true },
    });
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.checklistItem.create({
        data: {
          label: dto.label.trim().slice(0, 300), phase: dto.phase,
          sortOrder: (max._max.sortOrder ?? 0) + 1,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'checklist.create', entityType: 'ChecklistItem',
        entityId: item.id, after: { label: item.label, phase: item.phase },
      });
      return item;
    });
  }
}

@ApiTags('admin-dashboard')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/dashboard')
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @ApiOkTypedEnvelopeResponse(DashboardSummaryResponseDto)
  @Get('summary')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('dashboard.read')
  @ApiOperation({
    summary: 'Dashboard summary (today/yesterday/7d/30d/90d/month/custom, America/New_York; daily time-series + large-party/allergy alerts; financials need reports.read)',
  })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  summary(@CurrentUser() user: AuthenticatedUser, @Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.summary(q, user);
  }

  @ApiOkTypedEnvelopeResponse(DashboardChecklistResponseDto)
  @Get('checklist')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('dashboard.read')
  @ApiOperation({ summary: 'Opening/closing checklist with done-today state' })
  @ApiQuery({ name: 'phase', required: false, example: 'OPENING' })
  checklist(@Query('phase', new ZodValidationPipe(phaseQuerySchema)) phase?: string) {
    return this.service.checklist(phase);
  }

  @ApiOkTypedEnvelopeResponse(ChecklistItemToggleResponseDto)
  @Patch('checklist/:id')
  @ApiOperation({ summary: 'Toggle a checklist item done state for today' })
  @RequirePermissions('checklist.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  toggleChecklist(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(checklistToggleSchema)) dto: ChecklistToggleDto,
  ) {
    return this.service.toggleChecklistItem(id, dto.done !== false, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(ChecklistItemDto)
  @Post('checklist')
  @ApiOperation({ summary: 'Create a checklist item' })
  @RequirePermissions('checklist.manage')
  createChecklist(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createChecklistItemSchema)) dto: CreateChecklistItemDto,
  ) {
    return this.service.createChecklistItem(dto, user.id);
  }
}

@ApiTags('roi')
@ApiErrorEnvelopeResponses()
@Controller()
export class RoiController {
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(RoiResultResponseDto)
  @Post('public/roi/calculate')
  @ApiOperation({ summary: 'Owner ROI calculator (sample-labelled assumptions)' })
  publicCalculate(@Body(new ZodValidationPipe(roiSchema)) dto: RoiDto) {
    return calculateRoi(dto);
  }

  @ApiBearerAuth()
  @RequirePermissions('dashboard.read')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(RoiResultResponseDto)
  @Post('admin/roi/calculate')
  @ApiOperation({ summary: 'Owner ROI calculator (admin, sample-labelled assumptions)' })
  adminCalculate(@Body(new ZodValidationPipe(roiSchema)) dto: RoiDto) {
    return calculateRoi(dto);
  }
}

@Module({
  controllers: [DashboardController, RoiController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
