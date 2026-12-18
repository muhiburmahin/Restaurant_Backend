/**
 * Reviews service — guests read and write reviews; admins moderate, reply
 * and pin the best ones. Exception: this file also holds the DTOs,
 * controllers and module.
 */
import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Injectable, Module,
  Optional, Param, Patch, Post, Query, Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import type { Request } from 'express';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags, ApiProperty, ApiPropertyOptional, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { AdminReviewDto, AdminReviewListResponseDto, CreateReviewResponseDto, MarkHelpfulResponseDto, PublicReviewListResponseDto, ReviewStatsResponseDto } from './reviews-response.dto';
import { Throttle } from '@nestjs/throttler';
import { IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min, ArrayMaxSize } from 'class-validator';
import type { Prisma, Review, ReviewStatus } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ListQueryDto, parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import {
  assertEnumFilter, enqueueOutbox, validationError, writeAudit,
} from '../audit-logs/shared.util';
import { phonesMatch } from '../reservations/reservation-engine';
import { resolveOptionalAuthUserId } from '../orders/optional-auth';
import type { Env } from '../../config/env.schema';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  createReviewSchema,
  moderateSchema,
  pinSchema,
  recoverySchema,
  replySchema,
  reviewQuerySchema,
} from './reviews.validation';

export const MAX_PINNED_REVIEWS = 3;

/**
 * Round-31C projections: list queries previously fetched the whole
 * Review row (including reservationCode, a booking-lookup credential,
 * and moderation/recovery internals) and stripped fields in memory.
 * Public = exactly publicShape's fields; admin = every field except
 * reservationCode (the previous adminShape contract).
 */
const PUBLIC_REVIEW_SELECT = {
  id: true, authorName: true, rating: true, title: true, body: true,
  source: true, isVerified: true, dishTags: true, occasion: true,
  isPinned: true, helpfulCount: true, ownerReply: true,
  ownerRepliedAt: true, visitedAt: true, createdAt: true,
} satisfies Prisma.ReviewSelect;

const ADMIN_REVIEW_SELECT = {
  id: true, userId: true, authorName: true, rating: true, title: true,
  body: true, source: true, isVerified: true, dishTags: true,
  occasion: true, status: true, moderationReason: true, isPinned: true,
  helpfulCount: true, ownerReply: true, ownerRepliedAt: true,
  recoveryTaskDueAt: true, recoveryNote: true, guestConsentContact: true,
  visitedAt: true, createdAt: true, updatedAt: true, deletedAt: true,
} satisfies Prisma.ReviewSelect;

type PublicReviewRow = Prisma.ReviewGetPayload<{ select: typeof PUBLIC_REVIEW_SELECT }>;
export const MODERATION_REASONS = ['SPAM', 'ABUSE', 'PRIVATE_DATA', 'DUPLICATE'] as const;
export type ModerationReason = (typeof MODERATION_REASONS)[number];

/**
 * Aggregate rating, weighted by distribution, one decimal.
 * Canonical check: 102×5 + 18×4 + 5×3 + 2×2 + 1×1 = 602 / 128 = 4.70 → 4.7.
 */
export function aggregateRating(distribution: Record<number, number>): {
  total: number;
  average: number;
} {
  let total = 0;
  let weighted = 0;
  for (const [stars, count] of Object.entries(distribution)) {
    total += count;
    weighted += Number(stars) * count;
  }
  return {
    total,
    average: total === 0 ? 0 : Math.round((weighted / total) * 10) / 10,
  };
}

export function assertModerationReason(reason: string | undefined): ModerationReason {
  if (!reason) {
    throw validationError(
      'A moderation reason is required: SPAM, ABUSE, PRIVATE_DATA or DUPLICATE. A low rating is never a reason to remove a review.',
      'reason',
    );
  }
  const normalized = reason.toUpperCase().replace(/[\s-]/g, '_');
  if (!(MODERATION_REASONS as readonly string[]).includes(normalized)) {
    throw validationError(
      `"${reason}" is not a valid moderation reason. Use SPAM, ABUSE, PRIVATE_DATA or DUPLICATE — a low rating is never a reason to remove a review.`,
      'reason',
    );
  }
  return normalized as ModerationReason;
}


/**
 * Keyed hash of a guest voter's IP (raw IP is never stored). The key is
 * domain-separated from JWT_ACCESS_SECRET the same way the gift-card
 * HMAC key is derived (common/utils/security.util.ts), so the small IPv4 space
 * cannot be dictionary-reversed from the stored hash alone.
 */
export function hashVoterIp(ip: string | undefined, secret: string | undefined): string {
  const key = createHmac('sha256', secret ?? '')
    .update('ember-oak:review-helpful-ip:v1')
    .digest('hex');
  return createHmac('sha256', key)
    .update((ip ?? 'unknown').trim().toLowerCase())
    .digest('hex');
}

/**
 * Dedupe identity for a helpful vote: a signed-in voter is deduped by
 * account (same account, any IP, votes once); a guest by IP hash
 * (same IP, once). Distinct accounts behind one NAT can each vote.
 */
export function helpfulVoterKey(
  userId: string | null,
  ipHash: string,
): string {
  return userId ? `user:${userId}` : `ip:${ipHash}`;
}

export class CreateReviewDto {
  @ApiProperty({ maxLength: 80, example: 'Alex Morgan' })
  @IsString() @MaxLength(80) authorName!: string;
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 5, example: 5 })
  @IsInt() @Min(1) @Max(5) rating!: number;
  @ApiPropertyOptional({ maxLength: 160, example: 'Wonderful anniversary dinner' })
  @IsOptional() @IsString() @MaxLength(160) title?: string;
  @ApiProperty({ maxLength: 4000, example: 'The ribeye was excellent and the team looked after us all evening. We will be back.' })
  @IsString() @MaxLength(4000, { message: 'body must be at most 4,000 characters' }) body!: string;
  @ApiPropertyOptional({ maxLength: 40, example: 'EO-RES-1001-X7K2', description: 'Reservation code; with reservationPhone it earns the verified badge' })
  @IsOptional() @IsString() @MaxLength(40) reservationCode?: string;
  /**
   * Phone used for the reservation. Required (with the code) for the
   * verified badge: the code alone is guessable/shareable and must not
   * prove the visit. Never stored on the review or returned.
   */
  @ApiPropertyOptional({ maxLength: 30, example: '+1 (212) 555-0123' })
  @IsOptional() @IsString() @MaxLength(30) reservationPhone?: string;
  @ApiPropertyOptional({ type: [String], example: ['ribeye'] })
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(20) @MaxLength(80, { each: true }) dishTags?: string[];
  @ApiPropertyOptional({ maxLength: 80, example: 'Anniversary' })
  @IsOptional() @IsString() @MaxLength(80) occasion?: string;
  @ApiPropertyOptional({ example: true, description: 'Consent to be contacted about this review' })
  @IsOptional() @IsBoolean() guestConsentContact?: boolean;
  @ApiPropertyOptional({ format: 'date', example: '2026-12-12', description: 'Date of the visit (not in the future)' })
  @IsOptional() @IsString() @MaxLength(64) visitedAt?: string;
}

export class ReviewQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) source?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) rating?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) queue?: string; // pending|published|flagged|needs-reply
}

export class ModerateDto {
  @ApiProperty({ example: 'approve', enum: ['approve', 'reject', 'hide', 'flag', 'unhide'] })
  @IsEnum(['approve', 'reject', 'hide', 'flag', 'unhide']) action!: string;
  @ApiPropertyOptional({ example: 'Meets the review guidelines.', maxLength: 200 })
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
}
export class ReplyDto {
  @ApiProperty({ example: 'Thank you for the kind words — we look forward to welcoming you back.', maxLength: 500 })
  @IsString() @MaxLength(500) reply!: string;
}
export class PinDto {
  @ApiProperty({ example: true })
  @IsBoolean() pinned!: boolean;
}
export class RecoveryDto {
  @ApiPropertyOptional({ example: 'Manager called the guest, apologised and offered a complimentary dessert on the next visit.', maxLength: 2000 })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'recoveryNote must be at most 2,000 characters' }) recoveryNote?: string;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() resolved?: boolean;
}

const REVIEW_STATUSES = ['PENDING', 'PUBLISHED', 'FLAGGED', 'HIDDEN', 'REJECTED'] as const;
const REVIEW_SOURCES = ['DIRECT_BOOKING', 'GOOGLE', 'TRIPADVISOR', 'OTHER'] as const;
const REVIEW_QUEUES = ['pending', 'published', 'flagged', 'needs-reply'] as const;

/** Invalid enum/rating filters are 400s, not Prisma 500s. */
export function validateReviewQuery(q: ReviewQueryDto): {
  status?: ReviewStatus; source?: Review['source']; rating?: number;
} {
  const status = assertEnumFilter(q.status, REVIEW_STATUSES, 'status');
  const source = assertEnumFilter(q.source, REVIEW_SOURCES, 'source');
  assertEnumFilter(q.queue, REVIEW_QUEUES, 'queue');
  let rating: number | undefined;
  if (q.rating !== undefined) {
    rating = Number(q.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw validationError('rating must be an integer between 1 and 5.', 'rating');
    }
  }
  return { status, source, rating };
}

@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService<Env, true>,
  ) {}

  /**
   * Admin projection (round 15): everything except reservationCode —
   * that code plus the guest phone is a booking-lookup credential and
   * no admin screen needs it (isVerified carries the signal). Lists
   * use ADMIN_REVIEW_SELECT; this strips single mutation rows.
   */
  private adminShape(review: Review) {
    const { reservationCode: _reservationCode, ...safe } = review;
    return safe;
  }

  private publicShape(review: PublicReviewRow) {
    return {
      id: review.id,
      authorName: review.authorName,
      rating: review.rating,
      title: review.title,
      body: review.body,
      source: review.source,
      isVerified: review.isVerified,
      dishTags: review.dishTags,
      occasion: review.occasion,
      isPinned: review.isPinned,
      helpfulCount: review.helpfulCount,
      ownerReply: review.ownerReply,
      ownerRepliedAt: review.ownerRepliedAt,
      visitedAt: review.visitedAt,
      createdAt: review.createdAt,
    };
  }

  async publicList(q: ReviewQueryDto) {
    const { source, rating } = validateReviewQuery(q);
    const where: Prisma.ReviewWhereInput = {
      status: 'PUBLISHED',
      deletedAt: null,
      ...(source ? { source } : {}),
      ...(rating ? { rating } : {}),
    };
    const [items, total, grouped, sourceGrouped] = await Promise.all([
      this.prisma.review.findMany({
        where,
        orderBy: [{ isPinned: 'desc' }, ...parseSort(q.sort, ['createdAt', 'rating', 'helpfulCount'])],
        skip: q.skip, take: q.take,
        select: PUBLIC_REVIEW_SELECT,
      }),
      this.prisma.review.count({ where }),
      this.prisma.review.groupBy({
        by: ['rating'],
        where: { status: 'PUBLISHED', deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.review.groupBy({
        by: ['source'],
        where: { status: 'PUBLISHED', deletedAt: null },
        _count: { _all: true },
      }),
    ]);
    const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const row of grouped) distribution[row.rating] = row._count._all;
    const aggregate = aggregateRating(distribution);
    return {
      ...paginate(items.map((r) => this.publicShape(r)), total, q.page, q.limit),
      aggregate: {
        averageRating: aggregate.average,
        totalPublished: aggregate.total,
        distribution,
        bySource: Object.fromEntries(sourceGrouped.map((s) => [s.source, s._count._all])),
        formula: 'weighted average of published ratings, rounded to one decimal',
      },
    };
  }

  async create(dto: CreateReviewDto, userId?: string) {
    if (!dto.authorName?.trim()) {
      throw validationError('authorName is required.', 'authorName');
    }
    if (dto.body.trim().length < 10) {
      throw validationError('body must be at least 10 characters.', 'body');
    }
    if (dto.dishTags && (dto.dishTags.length > 10
      || dto.dishTags.some((t) => t.length > 60))) {
      throw validationError('dishTags: at most 10 tags of 60 characters.', 'dishTags');
    }
    let visitedAt: Date | null = null;
    if (dto.visitedAt) {
      visitedAt = new Date(dto.visitedAt);
      if (Number.isNaN(visitedAt.getTime())) {
        throw validationError('visitedAt must be a valid date.', 'visitedAt');
      }
      if (visitedAt.getTime() > Date.now() + 24 * 3600 * 1000) {
        throw validationError('visitedAt cannot be in the future.', 'visitedAt');
      }
      if (visitedAt.getTime() < Date.now() - 5 * 365 * 24 * 3600 * 1000) {
        throw validationError('visitedAt must be within the last 5 years.', 'visitedAt');
      }
    }
    const reservationCode = dto.reservationCode?.trim().toUpperCase() || null;
    const review = await this.prisma.$transaction(async (tx) => {
      let isVerified = false;
      if (reservationCode) {
        // Serialise verified claims per code: one verified review per
        // completed reservation, ever.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`review-code:${reservationCode}`}))`;
        const reservation = await tx.reservation.findUnique({
          where: { code: reservationCode },
          select: { id: true, status: true, userId: true, guestPhone: true },
        });
        const alreadyClaimed = await tx.review.count({
          where: { reservationCode, isVerified: true, deletedAt: null },
        });
        // Verified = proof of the visit, not possession of the code:
        // either the reservation phone matches, or the signed-in
        // account owns the reservation. Code alone (or a wrong phone)
        // still posts as an ordinary unverified review and does not
        // burn the one verified slot, and the response reveals
        // nothing about whether the code itself was valid.
        const phoneProof = Boolean(
          reservation?.guestPhone
          && dto.reservationPhone
          && phonesMatch(reservation.guestPhone, dto.reservationPhone),
        );
        const accountProof = Boolean(
          userId && reservation?.userId && reservation.userId === userId,
        );
        isVerified = Boolean(
          reservation
          && reservation.status === 'COMPLETED'
          && alreadyClaimed === 0
          && (phoneProof || accountProof),
        );
      }
      return tx.review.create({
      data: {
        userId: userId ?? null,
        authorName: dto.authorName.trim(),
        rating: dto.rating,
        title: dto.title ?? null,
        body: dto.body.trim(),
        source: 'DIRECT_BOOKING',
        reservationCode,
        isVerified,
        dishTags: dto.dishTags ?? [],
        occasion: dto.occasion ?? null,
        status: 'PENDING',
        guestConsentContact: dto.guestConsentContact ?? false,
        visitedAt,
        recoveryTaskDueAt: dto.rating <= 2
          ? new Date(Date.now() + 24 * 3600 * 1000)
          : null,
      },
      });
    });
    return {
      id: review.id,
      status: review.status,
      isVerified: review.isVerified,
      message: 'Thank you — your review is awaiting moderation and will be published unless it contains spam, abuse or private data.',
    };
  }


  /**
   * POST public/reviews/:id/helpful — one vote per voter, idempotent.
   * Only PUBLISHED reviews can collect votes (anything else is a 404,
   * so pending/hidden reviews are not enumerable through this route).
   * A repeat vote returns 200 with alreadyVoted=true and the unchanged
   * count. The vote row and the helpfulCount increment commit in one
   * transaction under a per-(review, voter) advisory lock; the
   * @@unique([reviewId, voterKey]) constraint is the race backstop.
   */
  async markHelpful(
    id: string,
    opts: { authorization?: string; ipAddress?: string } = {},
  ) {
    const secret = this.config?.get('JWT_ACCESS_SECRET', { infer: true });
    const userId = secret
      ? await resolveOptionalAuthUserId(opts.authorization, secret, (uid) =>
          this.prisma.user.findFirst({
            where: { id: uid, deletedAt: null },
            select: {
              status: true, suspendedAt: true,
              deletedAt: true, passwordChangedAt: true,
            },
          }),
        )
      : null;
    const ipHash = hashVoterIp(opts.ipAddress, secret);
    const voterKey = helpfulVoterKey(userId, ipHash);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`review-helpful:${id}:${voterKey}`}))`;
        const review = await tx.review.findFirst({
          where: { id, status: 'PUBLISHED', deletedAt: null },
          select: { id: true, userId: true, helpfulCount: true },
        });
        if (!review) throw AppError.notFound('Review');
        if (userId && review.userId === userId) {
          throw AppError.conflict('You cannot mark your own review as helpful.');
        }
        const existing = await tx.reviewHelpfulVote.findUnique({
          where: { reviewId_voterKey: { reviewId: id, voterKey } },
          select: { id: true },
        });
        if (existing) {
          return { id, helpfulCount: review.helpfulCount, alreadyVoted: true };
        }
        await tx.reviewHelpfulVote.create({
          data: { reviewId: id, userId, voterKey, ipHash },
        });
        const updated = await tx.review.update({
          where: { id },
          data: { helpfulCount: { increment: 1 } },
          select: { helpfulCount: true },
        });
        return { id, helpfulCount: updated.helpfulCount, alreadyVoted: false };
      });
    } catch (err) {
      // Unique-constraint backstop: a concurrent vote for the same
      // voter won the race outside the advisory lock. Report the
      // current count as an idempotent repeat, never a 500.
      if ((err as { code?: string } | null)?.code === 'P2002') {
        const review = await this.prisma.review.findFirst({
          where: { id, status: 'PUBLISHED', deletedAt: null },
          select: { helpfulCount: true },
        });
        if (!review) throw AppError.notFound('Review');
        return { id, helpfulCount: review.helpfulCount, alreadyVoted: true };
      }
      throw err;
    }
  }

  async adminStats() {
    // Round-31C: published count derives from statusGrouped below
    // (was a fifth query recounting the same PUBLISHED rows).
    const [grouped, statusGrouped, replied, pinned] = await Promise.all([
      this.prisma.review.groupBy({
        by: ['rating'], where: { status: 'PUBLISHED', deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.review.groupBy({
        by: ['status'], where: { deletedAt: null }, _count: { _all: true },
      }),
      this.prisma.review.count({
        where: { status: 'PUBLISHED', deletedAt: null, ownerReply: { not: null } },
      }),
      this.prisma.review.count({ where: { isPinned: true, status: 'PUBLISHED' } }),
    ]);
    const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const row of grouped) distribution[row.rating] = row._count._all;
    const aggregate = aggregateRating(distribution);
    const published =
      statusGrouped.find((s) => s.status === 'PUBLISHED')?._count._all ?? 0;
    return {
      averageRating: aggregate.average,
      totalPublished: aggregate.total,
      distribution,
      byStatus: Object.fromEntries(statusGrouped.map((s) => [s.status, s._count._all])),
      replyRatePercent: published === 0 ? 0 : Math.round((replied / published) * 100),
      pinnedCount: pinned,
      maxPinned: MAX_PINNED_REVIEWS,
      ethics: 'Every genuine review is published — moderation removes only spam, abuse or private data, never a low rating.',
    };
  }

  async adminList(q: ReviewQueryDto) {
    const { status, source, rating } = validateReviewQuery(q);
    const queueWhere: Prisma.ReviewWhereInput =
      q.queue === 'pending' ? { status: 'PENDING' }
      : q.queue === 'published' ? { status: 'PUBLISHED' }
      : q.queue === 'flagged' ? { status: 'FLAGGED' }
      : q.queue === 'needs-reply'
        ? { status: 'PUBLISHED', ownerReply: null }
        : {};
    const where: Prisma.ReviewWhereInput = {
      deletedAt: null,
      ...queueWhere,
      ...(status ? { status } : {}),
      ...(source ? { source } : {}),
      ...(rating ? { rating } : {}),
      ...(q.search
        ? {
            OR: [
              { authorName: { contains: q.search, mode: 'insensitive' } },
              { body: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const orderBy = q.queue === 'needs-reply'
      ? [{ rating: 'asc' as const }, { createdAt: 'asc' as const }]
      : parseSort(q.sort, ['createdAt', 'rating']);
    const [items, total] = await Promise.all([
      this.prisma.review.findMany({
        where, orderBy, skip: q.skip, take: q.take, select: ADMIN_REVIEW_SELECT,
      }),
      this.prisma.review.count({ where }),
    ]);
    // Defence in depth: the select never fetches reservationCode,
    // and the strip keeps the wire contract even if it regresses.
    return paginate(
      items.map((r) => this.adminShape(r as Review)),
      total, q.page, q.limit,
    );
  }

  async moderate(id: string, dto: ModerateDto, actorId: string) {
    const review = await this.prisma.review.findFirst({ where: { id, deletedAt: null } });
    if (!review) throw AppError.notFound('Review');
    // Round-18C: moderation had no transition table — a REJECTED (spam/
    // abuse) review could be "approve"d straight back to public, and a
    // HIDDEN review could bypass the unhide-reason requirement the
    // same way. Same-state actions stay idempotent for UI retries.
    const MODERATION_FROM: Record<string, ReviewStatus[]> = {
      approve: ['PENDING', 'FLAGGED', 'PUBLISHED'],
      reject: ['PENDING', 'FLAGGED', 'PUBLISHED', 'HIDDEN', 'REJECTED'],
      hide: ['PENDING', 'FLAGGED', 'PUBLISHED', 'HIDDEN'],
      flag: ['PENDING', 'PUBLISHED', 'FLAGGED'],
      unhide: ['HIDDEN'],
    };
    const allowedFrom = MODERATION_FROM[dto.action];
    if (allowedFrom && !allowedFrom.includes(review.status)) {
      throw AppError.conflict(
        dto.action === 'approve' && review.status === 'HIDDEN'
          ? 'A hidden review must be unhidden (with a reason), not approved.'
          : `A ${review.status.toLowerCase()} review cannot be ${dto.action}d.`,
      );
    }
    let status: ReviewStatus;
    let moderationReason: string | null = review.moderationReason;
    switch (dto.action) {
      case 'approve':
        status = 'PUBLISHED';
        moderationReason = null;
        break;
      case 'reject':
        moderationReason = assertModerationReason(dto.reason);
        status = 'REJECTED';
        break;
      case 'hide':
        moderationReason = assertModerationReason(dto.reason);
        status = 'HIDDEN';
        break;
      case 'flag':
        status = 'FLAGGED';
        moderationReason = assertModerationReason(dto.reason);
        break;
      case 'unhide':
        if (!dto.reason?.trim()) {
          throw validationError(
            'A reason is required to unhide a review (recorded in the audit log).',
            'reason',
          );
        }
        status = 'PUBLISHED';
        moderationReason = null;
        break;
      default:
        throw validationError(`Unknown moderation action "${dto.action}".`, 'action');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.review.update({
        where: { id },
        data: {
          status, moderationReason,
          ...(status !== 'PUBLISHED' ? { isPinned: false } : {}),
        },
      });
      await writeAudit(tx, {
        actorId, action: `review.${dto.action}`, entityType: 'Review', entityId: id,
        before: { status: review.status },
        after: { status, moderationReason, reason: dto.reason?.trim() ?? null },
      });
      return u;
    });
    return this.adminShape(updated);
  }

  async reply(id: string, dto: ReplyDto, actorId: string) {
    if (dto.reply.trim().length === 0) {
      throw validationError('reply must not be empty.', 'reply');
    }
    const review = await this.prisma.review.findFirst({ where: { id, deletedAt: null } });
    if (!review) throw AppError.notFound('Review');
    if (review.status !== 'PUBLISHED') {
      throw AppError.conflict('Only published reviews can receive an owner reply.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.review.update({
        where: { id },
        data: { ownerReply: dto.reply.trim(), ownerRepliedAt: new Date() },
      });
      await writeAudit(tx, {
        actorId, action: 'review.reply', entityType: 'Review', entityId: id,
        after: { ownerReply: u.ownerReply },
      });
      return u;
    });
    return this.adminShape(updated);
  }

  async pin(id: string, pinned: boolean, actorId: string) {
    const review = await this.prisma.review.findFirst({ where: { id, deletedAt: null } });
    if (!review) throw AppError.notFound('Review');
    if (pinned && review.status !== 'PUBLISHED') {
      throw AppError.conflict('Only published reviews can be pinned to Home.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      // Serialise pin changes so concurrent pins cannot exceed the cap.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('review-pins'))`;
      // Round-18C: re-read under the lock — the pre-transaction read
      // could be stale (review hidden meanwhile), which pinned a
      // non-published review and later broke the cap on unhide.
      const fresh = await tx.review.findFirst({ where: { id, deletedAt: null } });
      if (!fresh) throw AppError.notFound('Review');
      if (pinned && fresh.status !== 'PUBLISHED') {
        throw AppError.conflict('Only published reviews can be pinned to Home.');
      }
      if (pinned && !fresh.isPinned) {
        const pinnedCount = await tx.review.count({
          where: { isPinned: true, status: 'PUBLISHED', id: { not: id } },
        });
        if (pinnedCount >= MAX_PINNED_REVIEWS) {
          throw AppError.conflict(
            `At most ${MAX_PINNED_REVIEWS} reviews can be pinned to Home. Unpin one first.`,
          );
        }
      }
      const u = await tx.review.update({ where: { id }, data: { isPinned: pinned } });
      await writeAudit(tx, {
        actorId, action: pinned ? 'review.pin' : 'review.unpin',
        entityType: 'Review', entityId: id,
      });
      return u;
    });
    return this.adminShape(updated);
  }

  async recovery(id: string, dto: RecoveryDto, actorId: string) {
    const review = await this.prisma.review.findFirst({ where: { id, deletedAt: null } });
    if (!review) throw AppError.notFound('Review');
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.review.update({
        where: { id },
        data: {
          ...(dto.recoveryNote !== undefined ? { recoveryNote: dto.recoveryNote } : {}),
          ...(dto.resolved ? { recoveryTaskDueAt: null } : {}),
        },
      });
      await writeAudit(tx, {
        actorId, action: 'review.recovery', entityType: 'Review', entityId: id,
        after: { recoveryNote: u.recoveryNote, resolved: Boolean(dto.resolved) },
      });
      if (dto.recoveryNote && review.guestConsentContact && review.userId) {
        // Round 53C: id only; recipient/name derive from the
        // review's user row at drain time (consent re-checked
        // there, so an anonymized review sends nothing).
        await enqueueOutbox(tx, 'Review', id, 'review.recovery_contact', {
          reviewId: id,
        });
      }
      return u;
    });
    return this.adminShape(updated);
  }
}

@ApiTags('reviews')
@ApiErrorEnvelopeResponses()
@Controller('public/reviews')
export class PublicReviewsController {
  constructor(private readonly service: ReviewsService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicReviewListResponseDto)
  @Get()
  @ApiOperation({ summary: 'Published reviews + aggregate rating' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'status', required: false, example: 'PUBLISHED' })
  @ApiQuery({ name: 'source', required: false, example: 'GOOGLE' })
  @ApiQuery({ name: 'rating', required: false, example: '5' })
  @ApiQuery({ name: 'queue', required: false, example: 'published' })
  list(@Query(new ZodValidationPipe(reviewQuerySchema)) q: ReviewQueryDto) {
    return this.service.publicList(q);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiCreatedTypedEnvelopeResponse(CreateReviewResponseDto)
  @Post()
  @ApiOperation({ summary: 'Submit a review (pending moderation)' })
  create(@Body(new ZodValidationPipe(createReviewSchema)) dto: CreateReviewDto) {
    return this.service.create(dto);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(MarkHelpfulResponseDto)
  @Post(':id/helpful')
  @ApiOperation({
    summary:
      'Mark a published review helpful (once per signed-in account, or per guest IP; repeat votes are idempotent)',
  })
  // Round 22C: optional in code (guest vote deduped by IP), but the
  // `string | undefined` parameter type made Swagger drop the
  // @Headers('authorization') declaration entirely. Exact-name
  // ApiHeader (round 21A pattern) declares it optional.
  @ApiHeader({
    name: 'authorization', required: false,
    example: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example.signature',
    description: 'Optional Bearer <redacted> token: when present and valid the vote is deduped per account (and marking your own review helpful is refused); omit it to vote as a guest, deduped per IP. An invalid token is ignored, not rejected.',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  helpful(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Headers('authorization') authorization: string | undefined,
    @Req() req: Request,
  ) {
    return this.service.markHelpful(id, { authorization, ipAddress: req.ip });
  }
}

@ApiTags('admin-reviews')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(private readonly service: ReviewsService) {}

  @ApiOkTypedEnvelopeResponse(AdminReviewListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List reviews incl. pending/flagged (admin)' })
  @RequirePermissions('reviews.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'status', required: false, example: 'PENDING' })
  @ApiQuery({ name: 'source', required: false, example: 'DIRECT_BOOKING' })
  @ApiQuery({ name: 'rating', required: false, example: '5' })
  @ApiQuery({ name: 'queue', required: false, example: 'pending' })
  list(@Query(new ZodValidationPipe(reviewQuerySchema)) q: ReviewQueryDto) {
    return this.service.adminList(q);
  }

  @ApiOkTypedEnvelopeResponse(ReviewStatsResponseDto)
  @Get('stats')
  @ApiOperation({ summary: 'Review stats (counts, average rating)' })
  @RequirePermissions('reviews.read')
  stats() {
    return this.service.adminStats();
  }

  @ApiCreatedTypedEnvelopeResponse(AdminReviewDto)
  @Post(':id/moderate')
  @ApiOperation({ summary: 'Moderate a review (approve/reject/hide/flag/unhide)' })
  @RequirePermissions('reviews.moderate')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  moderate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(moderateSchema)) dto: ModerateDto,
  ) {
    return this.service.moderate(id, dto, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminReviewDto)
  @Post(':id/reply')
  @ApiOperation({ summary: 'Reply to a review publicly' })
  @RequirePermissions('reviews.reply')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  reply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(replySchema)) dto: ReplyDto,
  ) {
    return this.service.reply(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminReviewDto)
  @Patch(':id/pin')
  @ApiOperation({ summary: 'Pin or unpin a review' })
  @RequirePermissions('reviews.moderate')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  pin(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(pinSchema)) dto: PinDto,
  ) {
    return this.service.pin(id, dto.pinned, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminReviewDto)
  @Patch(':id/recovery')
  @ApiOperation({ summary: 'Update review service-recovery state' })
  @RequirePermissions('reviews.moderate')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  recovery(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(recoverySchema)) dto: RecoveryDto,
  ) {
    return this.service.recovery(id, dto, user.id);
  }
}

@Module({
  controllers: [PublicReviewsController, AdminReviewsController],
  providers: [ReviewsService],
  exports: [ReviewsService],
})
export class ReviewsModule {}
