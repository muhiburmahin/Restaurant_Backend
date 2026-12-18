/**
 * Loyalty service — guests earn and spend points; admins set the rules,
 * tiers and member balances. Exception: this file also holds the DTOs,
 * controllers and module.
 */
import {
  Body, Controller, Get, HttpCode, HttpStatus, Injectable, Logger, Module,
  OnModuleInit, Optional, Param, Patch, Post, Query,
} from '@nestjs/common';
import { formatCents } from '../../common/utils/money.util';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiProperty, ApiPropertyOptional, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  AdjustLoyaltyResponseDto,
  LoyaltyMemberDetailResponseDto,
  LoyaltyMemberListResponseDto,
  LoyaltyRulesResponseDto,
  LoyaltyTransactionListResponseDto,
  MyLoyaltyResponseDto,
  RedeemQuoteResponseDto,
} from './loyalty-response.dto';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Prisma, type LoyaltyTier } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AuthenticatedOnly } from '../../common/decorators/authenticated-only.decorator';
import { ListQueryDto, parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { JobsService } from '../../common/jobs/jobs.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import { restaurantTimezone } from '../../config/brand';
import {
  getSetting, putSetting, validationError, writeAudit,
} from '../audit-logs/shared.util';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  adjustLoyaltySchema,
  loyaltyConfigSchema,
  membersQuerySchema,
  plainListQuerySchema,
  redeemQuoteSchema,
} from './loyalty.validation';

export interface LoyaltyConfig {
  earnPointsPerDollar: number;
  redeemPoints: number;
  redeemValueCents: number;
  welcomePoints: number;
  birthdayPoints: number;
  tiers: Array<{ name: LoyaltyTier; minLifetimePoints: number }>;
  [key: string]: unknown;
}
export const LOYALTY_DEFAULTS: LoyaltyConfig = {
  earnPointsPerDollar: 1,
  redeemPoints: 500,
  redeemValueCents: 2500,
  welcomePoints: 100,
  birthdayPoints: 100,
  tiers: [
    { name: 'MEMBER', minLifetimePoints: 0 },
    { name: 'REGULAR', minLifetimePoints: 1000 },
    { name: 'VIP', minLifetimePoints: 5000 },
  ],
};

/**
 * Round 41C: bounded birthday catch-up. The job ticks every minute,
 * but if it (or the whole API) is down on a member's birthday the
 * reward was previously lost for that year. Each run now also
 * covers the previous 7 restaurant-timezone celebration dates, so
 * an outage of up to a week still grants the missed reward.
 * 7 days matches the codebase's other bounded windows (gift-card
 * issue lookback, scheduled-order horizon, payment-reconciliation
 * alert) and covers a long weekend plus a holiday closure without
 * turning January into a sweep of last year's birthdays: anything
 * older than 7 days is deliberately not granted. Dedupe is still
 * the per-year BIRTHDAY transaction (see grantBirthdayRewards), so
 * normal daily running never double-grants — the extra dates are
 * no-op rescans for members already rewarded.
 */
export const BIRTHDAY_CATCH_UP_DAYS = 7;

export interface BirthdayWindowDate {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Celebration dates covered by one run: today plus the previous
 * `catchUpDays` dates, oldest first. Input is the restaurant-
 * timezone (New York) calendar date; Date.UTC normalisation handles
 * month/year wrap (e.g. Jan 3 minus 7 days = Dec 27, previous year)
 * and leap Februaries. Dates are celebration dates, so a Feb-29
 * birthday in a non-leap year is represented by Mar 1 (handled in
 * birthdayRewardYearFor / the SQL Feb-29 clause), never by a
 * non-existent Feb 29.
 */
export function birthdayCelebrationWindow(
  year: number,
  month: number,
  day: number,
  catchUpDays: number = BIRTHDAY_CATCH_UP_DAYS,
): BirthdayWindowDate[] {
  const dates: BirthdayWindowDate[] = [];
  for (let back = catchUpDays; back >= 0; back--) {
    const d = new Date(Date.UTC(year, month - 1, day - back));
    dates.push({
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
    });
  }
  return dates;
}

/**
 * Which reward year a member matched by the window belongs to, or
 * null if their birth month/day has no celebration date in it.
 * Year-boundary rule: the reward year is the year OF THE
 * CELEBRATION DATE, not of the run. A Dec 31, 2026 birthday caught
 * up on Jan 3, 2027 grants "Birthday reward 2026" — deduped against
 * any on-the-day 2026 grant and never consuming the Dec 2027
 * reward. A Jan birthday caught up later in January grants the
 * current year. Feb-29 members celebrate Mar 1 in non-leap years,
 * so their reward year is that Mar 1's year; in leap years Feb 29
 * itself must be in the window.
 */
export function birthdayRewardYearFor(
  birthMonth: number,
  birthDay: number,
  window: BirthdayWindowDate[],
): number | null {
  const direct = window.find(
    (d) => d.month === birthMonth && d.day === birthDay,
  );
  if (direct) return direct.year;
  if (birthMonth === 2 && birthDay === 29) {
    const mar1 = window.find(
      (d) => d.month === 3 && d.day === 1 && !isLeapYear(d.year),
    );
    if (mar1) return mar1.year;
  }
  return null;
}

/** Pure maths (unit-tested): 1 pt per whole $1 by default. */
export function pointsForSpend(eligibleCents: number, earnPointsPerDollar = 1): number {
  if (eligibleCents <= 0) return 0;
  const rate = Math.min(100, Math.max(0, Math.trunc(earnPointsPerDollar) || 0));
  return Math.floor(eligibleCents / 100) * rate;
}

const TIER_RANK: Record<LoyaltyTier, number> = { MEMBER: 0, REGULAR: 1, VIP: 2 };

/**
 * Round-10: inverted/duplicated tier ladders previously made
 * everyone VIP (or stranded members) depending on array order.
 */
export function isValidTierLadder(
  tiers: Array<{ name: LoyaltyTier; minLifetimePoints: number }>,
): boolean {
  // Partial ladders are a supported admin choice (e.g. MEMBER+VIP
  // only); what is never valid is a duplicate rung, a MEMBER rung
  // above 0, a non-MEMBER rung at 0, or thresholds that do not
  // strictly increase with rank (inverted ladder = everyone VIP).
  if (tiers.length === 0 || tiers.length > 3) return false;
  const byName = new Map(tiers.map((t) => [t.name, t.minLifetimePoints]));
  if (byName.size !== tiers.length) return false;
  if (byName.has('MEMBER') && byName.get('MEMBER') !== 0) return false;
  const ranked = [...tiers].sort((a, b) => TIER_RANK[a.name] - TIER_RANK[b.name]);
  return ranked.every(
    (t, i) =>
      (t.name === 'MEMBER' || t.minLifetimePoints > 0) &&
      (i === 0 || t.minLifetimePoints > ranked[i - 1]!.minLifetimePoints),
  );
}

export function redeemValueCents(
  points: number,
  config: Pick<LoyaltyConfig, 'redeemPoints' | 'redeemValueCents'> = LOYALTY_DEFAULTS,
): number {
  if (!Number.isInteger(points) || points <= 0) {
    throw validationError('points must be a positive whole number.', 'points');
  }
  if (points % config.redeemPoints !== 0) {
    throw validationError(
      `Points are redeemed in blocks of ${config.redeemPoints} (${config.redeemPoints} pts = ${formatCents(config.redeemValueCents)}).`,
      'points',
    );
  }
  return (points / config.redeemPoints) * config.redeemValueCents;
}

/** Validate JSON-config money/count values; fall back per field. */
export function sanitizeLoyaltyConfig(
  raw: Record<string, unknown>,
  defaults: LoyaltyConfig = LOYALTY_DEFAULTS,
): LoyaltyConfig {
  const intIn = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
      ? v
      : fallback;
  const tiers = Array.isArray(raw.tiers)
    ? (raw.tiers as Array<Record<string, unknown>>)
        .filter(
          (t) =>
            ['MEMBER', 'REGULAR', 'VIP'].includes(String(t.name)) &&
            typeof t.minLifetimePoints === 'number' &&
            Number.isInteger(t.minLifetimePoints) &&
            (t.minLifetimePoints as number) >= 0 &&
            (t.minLifetimePoints as number) <= 10_000_000,
        )
        .map((t) => ({
          name: t.name as LoyaltyTier,
          minLifetimePoints: t.minLifetimePoints as number,
        }))
    : [];
  return {
    ...defaults,
    earnPointsPerDollar: intIn(raw.earnPointsPerDollar, defaults.earnPointsPerDollar, 0, 100),
    redeemPoints: intIn(raw.redeemPoints, defaults.redeemPoints, 1, 1_000_000),
    redeemValueCents: intIn(raw.redeemValueCents, defaults.redeemValueCents, 1, 1_000_000),
    welcomePoints: intIn(raw.welcomePoints, defaults.welcomePoints, 0, 100_000),
    birthdayPoints: intIn(raw.birthdayPoints, defaults.birthdayPoints, 0, 100_000),
    tiers: isValidTierLadder(tiers) ? tiers : defaults.tiers,
  };
}

export function tierForLifetime(
  lifetimePoints: number,
  tiers: LoyaltyConfig['tiers'] = LOYALTY_DEFAULTS.tiers,
): LoyaltyTier {
  // Highest threshold met; equal thresholds resolve to the highest
  // rank, never to whichever row happened to be first in the array.
  const sorted = [...tiers].sort(
    (a, b) =>
      b.minLifetimePoints - a.minLifetimePoints ||
      TIER_RANK[b.name] - TIER_RANK[a.name],
  );
  return sorted.find((t) => lifetimePoints >= t.minLifetimePoints)?.name ?? 'MEMBER';
}

export class MembersQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) tier?: string;
}
export class RedeemQuoteDto {
  @ApiProperty({ example: 500, type: 'integer', minimum: 1, maximum: 1000000 })
  @IsInt() @Min(1) @Max(1000000, { message: 'points must be at most 1,000,000' }) points!: number;
}
export class AdjustLoyaltyDto {
  @ApiProperty({ example: 250, type: 'integer', minimum: -1000000, maximum: 1000000 })
  @IsInt() @Min(-1000000, { message: 'deltaPoints must be at least -1,000,000' }) @Max(1000000, { message: 'deltaPoints must be at most 1,000,000' }) deltaPoints!: number;
  @ApiProperty({ example: 'Points restored after a missed accrual on order EO-1001.', maxLength: 500 })
  @IsString() @MaxLength(500) reason!: string;
}
export class LoyaltyTierDto {
  @ApiProperty({ example: 'Regular' })
  @IsString() @MaxLength(120) name!: string;
  @ApiProperty({ example: 1000, type: 'integer', minimum: 0, maximum: 10000000 })
  @IsInt() @Min(0) @Max(10000000, { message: 'minLifetimePoints must be at most 10,000,000' }) minLifetimePoints!: number;
}
export class LoyaltyConfigDto {
  @ApiPropertyOptional({ example: 1, type: 'integer', minimum: 1, maximum: 100 })
  @IsOptional() @IsInt() @Min(1) @Max(100) earnPointsPerDollar?: number;
  @ApiPropertyOptional({ example: 500, type: 'integer', minimum: 1, maximum: 1000000 })
  @IsOptional() @IsInt() @Min(1) @Max(1000000, { message: 'redeemPoints must be at most 1,000,000' }) redeemPoints?: number;
  @ApiPropertyOptional({ example: 500, type: 'integer', minimum: 1, maximum: 1000000 })
  @IsOptional() @IsInt() @Min(1, { message: 'redeemValueCents must be at least $0.01' }) @Max(1000000, { message: 'redeemValueCents must be at most $10,000.00' }) redeemValueCents?: number;
  @ApiPropertyOptional({ example: 100, type: 'integer', minimum: 0, maximum: 100000 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'welcomePoints must be at most 100,000' }) welcomePoints?: number;
  @ApiPropertyOptional({ example: 200, type: 'integer', minimum: 0, maximum: 100000 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'birthdayPoints must be at most 100,000' }) birthdayPoints?: number;
  @ApiPropertyOptional({ example: [{ name: 'Regular', minLifetimePoints: 1000 }], type: [LoyaltyTierDto], maxItems: 10 })
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true })
  @Type(() => LoyaltyTierDto) tiers?: LoyaltyTierDto[];
}

@Injectable()
export class LoyaltyService implements OnModuleInit {
  private readonly logger = new Logger(LoyaltyService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly jobs?: JobsService,
    @Optional() private readonly outbox?: OutboxService,
  ) {}

  // Round 37C: re-init guard. Jobs register by name (overwrite),
  // but outbox handlers are fresh closures each init and dedupe
  // only by identity — a second init double-delivered every event.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    this.jobs?.register('loyalty.birthday-rewards', async (now) => {
      const result = await this.grantBirthdayRewards(now);
      if (result.granted) this.logger.log(`Birthday rewards granted: ${result.granted}`);
    });
    // Round-10: these events were emitted with NO handler, so every
    // completed reservation/order dead-lettered after 5 retries and
    // reservation earn never granted a point. Reservation earn is on
    // the deposit credit applied to the bill at completion; order
    // earn is already granted inside the completion transaction, so
    // its event is an acknowledgement only (never double-grant).
    this.outbox?.registerHandler('loyalty.earn_reservation', async (event) => {
      // Round 50B payload distrust: the payload's userId +
      // depositCreditCents were trusted outright, so a poisoned row
      // could over-grant points to the wrong user (ids/numbers, so
      // anonymize's identity scan cannot dead-letter it). The
      // payload is now ignored entirely — the reservation is the
      // event aggregate, and recipient + earn basis derive from DB
      // state at drain time, so legacy payloads carrying the old
      // fields process identically with those fields ignored.
      // Creation (reservations-admin, outside this round's scope)
      // still enqueues {reservationId, userId, depositCreditCents};
      // stripping it to ids there is a flagged residual, harmless
      // now that nothing reads it.
      const reservationId = event.aggregateId;
      const reservation = await this.prisma.reservation.findUnique({
        where: { id: reservationId },
        select: { status: true, userId: true },
      });
      // Missing/ineligible rows refuse visibly (throw -> retry ->
      // dead-letter) instead of silently granting or dropping:
      // creation only enqueues on the COMPLETED transition for a
      // signed-in guest, and COMPLETED is terminal, so anything
      // else is a poisoned/corrupt event. A zero earn basis is
      // NOT ineligible — creation enqueues even with no deposit —
      // so it stays a no-op success below.
      if (!reservation) {
        throw new Error(
          `loyalty.earn_reservation for reservation ${reservationId} refused: reservation is missing.`,
        );
      }
      if (reservation.status !== 'COMPLETED' || !reservation.userId) {
        throw new Error(
          `loyalty.earn_reservation for reservation ${reservationId} refused: `
          + `status=${reservation.status}, userId ${reservation.userId ? 'present' : 'absent'}; `
          + 'only a completed signed-in reservation earns.',
        );
      }
      const eligibleCents = await this.reservationDepositCreditCents(reservationId);
      if (eligibleCents <= 0) return;
      await this.earn({
        userId: reservation.userId,
        eligibleCents,
        type: 'EARN_RESERVATION',
        reservationId,
        reason: 'Reservation completed: deposit applied',
      });
    });
    // Round 50B: earn_order grants nothing here (points are granted
    // inside the order-completion transaction), so its payload —
    // code/userId/points/balanceAfter at the orders creation site,
    // outside this round's scope — is already fully distrusted by
    // being unread. Stripping the code credential at creation is a
    // flagged residual for an orders round.
    this.outbox?.registerHandler('loyalty.earn_order', async () => undefined);
  }

  /**
   * Round 50B: earn basis for a completed reservation, derived
   * from payment/ledger state — captured deposit (DEPOSIT_HELD /
   * PAID / PARTIALLY_REFUNDED) net of succeeded refunds, minus
   * recorded forfeits (reservation.deposit_forfeited outbox
   * ledger). Mirrors ReservationDepositService.depositCreditCents
   * exactly; duplicated here rather than imported so loyalty does
   * not take a module dependency on reservations for one sum.
   * Deriving at drain time means a deposit refunded between
   * completion and drain earns on what was actually kept/applied,
   * never on the creation-time snapshot a poisoned payload could
   * inflate.
   */
  private async reservationDepositCreditCents(
    reservationId: string,
  ): Promise<number> {
    const [payments, forfeits] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          reservationId,
          purpose: 'RESERVATION_DEPOSIT',
          status: { in: ['DEPOSIT_HELD', 'PAID', 'PARTIALLY_REFUNDED'] },
        },
        // Round 55C: only the amounts feed the sum; full payment +
        // refund rows (providerMeta JSON included) were fetched
        // per earn event.
        select: {
          amountCents: true,
          refunds: {
            where: { status: 'SUCCEEDED' },
            select: { amountCents: true },
          },
        },
      }),
      this.prisma.outboxEvent.findMany({
        where: {
          aggregateId: reservationId,
          eventType: 'reservation.deposit_forfeited',
        },
        select: { payload: true },
      }),
    ]);
    const paid = payments.reduce(
      (sum, p) =>
        sum + p.amountCents - p.refunds.reduce((s, r) => s + r.amountCents, 0),
      0,
    );
    const forfeited = forfeits.reduce((sum, e) => {
      const amount = (e.payload as { amountCents?: unknown } | null)?.amountCents;
      // Round 54C: mirror the deposit ledger guard — only
      // positive integer cents (the only shape enqueueForfeit
      // writes) count; a negative poisoned amount previously
      // inflated the earn basis past what was captured.
      return sum
        + (typeof amount === 'number' && Number.isInteger(amount) && amount > 0
          ? amount
          : 0);
    }, 0);
    return Math.max(0, paid - forfeited);
  }

  async getConfig(): Promise<LoyaltyConfig> {
    const raw = await getSetting(this.prisma, 'loyalty.config', LOYALTY_DEFAULTS);
    return sanitizeLoyaltyConfig(raw as Record<string, unknown>);
  }

  /**
   * Guest-facing rules for the loyalty marketing page: exactly the
   * admin-editable earn/redeem/welcome/birthday values + tier ladder
   * (sanitized config), never any member data. Signed-in balance lives
   * on account/loyalty; this lets guests see the rules before joining.
   */
  async publicRules() {
    const config = await this.getConfig();
    return {
      earnPointsPerDollar: config.earnPointsPerDollar,
      redeemPoints: config.redeemPoints,
      redeemValueCents: config.redeemValueCents,
      welcomePoints: config.welcomePoints,
      birthdayPoints: config.birthdayPoints,
      tiers: [...config.tiers]
        .sort((a, b) => a.minLifetimePoints - b.minLifetimePoints)
        .map((t) => ({ name: t.name, minLifetimePoints: t.minLifetimePoints })),
    };
  }

  /** Get or create the account; a brand-new account receives welcome points. */
  async getOrCreateAccount(userId: string) {
    const existing = await this.prisma.loyaltyAccount.findUnique({ where: { userId } });
    if (existing) return existing;
    const config = await this.getConfig();
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`loyalty-account:${userId}`}))`;
        const raced = await tx.loyaltyAccount.findUnique({ where: { userId } });
        if (raced) return raced;
        return tx.loyaltyAccount.create({
          data: {
            userId,
            pointsBalance: config.welcomePoints,
            lifetimePoints: config.welcomePoints,
            tier: tierForLifetime(config.welcomePoints, config.tiers),
            transactions: {
              create: {
                type: 'WELCOME',
                points: config.welcomePoints,
                balanceAfter: config.welcomePoints,
                reason: 'Welcome points',
              },
            },
          },
        });
      });
    } catch (err) {
      // Unique userId race lost outside the lock: return the winner.
      if ((err as { code?: string }).code === 'P2002') {
        return this.prisma.loyaltyAccount.findUniqueOrThrow({ where: { userId } });
      }
      throw err;
    }
  }

  async myAccount(userId: string) {
    const [account, config] = await Promise.all([
      this.getOrCreateAccount(userId),
      this.getConfig(),
    ]);
    const nextTier = [...config.tiers]
      .sort((a, b) => a.minLifetimePoints - b.minLifetimePoints)
      .find((t) => t.minLifetimePoints > account.lifetimePoints);
    return {
      pointsBalance: account.pointsBalance,
      lifetimePoints: account.lifetimePoints,
      tier: account.tier,
      nextTier: nextTier
        ? { name: nextTier.name, pointsToGo: nextTier.minLifetimePoints - account.lifetimePoints }
        : null,
      rules: {
        earnPointsPerDollar: config.earnPointsPerDollar,
        redeemPoints: config.redeemPoints,
        redeemValueCents: config.redeemValueCents,
        welcomePoints: config.welcomePoints,
        birthdayPoints: config.birthdayPoints,
      },
      redeemableValueCents:
        Math.floor(account.pointsBalance / config.redeemPoints) * config.redeemValueCents,
      // Round 17: a zero balance is a full block away (0 % block is
      // 0, which read as "no points needed").
      pointsToNextReward:
        account.pointsBalance > 0 &&
        account.pointsBalance % config.redeemPoints === 0
          ? 0
          : config.redeemPoints - (account.pointsBalance % config.redeemPoints),
    };
  }

  async myTransactions(userId: string, q: ListQueryDto) {
    const account = await this.getOrCreateAccount(userId);
    const [items, total] = await Promise.all([
      this.prisma.loyaltyTransaction.findMany({
        where: { accountId: account.id },
        orderBy: parseSort(q.sort, ['createdAt', 'points']),
        skip: q.skip, take: q.take,
      }),
      this.prisma.loyaltyTransaction.count({ where: { accountId: account.id } }),
    ]);
    return paginate(items, total, q.page, q.limit);
  }

  async redeemQuote(userId: string, points: number) {
    const [account, config] = await Promise.all([
      this.getOrCreateAccount(userId),
      this.getConfig(),
    ]);
    const valueCents = redeemValueCents(points, config);
    if (points > account.pointsBalance) {
      throw AppError.conflict(
        `You have ${account.pointsBalance} points; ${points} points cannot be redeemed.`,
      );
    }
    return {
      points,
      valueCents,
      balanceAfter: account.pointsBalance - points,
      note: 'Points are applied at checkout; this quote does not spend them.',
    };
  }

  /**
   * Earn points for a completed order/reservation/event (orders module calls
   * this). Row-locked; ledger reconciles with the cached balance.
   */
  async earn(params: {
    userId: string;
    eligibleCents: number;
    type?: 'EARN_ORDER' | 'EARN_RESERVATION' | 'EARN_EVENT';
    orderId?: string;
    reservationId?: string;
    reason?: string;
  }): Promise<{ pointsEarned: number; pointsBalance: number; tier: LoyaltyTier }> {
    const config = await this.getConfig();
    const points = pointsForSpend(params.eligibleCents, config.earnPointsPerDollar);
    const account = await this.getOrCreateAccount(params.userId);
    if (points === 0) {
      return { pointsEarned: 0, pointsBalance: account.pointsBalance, tier: account.tier };
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`;
      const locked = await tx.loyaltyAccount.findUniqueOrThrow({ where: { id: account.id } });
      if (params.orderId || params.reservationId) {
        const prior = await tx.loyaltyTransaction.findFirst({
          where: {
            accountId: account.id,
            type: params.type ?? 'EARN_ORDER',
            ...(params.orderId ? { orderId: params.orderId } : {}),
            ...(params.reservationId ? { reservationId: params.reservationId } : {}),
          },
        });
        if (prior) {
          return {
            pointsEarned: prior.points,
            pointsBalance: locked.pointsBalance,
            tier: locked.tier,
          };
        }
      }
      const balanceAfter = locked.pointsBalance + points;
      const lifetimePoints = locked.lifetimePoints + points;
      const tier = tierForLifetime(lifetimePoints, config.tiers);
      await tx.loyaltyAccount.update({
        where: { id: account.id },
        data: { pointsBalance: balanceAfter, lifetimePoints, tier },
      });
      await tx.loyaltyTransaction.create({
        data: {
          accountId: account.id,
          type: params.type ?? 'EARN_ORDER',
          points,
          balanceAfter,
          orderId: params.orderId ?? null,
          reservationId: params.reservationId ?? null,
          reason: params.reason ?? null,
        },
      });
      return { pointsEarned: points, pointsBalance: balanceAfter, tier };
    });
  }

  /** Spend points at checkout (orders module). Row-locked, never negative. */
  async redeem(params: {
    userId: string;
    points: number;
    orderId?: string;
  }): Promise<{ pointsRedeemed: number; valueCents: number; pointsBalance: number }> {
    const config = await this.getConfig();
    const valueCents = redeemValueCents(params.points, config);
    const account = await this.getOrCreateAccount(params.userId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`;
      const locked = await tx.loyaltyAccount.findUniqueOrThrow({ where: { id: account.id } });
      if (params.orderId) {
        const prior = await tx.loyaltyTransaction.findFirst({
          where: { accountId: account.id, orderId: params.orderId, type: 'REDEEM' },
        });
        if (prior) {
          // Replay: report the ORIGINAL redemption, not the retry's
          // requested amount — otherwise a retry asking for more points
          // would be told the extra value was redeemed when it was not.
          // Proportional fallback if the redeem block size changed
          // since the original redemption (value was not stored).
          const priorPoints = -prior.points;
          return {
            pointsRedeemed: priorPoints,
            valueCents: priorPoints % config.redeemPoints === 0
              ? redeemValueCents(priorPoints, config)
              : Math.round((priorPoints * config.redeemValueCents) / config.redeemPoints),
            pointsBalance: locked.pointsBalance,
          };
        }
      }
      if (params.points > locked.pointsBalance) {
        throw AppError.conflict(
          `Loyalty balance is ${locked.pointsBalance} points; cannot redeem ${params.points}.`,
        );
      }
      const balanceAfter = locked.pointsBalance - params.points;
      await tx.loyaltyAccount.update({
        where: { id: account.id },
        data: { pointsBalance: balanceAfter },
      });
      await tx.loyaltyTransaction.create({
        data: {
          accountId: account.id, type: 'REDEEM', points: -params.points,
          balanceAfter, orderId: params.orderId ?? null,
          reason: params.orderId ? `Redeemed on order ${params.orderId}` : 'Redeemed',
        },
      });
      return { pointsRedeemed: params.points, valueCents, pointsBalance: balanceAfter };
    });
  }

  /**
   * Birthday reward job hook: once per member per year, on their
   * birthday — plus bounded catch-up (round 41C): if the job was
   * down, birthdays from the previous BIRTHDAY_CATCH_UP_DAYS
   * restaurant-timezone dates are granted on the next run, deduped
   * per celebration year. See birthdayRewardYearFor for the
   * year-boundary rule.
   */
  async grantBirthdayRewards(now = new Date()): Promise<{ granted: number }> {
    const config = await this.getConfig();
    if (config.birthdayPoints <= 0) return { granted: 0 };
    const ny = new Intl.DateTimeFormat('en-US', {
      timeZone: restaurantTimezone(), month: 'numeric', day: 'numeric', year: 'numeric',
    }).formatToParts(now);
    const month = Number(ny.find((p) => p.type === 'month')?.value);
    const day = Number(ny.find((p) => p.type === 'day')?.value);
    const year = Number(ny.find((p) => p.type === 'year')?.value);
    // Round 41C: today + previous 7 NY dates, oldest first. The
    // window carries each date's own year, so a window crossing
    // Jan 1 still attributes December birthdays to the old year.
    const window = birthdayCelebrationWindow(year, month, day);
    const pastDates = window.slice(0, -1);
    let granted = 0;
    // Round 17: cursor-batch so every matching member is reached.
    // Round 37C: month/day filter IN the query — this job ticks
    // every minute and previously scanned every profile with a
    // birthday on every tick. `birthday` is TIMESTAMP(3) (no tz),
    // so EXTRACT reads the stored UTC wall parts, matching the
    // getUTCMonth/getUTCDate logic this replaces. Feb-29 members
    // celebrate on Mar 1 in non-leap years.
    // Round 41C: the catch-up dates are the same EXTRACT month/day
    // equality per window date (expression-index friendly, no
    // per-row date arithmetic); month/year wrap is resolved in
    // birthdayCelebrationWindow, so each pair is a plain month/day.
    // Feb-29 members are included whenever a non-leap Mar 1 is
    // anywhere in the window (today or a catch-up date), which
    // bounds their catch-up to Mar 8 in non-leap years.
    const includeFeb29 = window.some(
      (d) => d.month === 3 && d.day === 1 && !isLeapYear(d.year),
    );
    const pastClauses = Prisma.join(
      pastDates.map(
        (d) => Prisma.sql`(EXTRACT(MONTH FROM "birthday") = ${d.month} AND EXTRACT(DAY FROM "birthday") = ${d.day})`,
      ),
      ' OR ',
    );
    let cursorId = '';
    for (;;) {
      const profiles = await this.prisma.$queryRaw<
        Array<{
          id: string; userId: string;
          birthMonth?: number; birthDay?: number;
        }>
      >`
        SELECT "id", "userId",
          EXTRACT(MONTH FROM "birthday")::int AS "birthMonth",
          EXTRACT(DAY FROM "birthday")::int AS "birthDay"
        FROM "CustomerProfile"
        WHERE (
            "birthday" IS NOT NULL
            AND (
              (EXTRACT(MONTH FROM "birthday") = ${month}
                AND EXTRACT(DAY FROM "birthday") = ${day})
              OR (${includeFeb29}
                AND EXTRACT(MONTH FROM "birthday") = 2
                AND EXTRACT(DAY FROM "birthday") = 29)
            )
            AND "id" > ${cursorId}
          )
          OR (
            "birthday" IS NOT NULL
            AND (${pastClauses})
            AND "id" > ${cursorId}
          )
        ORDER BY "id" ASC
        LIMIT 1000`;
      if (profiles.length === 0) break;
      cursorId = profiles[profiles.length - 1]!.id;
      // Round 55C: already-rewarded pre-check for the whole page in
      // ONE query. This job ticks every minute and the 8-date
      // window re-matches the same members for 8 days; previously
      // every match paid getOrCreateAccount + a transaction (lock
      // + dedupe findFirst) per tick even when already rewarded —
      // ~3 queries/member/minute in steady state. Members with no
      // account yet have no BIRTHDAY row and fall through to the
      // grant path unchanged; the under-lock recheck below stays
      // authoritative, so a failed pre-check only costs the old
      // per-member path, never a double grant. Migration 0008
      // (owner decision): LoyaltyTransaction (accountId, type,
      // reason) serves both this batch and the dedupe findFirst
      // (existing indexes are (accountId, createdAt) and the
      // (accountId, orderId, type) unique, neither leading with
      // type/reason for an account's birthday row).
      const rewardedKeys = new Set<string>();
      try {
        const reasons = [...new Set(window.map((d) => `Birthday reward ${d.year}`))];
        const prior = await this.prisma.loyaltyTransaction.findMany({
          where: {
            type: 'BIRTHDAY',
            reason: { in: reasons },
            account: { userId: { in: profiles.map((pr) => pr.userId) } },
          },
          select: { reason: true, account: { select: { userId: true } } },
        });
        for (const row of prior) {
          rewardedKeys.add(`${row.account.userId}|${row.reason}`);
        }
      } catch (err) {
        this.logger.error(
          `Birthday already-rewarded pre-check failed; per-member dedupe still applies: ${String(err)}`,
        );
      }
      for (const profile of profiles) {
       // Round 41C: reward year of the celebration date this member
       // matched (previous year for a December birthday caught up
       // in January). A row whose birth month/day matches no window
       // date means SQL/TS drift — skip it rather than grant under
       // a guessed year. (birthMonth/birthDay are always selected
       // above; the undefined fallback keeps the pre-41C behaviour
       // for callers that stub the query without them.)
       let rewardYear = year;
       if (profile.birthMonth !== undefined && profile.birthDay !== undefined) {
         const matched = birthdayRewardYearFor(
           profile.birthMonth, profile.birthDay, window,
         );
         if (matched === null) {
           this.logger.error(
             `Birthday reward for profile ${profile.id} skipped: birth month/day outside catch-up window`,
           );
           continue;
         }
         rewardYear = matched;
       }
       if (rewardedKeys.has(`${profile.userId}|Birthday reward ${rewardYear}`)) {
         continue;
       }
       try {
        const account = await this.getOrCreateAccount(profile.userId);
        const didGrant = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`;
          // Rechecked under the account lock: concurrent job runs grant
          // once. Dedupe on the reward YEAR (stored in reason), not a
          // UTC calendar window: a Dec-31 evening grant in New York is
          // Jan-1 UTC, and a createdAt >= Jan-1-UTC window would then
          // match that row all through the next year and swallow the
          // next reward. Round 41C: rewardYear is the celebration
          // date's year, so a January catch-up of a December birthday
          // dedupes against the December grant and leaves the coming
          // December's reward untouched.
          const already = await tx.loyaltyTransaction.findFirst({
            where: {
              accountId: account.id, type: 'BIRTHDAY',
              reason: `Birthday reward ${rewardYear}`,
            },
          });
          if (already) return false;
          const locked = await tx.loyaltyAccount.findUniqueOrThrow({ where: { id: account.id } });
          const balanceAfter = locked.pointsBalance + config.birthdayPoints;
          const lifetimePoints = locked.lifetimePoints + config.birthdayPoints;
          await tx.loyaltyAccount.update({
            where: { id: account.id },
            data: {
              pointsBalance: balanceAfter, lifetimePoints,
              tier: tierForLifetime(lifetimePoints, config.tiers),
            },
          });
          await tx.loyaltyTransaction.create({
            data: {
              accountId: account.id, type: 'BIRTHDAY',
              points: config.birthdayPoints, balanceAfter,
              reason: `Birthday reward ${rewardYear}`,
            },
          });
          return true;
        });
        if (didGrant) granted++;
       } catch (err) {
        // Round 37C: one poison profile (e.g. user deleted between
        // scan and grant) previously aborted the job and, cursor
        // restarting each tick, blocked every later member daily.
        this.logger.error(
          `Birthday reward for profile ${profile.id} failed: ${String(err)}`,
        );
       }
      }
      if (profiles.length < 1000) break;
    }
    return { granted };
  }

  // ------------------------------------------------------------------ admin
  async adminMembers(q: MembersQueryDto) {
    const where: Prisma.LoyaltyAccountWhereInput = {
      ...(q.tier ? { tier: q.tier as LoyaltyTier } : {}),
      ...(q.search
        ? {
            user: {
              OR: [
                { email: { contains: q.search, mode: 'insensitive' } },
                { firstName: { contains: q.search, mode: 'insensitive' } },
                { lastName: { contains: q.search, mode: 'insensitive' } },
                { phone: { contains: q.search } },
              ],
            },
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.loyaltyAccount.findMany({
        where,
        orderBy: parseSort(q.sort, ['pointsBalance', 'lifetimePoints', 'createdAt']),
        skip: q.skip, take: q.take,
        include: {
          user: { select: { id: true, email: true, firstName: true, lastName: true, phone: true } },
        },
      }),
      this.prisma.loyaltyAccount.count({ where }),
    ]);
    return paginate(items, total, q.page, q.limit);
  }

  async adminMember(userId: string) {
    const account = await this.prisma.loyaltyAccount.findUnique({
      where: { userId },
      include: {
        user: { select: { id: true, email: true, firstName: true, lastName: true, phone: true } },
        transactions: { orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    if (!account) throw AppError.notFound('Loyalty member');
    return account;
  }

  async adminAdjust(userId: string, dto: AdjustLoyaltyDto, actorId: string) {
    if (dto.deltaPoints === 0) {
      throw validationError('deltaPoints must not be zero.', 'deltaPoints');
    }
    const account = await this.getOrCreateAccount(userId);
    const config = await this.getConfig();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`;
      const locked = await tx.loyaltyAccount.findUniqueOrThrow({ where: { id: account.id } });
      const balanceAfter = locked.pointsBalance + dto.deltaPoints;
      if (balanceAfter < 0) {
        throw validationError(
          `Adjustment would take the balance below zero (current ${locked.pointsBalance} points).`,
          'deltaPoints',
        );
      }
      const lifetimePoints = dto.deltaPoints > 0
        ? locked.lifetimePoints + dto.deltaPoints
        : locked.lifetimePoints;
      const updated = await tx.loyaltyAccount.update({
        where: { id: account.id },
        data: {
          pointsBalance: balanceAfter, lifetimePoints,
          tier: tierForLifetime(lifetimePoints, config.tiers),
        },
      });
      await tx.loyaltyTransaction.create({
        data: {
          accountId: account.id, type: 'ADMIN_ADJUST',
          points: dto.deltaPoints, balanceAfter, reason: dto.reason,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'loyalty.adjust', entityType: 'LoyaltyAccount',
        entityId: account.id,
        before: { pointsBalance: locked.pointsBalance },
        after: { pointsBalance: balanceAfter, deltaPoints: dto.deltaPoints, reason: dto.reason },
      });
      return {
        userId, pointsBalance: updated.pointsBalance,
        lifetimePoints: updated.lifetimePoints, tier: updated.tier,
      };
    });
  }

  async adminUpdateConfig(dto: LoyaltyConfigDto, actorId: string) {
    const current = await this.getConfig();
    const tiers = dto.tiers?.map((t) => {
      if (!['MEMBER', 'REGULAR', 'VIP'].includes(t.name)) {
        throw validationError(`Unknown loyalty tier "${t.name}". Use MEMBER, REGULAR or VIP.`, 'tiers');
      }
      return { name: t.name as LoyaltyTier, minLifetimePoints: t.minLifetimePoints };
    });
    if (tiers && !isValidTierLadder(tiers)) {
      throw validationError(
        'tiers must have unique names, MEMBER at 0, and minLifetimePoints strictly increasing from MEMBER to REGULAR to VIP.',
        'tiers',
      );
    }
    const next: LoyaltyConfig = { ...current, ...dto, tiers: tiers ?? current.tiers };
    await putSetting(this.prisma, 'loyalty.config', 'loyalty', 'Loyalty rules',
      next as Record<string, unknown>, actorId, true);
    await writeAudit(this.prisma, {
      actorId, action: 'loyalty.config_update', entityType: 'SiteSetting',
      entityId: 'loyalty.config', before: current, after: next,
    });
    return next;
  }
}

@ApiTags('loyalty')
@ApiErrorEnvelopeResponses()
@Controller('public/loyalty')
export class PublicLoyaltyController {
  constructor(private readonly service: LoyaltyService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(LoyaltyRulesResponseDto)
  @Get('rules')
  @ApiOperation({
    summary: 'Loyalty rules for guests: earn/redeem/welcome/birthday values and tier ladder (no account needed)',
  })
  rules() {
    return this.service.publicRules();
  }
}

@ApiTags('loyalty')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('account/loyalty')
export class AccountLoyaltyController {
  constructor(private readonly service: LoyaltyService) {}

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(MyLoyaltyResponseDto)
  @Get()
  @ApiOperation({ summary: 'My loyalty balance, tier and rules' })
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.service.myAccount(user.id);
  }

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(LoyaltyTransactionListResponseDto)
  @Get('transactions')
  @ApiOperation({ summary: 'My loyalty point transactions' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'earned' })
  transactions(@CurrentUser() user: AuthenticatedUser, @Query(new ZodValidationPipe(plainListQuerySchema)) q: ListQueryDto) {
    return this.service.myTransactions(user.id, q);
  }

  @AuthenticatedOnly()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(RedeemQuoteResponseDto)
  @Post('redeem-quote')
  @ApiOperation({ summary: 'Quote the value of redeeming points' })
  redeemQuote(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(redeemQuoteSchema)) dto: RedeemQuoteDto) {
    return this.service.redeemQuote(user.id, dto.points);
  }
}

@ApiTags('admin-loyalty')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/loyalty')
export class AdminLoyaltyController {
  constructor(private readonly service: LoyaltyService) {}

  @ApiOkTypedEnvelopeResponse(LoyaltyRulesResponseDto)
  @Get('config')
  @ApiOperation({ summary: 'Loyalty config (earn/redeem rates, tiers)' })
  @RequirePermissions('loyalty.read')
  getConfig() {
    return this.service.getConfig();
  }

  @ApiOkTypedEnvelopeResponse(LoyaltyRulesResponseDto)
  @Patch('config')
  @ApiOperation({ summary: 'Update loyalty config' })
  @RequirePermissions('loyalty.adjust')
  updateConfig(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(loyaltyConfigSchema)) dto: LoyaltyConfigDto) {
    return this.service.adminUpdateConfig(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(LoyaltyMemberListResponseDto)
  @Get('members')
  @ApiOperation({ summary: 'List loyalty members (admin)' })
  @RequirePermissions('loyalty.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'tier', required: false, example: 'VIP' })
  members(@Query(new ZodValidationPipe(membersQuerySchema)) q: MembersQueryDto) {
    return this.service.adminMembers(q);
  }

  @ApiOkTypedEnvelopeResponse(LoyaltyMemberDetailResponseDto)
  @Get('members/:userId')
  @ApiOperation({ summary: 'Loyalty member detail (admin)' })
  @RequirePermissions('loyalty.read')
  @ApiParam({ name: 'userId', example: 'clx1a2b3c0009abcd1234efgh' })
  member(@Param('userId', new ZodValidationPipe(idParamSchema)) userId: string) {
    return this.service.adminMember(userId);
  }

  @ApiCreatedTypedEnvelopeResponse(AdjustLoyaltyResponseDto)
  @Post('members/:userId/adjust')
  @ApiOperation({ summary: 'Adjust a member point balance (audited, reason required)' })
  @RequirePermissions('loyalty.adjust')
  @ApiParam({ name: 'userId', example: 'clx1a2b3c0009abcd1234efgh' })
  adjust(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', new ZodValidationPipe(idParamSchema)) userId: string,
    @Body(new ZodValidationPipe(adjustLoyaltySchema)) dto: AdjustLoyaltyDto,
  ) {
    return this.service.adminAdjust(userId, dto, user.id);
  }
}

@Module({
  controllers: [PublicLoyaltyController, AccountLoyaltyController, AdminLoyaltyController],
  providers: [LoyaltyService],
  exports: [LoyaltyService],
})
export class LoyaltyModule {}
