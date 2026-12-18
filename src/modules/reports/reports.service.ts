/**
 * Reports service — admin reports on revenue, reservations, gift cards,
 * payments and customers. Exception: this file also holds the controller and
 * module, and it reuses dashboard validation for date ranges.
 */
import {
  Controller, Get, Header, Injectable, Module, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiQuery } from '@nestjs/swagger';
import { ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  CustomersReportResponseDto, GiftCardsReportResponseDto,
  PaymentsReportResponseDto, ReservationsReportResponseDto,
  RevenueReportResponseDto,
} from './reports.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import { getSetting } from '../audit-logs/shared.util';
import {
  RangeQueryDto, RECOGNIZED_ORDER_WHERE, sanitizeCommissionRatePercent,
} from '../dashboard/dashboard.service';
import { resolveRange, type ResolvedRange } from './date-range';
import { restaurantTimezone } from '../../config/brand';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  rangeQuerySchema,
} from '../dashboard/dashboard.validation';

function rangeEcho(range: ResolvedRange) {
  return {
    preset: range.preset,
    timezone: range.timezone,
    from: range.from.toISOString(),
    toExclusive: range.to.toISOString(),
    localFrom: range.localFrom,
    localToExclusive: range.localToExclusive,
  };
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async revenue(q: RangeQueryDto) {
    const range = resolveRange({ preset: q.range, from: q.from, to: q.to });
    const where = {
      placedAt: { gte: range.from, lt: range.to },
      ...RECOGNIZED_ORDER_WHERE,
    };
    // Round-3 perf: no separate totals aggregate — the by-type groupBy
    // carries every money sum and totals are summed over its <=2 rows.
    // Day bucketing (round-16 fix): Prisma DateTime columns are
    // `timestamp without time zone` holding UTC wall time, so recover
    // the instant with AT TIME ZONE 'UTC' before converting to the
    // restaurant zone — a single AT TIME ZONE <tz> mis-buckets
    // afternoon/evening rows into the next local day.
    const [daily, byType, refunds, refundsIssued, ordering] = await Promise.all([
      this.prisma.$queryRaw<Array<{
        day: Date; orders: bigint; subtotal: bigint; tax: bigint;
        tips: bigint; total: bigint; commissionable: bigint;
      }>>`
        SELECT date_trunc('day', ("placedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${restaurantTimezone()}) AS day,
               COUNT(*) AS orders,
               COALESCE(SUM("subtotalCents"),0) AS subtotal,
               COALESCE(SUM("taxCents"),0) AS tax,
               COALESCE(SUM("tipCents"),0) AS tips,
               COALESCE(SUM("totalCents"),0) AS total,
               COALESCE(SUM("commissionableBaseCents"),0) AS commissionable
        FROM "Order"
        WHERE "placedAt" >= (${range.from} AT TIME ZONE 'UTC') AND "placedAt" < (${range.to} AT TIME ZONE 'UTC')
          AND status <> 'CANCELLED'
          AND (status IN ('DELIVERED', 'COLLECTED')
               OR "paymentStatus" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'))
        GROUP BY day ORDER BY day ASC`,
      this.prisma.order.groupBy({
        by: ['type'], where, _count: { _all: true },
        _sum: {
          subtotalCents: true, discountCents: true, taxCents: true,
          deliveryFeeCents: true, tipCents: true, giftCardAppliedCents: true,
          pointsValueCents: true, totalCents: true, commissionableBaseCents: true,
        },
      }),
      // Netted refunds join to the ORDER's period (no cross-period
      // double-subtraction) and to recognized orders only, matching
      // the revenue scope (round-16); issued-in-period is a separate
      // cash line.
      this.prisma.refund.aggregate({
        where: {
          status: 'SUCCEEDED',
          order: {
            placedAt: { gte: range.from, lt: range.to },
            ...RECOGNIZED_ORDER_WHERE,
          },
        },
        _count: { _all: true }, _sum: { amountCents: true },
      }),
      this.prisma.refund.aggregate({
        where: { status: 'SUCCEEDED', createdAt: { gte: range.from, lt: range.to } },
        _count: { _all: true }, _sum: { amountCents: true },
      }),
      getSetting(this.prisma, 'ordering.config', {
        commissionRatePercent: 25,
      } as Record<string, unknown>),
    ]);
    const commissionRatePercent = sanitizeCommissionRatePercent(ordering.commissionRatePercent);
    const totalOrders = byType.reduce(
      (n, row) => n + (((row._count as { _all?: number } | undefined)?._all) ?? 0), 0,
    );
    const sumOf = (key: string) => byType.reduce(
      (n, row) => n + ((row._sum as Record<string, number | null> | undefined)?.[key] ?? 0), 0,
    );
    const totals = {
      _count: { _all: totalOrders },
      _sum: {
        subtotalCents: sumOf('subtotalCents'),
        discountCents: sumOf('discountCents'),
        taxCents: sumOf('taxCents'),
        deliveryFeeCents: sumOf('deliveryFeeCents'),
        tipCents: sumOf('tipCents'),
        giftCardAppliedCents: sumOf('giftCardAppliedCents'),
        pointsValueCents: sumOf('pointsValueCents'),
        totalCents: sumOf('totalCents'),
        commissionableBaseCents: sumOf('commissionableBaseCents'),
      },
    };
    const commissionable = totals._sum.commissionableBaseCents;
    return {
      range: rangeEcho(range),
      totals: {
        orders: ((totals._count as { _all?: number } | undefined)?._all ?? 0),
        merchandiseSubtotalCents: totals._sum?.subtotalCents ?? 0,
        discountsCents: totals._sum?.discountCents ?? 0,
        taxCollectedCents: totals._sum?.taxCents ?? 0,
        tipsCents: totals._sum?.tipCents ?? 0,
        deliveryFeesCents: totals._sum?.deliveryFeeCents ?? 0,
        giftCardRedeemedCents: totals._sum?.giftCardAppliedCents ?? 0,
        loyaltyPointsValueCents: totals._sum?.pointsValueCents ?? 0,
        totalChargedCents: totals._sum?.totalCents ?? 0,
        refundsCents: refunds._sum?.amountCents ?? 0,
        refundsCount: ((refunds._count as { _all?: number } | undefined)?._all ?? 0),
        refundsScope: 'refunds belonging to recognized orders placed in this period',
        refundsIssuedInPeriodCents: refundsIssued._sum?.amountCents ?? 0,
        refundsIssuedInPeriodCount: ((refundsIssued._count as { _all?: number } | undefined)?._all ?? 0),
        netAfterRefundsCents: Math.max(
          0, (totals._sum?.totalCents ?? 0) - (refunds._sum?.amountCents ?? 0),
        ),
        scope: 'recognized orders only: paid/refunded or delivered/collected, never unpaid or cancelled',
        commissionableBaseCents: commissionable,
      },
      commissionSavedEstimate: {
        amountCents: Math.round((commissionable * commissionRatePercent) / 100),
        commissionRatePercent,
        formula: `direct-order commissionable base × ${commissionRatePercent}% marketplace-rate assumption (editable in Settings)`,
      },
      byChannel: byType.map((row) => ({
        channel: row.type === 'PICKUP' ? 'direct-pickup' : 'direct-delivery',
        orders: ((row._count as { _all?: number } | undefined)?._all ?? 0),
        totalCents: row._sum?.totalCents ?? 0,
        subtotalCents: row._sum?.subtotalCents ?? 0,
      })),
      daily: daily.map((row) => ({
        day: row.day.toISOString().slice(0, 10),
        orders: Number(row.orders),
        subtotalCents: Number(row.subtotal),
        taxCents: Number(row.tax),
        tipsCents: Number(row.tips),
        totalCents: Number(row.total),
        commissionableBaseCents: Number(row.commissionable),
      })),
      empty: ((totals._count as { _all?: number } | undefined)?._all ?? 0) === 0,
      emptyMessage:
        ((totals._count as { _all?: number } | undefined)?._all ?? 0) === 0
          ? 'No recognized (paid/completed) orders yet in this period — direct orders will appear here once paid or completed.'
          : null,
    };
  }

  async reservations(q: RangeQueryDto) {
    const range = resolveRange({ preset: q.range, from: q.from, to: q.to });
    const where = { startsAt: { gte: range.from, lt: range.to } };
    // Totals are derived from byStatus below (no separate aggregate).
    const [byStatus, bySource, daily] = await Promise.all([
      this.prisma.reservation.groupBy({
        by: ['status'], where, _count: { _all: true }, _sum: { partySize: true },
      }),
      this.prisma.reservation.groupBy({
        by: ['source'], where, _count: { _all: true }, _sum: { partySize: true },
      }),
      this.prisma.$queryRaw<Array<{ day: Date; reservations: bigint; covers: bigint }>>`
        SELECT date_trunc('day', ("startsAt" AT TIME ZONE 'UTC') AT TIME ZONE ${restaurantTimezone()}) AS day,
               COUNT(*) AS reservations,
               COALESCE(SUM("partySize"),0) AS covers
        FROM "Reservation"
        WHERE "startsAt" >= (${range.from} AT TIME ZONE 'UTC') AND "startsAt" < (${range.to} AT TIME ZONE 'UTC')
        GROUP BY day ORDER BY day ASC`,
    ]);
    const totals = {
      _count: {
        _all: byStatus.reduce(
          (n, r) => n + (((r._count as { _all?: number } | undefined)?._all) ?? 0), 0,
        ),
      },
      _sum: { partySize: byStatus.reduce((n, r) => n + (r._sum?.partySize ?? 0), 0) },
    };
    const noShows = byStatus.find((r) => r.status === 'NO_SHOW')?._count?._all ?? 0;
    const completed = byStatus.find((r) => r.status === 'COMPLETED')?._count?._all ?? 0;
    return {
      range: rangeEcho(range),
      scope: 'reservations starting in range (startsAt); covers include cancelled/no-show in byStatus, totalCovers is all statuses',
      totalReservations: ((totals._count as { _all?: number } | undefined)?._all ?? 0),
      totalCovers: totals._sum?.partySize ?? 0,
      noShowRatePercent:
        completed + noShows === 0
          ? null
          : Math.round((noShows / (completed + noShows)) * 1000) / 10,
      byStatus: byStatus.map((r) => ({
        status: r.status, count: ((r._count as { _all?: number } | undefined)?._all ?? 0), covers: r._sum?.partySize ?? 0,
      })),
      bySource: bySource.map((r) => ({
        source: r.source, count: ((r._count as { _all?: number } | undefined)?._all ?? 0), covers: r._sum?.partySize ?? 0,
      })),
      daily: daily.map((row) => ({
        day: row.day.toISOString().slice(0, 10),
        reservations: Number(row.reservations),
        covers: Number(row.covers),
      })),
    };
  }

  async giftCards(q: RangeQueryDto) {
    const range = resolveRange({ preset: q.range, from: q.from, to: q.to });
    // Liability is derived from byStatus below (no separate aggregate).
    const [byType, byStatus] = await Promise.all([
      this.prisma.giftCardTransaction.groupBy({
        by: ['type'],
        where: { createdAt: { gte: range.from, lt: range.to } },
        _count: { _all: true },
        _sum: { amountCents: true },
      }),
      this.prisma.giftCard.groupBy({
        by: ['status'],
        _count: { _all: true },
        _sum: { balanceCents: true, initialAmountCents: true },
      }),
    ]);
    const liabilityRows = byStatus.filter(
      (row) => row.status === 'ACTIVE' || row.status === 'PARTIALLY_REDEEMED',
    );
    const liability = {
      _sum: {
        balanceCents: liabilityRows.reduce((n, r) => n + (r._sum?.balanceCents ?? 0), 0),
      },
      _count: {
        _all: liabilityRows.reduce(
          (n, r) => n + (((r._count as { _all?: number } | undefined)?._all) ?? 0), 0,
        ),
      },
    };
    const sold = byType.find((t) => t.type === 'ISSUE');
    const redeemed = byType.find((t) => t.type === 'REDEEM');
    return {
      range: rangeEcho(range),
      soldCount: sold?._count?._all ?? 0,
      soldCents: sold?._sum?.amountCents ?? 0,
      redeemedCount: redeemed?._count?._all ?? 0,
      redeemedCents: Math.abs(redeemed?._sum?.amountCents ?? 0),
      adjustmentsCents:
        byType.find((t) => t.type === 'ADJUSTMENT')?._sum?.amountCents ?? 0,
      refundsCents: byType.find((t) => t.type === 'REFUND')?._sum?.amountCents ?? 0,
      outstandingLiabilityCents: liability._sum?.balanceCents ?? 0,
      activeCards: ((liability._count as { _all?: number } | undefined)?._all ?? 0),
      byStatus: byStatus.map((s) => ({
        status: s.status, count: ((s._count as { _all?: number } | undefined)?._all ?? 0),
        balanceCents: s._sum?.balanceCents ?? 0,
        initialAmountCents: s._sum?.initialAmountCents ?? 0,
      })),
      scope: 'sold/redeemed: transactions in range; byStatus/liability: current all-time',
      note: 'Sales are a liability until redeemed; revenue is recognised on redemption.',
    };
  }

  async payments(q: RangeQueryDto) {
    const range = resolveRange({ preset: q.range, from: q.from, to: q.to });
    const where = { createdAt: { gte: range.from, lt: range.to } };
    const [byPurposeStatus, byProvider, refunds] = await Promise.all([
      this.prisma.payment.groupBy({
        by: ['purpose', 'status'], where,
        _count: { _all: true }, _sum: { amountCents: true },
      }),
      this.prisma.payment.groupBy({
        by: ['provider', 'status'], where,
        _count: { _all: true }, _sum: { amountCents: true },
      }),
      this.prisma.refund.groupBy({
        by: ['status'], where,
        _count: { _all: true }, _sum: { amountCents: true },
      }),
    ]);
    return {
      range: rangeEcho(range),
      scope: 'payment/refund rows created in range, all purposes and statuses',
      byPurpose: byPurposeStatus.map((p) => ({
        purpose: p.purpose, status: p.status,
        count: ((p._count as { _all?: number } | undefined)?._all ?? 0), amountCents: p._sum?.amountCents ?? 0,
      })),
      byProvider: byProvider.map((p) => ({
        provider: p.provider, status: p.status,
        count: ((p._count as { _all?: number } | undefined)?._all ?? 0), amountCents: p._sum?.amountCents ?? 0,
      })),
      refunds: refunds.map((r) => ({
        status: r.status, count: ((r._count as { _all?: number } | undefined)?._all ?? 0), amountCents: r._sum?.amountCents ?? 0,
      })),
    };
  }

  async customers(q: RangeQueryDto, actor?: Pick<AuthenticatedUser, 'permissions'>) {
    // Top-spender emails need customers.read on top of reports.read.
    const emailVisible = actor?.permissions.includes('customers.read') ?? false;
    const range = resolveRange({ preset: q.range, from: q.from, to: q.to });
    const [newCustomers, totalCustomers, repeatGuests, topSpenders, loyalty] =
      await Promise.all([
        this.prisma.user.count({
          where: {
            role: 'CUSTOMER', deletedAt: null,
            createdAt: { gte: range.from, lt: range.to },
          },
        }),
        this.prisma.user.count({ where: { role: 'CUSTOMER', deletedAt: null } }),
        this.prisma.customerProfile.count({ where: { visitCount: { gte: 2 }, user: { role: 'CUSTOMER', deletedAt: null } } }),
        this.prisma.customerProfile.findMany({
          where: { user: { role: 'CUSTOMER', deletedAt: null } },
          orderBy: { lifetimeSpendCents: 'desc' },
          take: 20,
          select: {
            visitCount: true, lifetimeSpendCents: true, lastVisitAt: true,
            user: { select: { id: true, firstName: true, lastName: true, email: true } },
          },
        }),
        // Round-16 fix: was unfiltered, so anonymized customers
        // (deletedAt set, loyalty balance retained by the scrub) and
        // any staff account inflated members/outstanding points,
        // contradicting the scope note below.
        this.prisma.loyaltyAccount.aggregate({
          where: { user: { role: 'CUSTOMER', deletedAt: null } },
          _sum: { pointsBalance: true, lifetimePoints: true },
          _count: { _all: true },
        }),
      ]);
    return {
      range: rangeEcho(range),
      scope: 'newCustomers: created in range; total/repeat/loyalty/topSpenders: current all-time, anonymized customers excluded',
      newCustomers,
      totalCustomers,
      repeatGuests,
      repeatGuestPercent:
        totalCustomers === 0
          ? null
          : Math.round((repeatGuests / totalCustomers) * 1000) / 10,
      loyalty: {
        members: ((loyalty._count as { _all?: number } | undefined)?._all ?? 0),
        outstandingPoints: loyalty._sum?.pointsBalance ?? 0,
        lifetimePoints: loyalty._sum?.lifetimePoints ?? 0,
      },
      topSpenders: topSpenders.map((p) => ({
        userId: p.user.id,
        name: [p.user.firstName, p.user.lastName].filter(Boolean).join(' '),
        email: emailVisible ? p.user.email : null,
        visitCount: p.visitCount,
        lifetimeSpendCents: p.lifetimeSpendCents,
        lastVisitAt: p.lastVisitAt,
      })),
    };
  }
}

@ApiTags('admin-reports')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/reports')
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @ApiOkTypedEnvelopeResponse(RevenueReportResponseDto)
  @Get('revenue')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('reports.read')
  @ApiOperation({ summary: 'Revenue report (daily series, channel, commission-saved estimate)' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  revenue(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.revenue(q);
  }

  @ApiOkTypedEnvelopeResponse(ReservationsReportResponseDto)
  @Get('reservations')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Reservations report (covers, no-show rate, sources)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  reservations(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.reservations(q);
  }

  @ApiOkTypedEnvelopeResponse(GiftCardsReportResponseDto)
  @Get('gift-cards')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Gift-card report (sold, redeemed, outstanding liability)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  giftCards(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.giftCards(q);
  }

  @ApiOkTypedEnvelopeResponse(PaymentsReportResponseDto)
  @Get('payments')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Payments report (by purpose/status, refunds)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  payments(@Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.payments(q);
  }

  @ApiOkTypedEnvelopeResponse(CustomersReportResponseDto)
  @Get('customers')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Customers report (segments, repeat rate)' })
  @RequirePermissions('reports.read')
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  customers(@CurrentUser() user: AuthenticatedUser, @Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto) {
    return this.service.customers(q, user);
  }
}

@Module({
  controllers: [ReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
