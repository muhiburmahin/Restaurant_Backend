import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';

/**
 * Reviews response DTOs (round 24D) — OpenAPI documentation of the
 * exact shapes returned by ReviewsService (publicShape / adminShape).
 * Documentation only. reservationCode is in neither shape.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS = '2026-12-18T00:00:00.000Z';

export const REVIEW_SOURCE_VALUES = [
  'DIRECT_BOOKING',
  'GOOGLE',
  'TRIPADVISOR',
  'OTHER',
] as const;

export const REVIEW_STATUS_VALUES = [
  'PENDING',
  'PUBLISHED',
  'FLAGGED',
  'HIDDEN',
  'REJECTED',
] as const;

/** Public review projection (published only). */
export class PublicReviewDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Jordan L.' }) authorName!: string;
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 5, example: 5 }) rating!: number;
  @ApiProperty({ type: 'string', nullable: true }) title!: string | null;
  @ApiProperty({ example: 'The ribeye was superb.' }) body!: string;
  @ApiProperty({ enum: REVIEW_SOURCE_VALUES, example: 'DIRECT_BOOKING' }) source!: (typeof REVIEW_SOURCE_VALUES)[number];
  @ApiProperty({ example: true, description: 'Verified completed visit' }) isVerified!: boolean;
  @ApiProperty({ type: [String], example: ['ribeye'] }) dishTags!: string[];
  @ApiProperty({ type: 'string', nullable: true }) occasion!: string | null;
  @ApiProperty({ example: false }) isPinned!: boolean;
  @ApiProperty({ type: 'integer', example: 12 }) helpfulCount!: number;
  @ApiProperty({ type: 'string', nullable: true }) ownerReply!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) ownerRepliedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) visitedAt!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
}

/** Rating distribution keys "1".."5", always all present (zero-filled). */
export class ReviewAggregateDto {
  @ApiProperty({ type: 'number', example: 4.6, description: 'Weighted average, one decimal; 0 when none published' }) averageRating!: number;
  @ApiProperty({ type: 'integer', example: 128 }) totalPublished!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, example: { '1': 2, '2': 3, '3': 9, '4': 34, '5': 80 }, description: 'Published count per star rating, keys "1".."5" always present' }) distribution!: Record<string, number>;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, example: { DIRECT_BOOKING: 90, GOOGLE: 38 }, description: 'Published count per source; absent = 0' }) bySource!: Record<string, number>;
  @ApiProperty({ example: 'weighted average of published ratings, rounded to one decimal' }) formula!: string;
}

/** data of GET /public/reviews. */
export class PublicReviewListResponseDto {
  @ApiProperty({ type: [PublicReviewDto] }) items!: PublicReviewDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: ReviewAggregateDto, description: 'Aggregate over all published reviews (unfiltered)' }) aggregate!: ReviewAggregateDto;
}

/** data of POST /public/reviews (201, pending moderation). */
export class CreateReviewResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: REVIEW_STATUS_VALUES, example: 'PENDING' }) status!: (typeof REVIEW_STATUS_VALUES)[number];
  @ApiProperty({ example: false }) isVerified!: boolean;
  @ApiProperty({ example: 'Thank you — your review is awaiting moderation and will be published unless it contains spam, abuse or private data.' }) message!: string;
}

/** data of POST /public/reviews/:id/helpful (idempotent per voter). */
export class MarkHelpfulResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'integer', example: 13 }) helpfulCount!: number;
  @ApiProperty({ example: false, description: 'True on a repeat vote (count unchanged)' }) alreadyVoted!: boolean;
}

/**
 * Admin review view: full Review row minus reservationCode
 * (booking-lookup credential, never exposed).
 */
export class AdminReviewDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true }) userId!: string | null;
  @ApiProperty({ example: 'Jordan L.' }) authorName!: string;
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 5, example: 2 }) rating!: number;
  @ApiProperty({ type: 'string', nullable: true }) title!: string | null;
  @ApiProperty({ example: 'Service was slow.' }) body!: string;
  @ApiProperty({ enum: REVIEW_SOURCE_VALUES, example: 'DIRECT_BOOKING' }) source!: (typeof REVIEW_SOURCE_VALUES)[number];
  @ApiProperty({ example: false }) isVerified!: boolean;
  @ApiProperty({ type: [String] }) dishTags!: string[];
  @ApiProperty({ type: 'string', nullable: true }) occasion!: string | null;
  @ApiProperty({ enum: REVIEW_STATUS_VALUES, example: 'PENDING' }) status!: (typeof REVIEW_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, description: 'spam/abuse/private-data/duplicate only' }) moderationReason!: string | null;
  @ApiProperty({ example: false }) isPinned!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) helpfulCount!: number;
  @ApiProperty({ type: 'string', nullable: true }) ownerReply!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) ownerRepliedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Low-star service-recovery deadline' }) recoveryTaskDueAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) recoveryNote!: string | null;
  @ApiProperty({ example: false }) guestConsentContact!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) visitedAt!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) deletedAt!: string | null;
}

/** data of GET /admin/reviews. */
export class AdminReviewListResponseDto {
  @ApiProperty({ type: [AdminReviewDto] }) items!: AdminReviewDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/reviews/stats. */
export class ReviewStatsResponseDto {
  @ApiProperty({ type: 'number', example: 4.6 }) averageRating!: number;
  @ApiProperty({ type: 'integer', example: 128 }) totalPublished!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, example: { '1': 2, '2': 3, '3': 9, '4': 34, '5': 80 }, description: 'Published count per star rating, keys "1".."5" always present' }) distribution!: Record<string, number>;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, example: { PUBLISHED: 128, PENDING: 4 }, description: 'Non-deleted count per status; absent = 0' }) byStatus!: Record<string, number>;
  @ApiProperty({ type: 'integer', example: 62, description: 'Percent of published reviews with an owner reply (0 when none published)' }) replyRatePercent!: number;
  @ApiProperty({ type: 'integer', example: 2 }) pinnedCount!: number;
  @ApiProperty({ type: 'integer', example: 3 }) maxPinned!: number;
  @ApiProperty({ example: 'Every genuine review is published — moderation removes only spam, abuse or private data, never a low rating.' }) ethics!: string;
}
