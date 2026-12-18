/**
 * Reviews validation — checks new reviews, moderation, replies and filters
 * before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the reviews DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const createReviewSchema = strictObject({
  authorName: z.string({ required_error: "authorName is required", invalid_type_error: "authorName must be a string" }).max(80, { message: "authorName must be at most 80 characters" }),
  rating: z.number({ required_error: "rating is required", invalid_type_error: "rating must be a whole number" }).finite({ message: "rating must be a whole number" }).int({ message: "rating must be a whole number" }).min(1, { message: "rating must be at least 1" }).max(5, { message: "rating must be at most 5" }),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).max(160, { message: "title must be at most 160 characters" }).nullable().optional(),
  body: z.string({ required_error: "body is required", invalid_type_error: "body must be a string" }).max(4000, { message: "body must be at most 4,000 characters" }),
  reservationCode: z.string({ required_error: "reservationCode is required", invalid_type_error: "reservationCode must be a string" }).max(40, { message: "reservationCode must be at most 40 characters" }).nullable().optional(),
  reservationPhone: z.string({ required_error: "reservationPhone is required", invalid_type_error: "reservationPhone must be a string" }).max(30, { message: "reservationPhone must be at most 30 characters" }).nullable().optional(),
  dishTags: z.array(z.string({ required_error: "dishTags is required", invalid_type_error: "dishTags must be a string" }).max(80, { message: "dishTags must be at most 80 characters" }), { required_error: "dishTags is required", invalid_type_error: "dishTags must be an array" }).max(20, { message: "dishTags must contain at most 20 entries" }).nullable().optional(),
  occasion: z.string({ required_error: "occasion is required", invalid_type_error: "occasion must be a string" }).max(80, { message: "occasion must be at most 80 characters" }).nullable().optional(),
  guestConsentContact: z.boolean({ required_error: "guestConsentContact is required", invalid_type_error: "guestConsentContact must be true or false" }).nullable().optional(),
  visitedAt: z.string({ required_error: "visitedAt is required", invalid_type_error: "visitedAt must be a string" }).max(64, { message: "visitedAt must be at most 64 characters" }).nullable().optional(),
});

export const reviewQuerySchema = listQuerySchema({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
  source: z.string({ required_error: "source is required", invalid_type_error: "source must be a string" }).max(64, { message: "source must be at most 64 characters" }).optional(),
  rating: z.string({ required_error: "rating is required", invalid_type_error: "rating must be a string" }).max(64, { message: "rating must be at most 64 characters" }).optional(),
  queue: z.string({ required_error: "queue is required", invalid_type_error: "queue must be a string" }).max(64, { message: "queue must be at most 64 characters" }).optional(),
});

export const moderateSchema = strictObject({
  action: enumSchema(["approve", "reject", "hide", "flag", "unhide"] as const, "action must be one of approve, reject, hide, flag, unhide"),
  reason: z.string({ required_error: "reason is required", invalid_type_error: "reason must be a string" }).max(200, { message: "reason must be at most 200 characters" }).nullable().optional(),
});

export const replySchema = strictObject({
  reply: z.string({ required_error: "reply is required", invalid_type_error: "reply must be a string" }).max(500, { message: "reply must be at most 500 characters" }),
});

export const pinSchema = strictObject({
  pinned: z.boolean({ required_error: "pinned is required", invalid_type_error: "pinned must be true or false" }),
});

export const recoverySchema = strictObject({
  recoveryNote: z.string({ required_error: "recoveryNote is required", invalid_type_error: "recoveryNote must be a string" }).max(2000, { message: "recoveryNote must be at most 2,000 characters" }).nullable().optional(),
  resolved: z.boolean({ required_error: "resolved is required", invalid_type_error: "resolved must be true or false" }).nullable().optional(),
});
