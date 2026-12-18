/**
 * Events validation — checks event, ticket-tier and booking requests before
 * they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';
import { isSafeImageUrl } from '../../common/utils/security.util';

/**
 * Round-7 Zod schemas mirroring the events DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const bookEventSchema = strictObject({
  tierId: z.string({ required_error: "tierId is required", invalid_type_error: "tierId must be a string" }).min(1, { message: "tierId must not be blank" }).max(128, { message: "tierId must be at most 128 characters" }).nullable().optional(),
  guestName: z.string({ required_error: "guestName is required", invalid_type_error: "guestName must be a string" }).max(120, { message: "guestName must be at most 120 characters" }).refine((v) => v.trim().length > 0, { message: "guestName must not be blank" }),
  guestEmail: z.string({ required_error: "guestEmail is required", invalid_type_error: "guestEmail must be a string" }).email({ message: "guestEmail must be a valid email address" }),
  guestPhone: z.string({ required_error: "guestPhone is required", invalid_type_error: "guestPhone must be a string" }).max(30, { message: "guestPhone must be at most 30 characters" }),
  quantity: z.number({ required_error: "quantity is required", invalid_type_error: "quantity must be a whole number" }).finite({ message: "quantity must be a whole number" }).int({ message: "quantity must be a whole number" }).min(1, { message: "quantity must be at least 1" }).max(20, { message: "quantity must be at most 20" }),
  dietaryNote: z.string({ required_error: "dietaryNote is required", invalid_type_error: "dietaryNote must be a string" }).max(1000, { message: "dietaryNote must be at most 1,000 characters" }).nullable().optional(),
  joinWaitlist: z.boolean({ required_error: "joinWaitlist is required", invalid_type_error: "joinWaitlist must be true or false" }).nullable().optional(),
});

export const upsertEventSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(120, { message: "slug must be at most 120 characters" }).nullable().optional(),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).max(200, { message: "title must be at most 200 characters" }),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(5000, { message: "description must be at most 5,000 characters" }).nullable().optional(),
  category: enumSchema(["TASTING", "CHEFS_TABLE", "CLASS", "FREE", "SPECIAL"] as const, "category must be one of TASTING, CHEFS_TABLE, CLASS, FREE, SPECIAL"),
  status: enumSchema(["DRAFT", "PUBLISHED", "SOLD_OUT", "CANCELLED", "PAST"] as const, "status must be one of DRAFT, PUBLISHED, SOLD_OUT, CANCELLED, PAST").nullable().optional(),
  roomLabel: z.string({ required_error: "roomLabel is required", invalid_type_error: "roomLabel must be a string" }).max(120, { message: "roomLabel must be at most 120 characters" }).nullable().optional(),
  startsAt: z.string({ required_error: "startsAt is required", invalid_type_error: "startsAt must be a string" }).max(64, { message: "startsAt must be at most 64 characters" }),
  endsAt: z.string({ required_error: "endsAt is required", invalid_type_error: "endsAt must be a string" }).max(64, { message: "endsAt must be at most 64 characters" }).nullable().optional(),
  capacity: z.number({ required_error: "capacity is required", invalid_type_error: "capacity must be a whole number" }).finite({ message: "capacity must be a whole number" }).int({ message: "capacity must be a whole number" }).min(1, { message: "capacity must be at least 1" }).max(10000, { message: "capacity must be at most 10,000" }),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(500, { message: "imageUrl must be at most 500 characters" }).refine(isSafeImageUrl, { message: "imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)" }).nullable().optional(),
  imageAlt: z.string({ required_error: "imageAlt is required", invalid_type_error: "imageAlt must be a string" }).max(300, { message: "imageAlt must be at most 300 characters" }).nullable().optional(),
  includes: z.array(z.string({ required_error: "includes is required", invalid_type_error: "includes must be a string" }).max(200, { message: "includes must be at most 200 characters" }), { required_error: "includes is required", invalid_type_error: "includes must be an array" }).max(50, { message: "includes must contain at most 50 entries" }).nullable().optional(),
  dietaryNote: z.string({ required_error: "dietaryNote is required", invalid_type_error: "dietaryNote must be a string" }).max(1000, { message: "dietaryNote must be at most 1,000 characters" }).nullable().optional(),
  cancellationPolicy: z.string({ required_error: "cancellationPolicy is required", invalid_type_error: "cancellationPolicy must be a string" }).max(1000, { message: "cancellationPolicy must be at most 1,000 characters" }).nullable().optional(),
  isFree: z.boolean({ required_error: "isFree is required", invalid_type_error: "isFree must be true or false" }).nullable().optional(),
});

export const upsertTierSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).max(120, { message: "name must be at most 120 characters" }),
  priceCents: z.number({ required_error: "priceCents is required", invalid_type_error: "priceCents must be a whole number" }).finite({ message: "priceCents must be a whole number" }).int({ message: "priceCents must be a whole number" }).min(0, { message: "priceCents must be at least $0.00" }).max(1000000, { message: "priceCents must be at most $10,000.00" }),
  capacity: z.number({ required_error: "capacity is required", invalid_type_error: "capacity must be a whole number" }).finite({ message: "capacity must be a whole number" }).int({ message: "capacity must be a whole number" }).min(1, { message: "capacity must be at least 1" }).max(100000, { message: "capacity must be at most 100,000" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const updateEventSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(120, { message: "slug must be at most 120 characters" }).nullable().optional(),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).max(200, { message: "title must be at most 200 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(5000, { message: "description must be at most 5,000 characters" }).nullable().optional(),
  category: enumSchema(["TASTING", "CHEFS_TABLE", "CLASS", "FREE", "SPECIAL"] as const, "category must be one of TASTING, CHEFS_TABLE, CLASS, FREE, SPECIAL").nullable().optional(),
  status: enumSchema(["DRAFT", "PUBLISHED", "SOLD_OUT", "CANCELLED", "PAST"] as const, "status must be one of DRAFT, PUBLISHED, SOLD_OUT, CANCELLED, PAST").nullable().optional(),
  roomLabel: z.string({ required_error: "roomLabel is required", invalid_type_error: "roomLabel must be a string" }).max(120, { message: "roomLabel must be at most 120 characters" }).nullable().optional(),
  startsAt: z.string({ required_error: "startsAt is required", invalid_type_error: "startsAt must be a string" }).max(64, { message: "startsAt must be at most 64 characters" }).nullable().optional(),
  endsAt: z.string({ required_error: "endsAt is required", invalid_type_error: "endsAt must be a string" }).max(64, { message: "endsAt must be at most 64 characters" }).nullable().optional(),
  capacity: z.number({ required_error: "capacity is required", invalid_type_error: "capacity must be a whole number" }).finite({ message: "capacity must be a whole number" }).int({ message: "capacity must be a whole number" }).min(1, { message: "capacity must be at least 1" }).max(10000, { message: "capacity must be at most 10,000" }).nullable().optional(),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(500, { message: "imageUrl must be at most 500 characters" }).refine(isSafeImageUrl, { message: "imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)" }).nullable().optional(),
  imageAlt: z.string({ required_error: "imageAlt is required", invalid_type_error: "imageAlt must be a string" }).max(300, { message: "imageAlt must be at most 300 characters" }).nullable().optional(),
  includes: z.array(z.string({ required_error: "includes is required", invalid_type_error: "includes must be a string" }).max(200, { message: "includes must be at most 200 characters" }), { required_error: "includes is required", invalid_type_error: "includes must be an array" }).max(50, { message: "includes must contain at most 50 entries" }).nullable().optional(),
  dietaryNote: z.string({ required_error: "dietaryNote is required", invalid_type_error: "dietaryNote must be a string" }).max(1000, { message: "dietaryNote must be at most 1,000 characters" }).nullable().optional(),
  cancellationPolicy: z.string({ required_error: "cancellationPolicy is required", invalid_type_error: "cancellationPolicy must be a string" }).max(1000, { message: "cancellationPolicy must be at most 1,000 characters" }).nullable().optional(),
  isFree: z.boolean({ required_error: "isFree is required", invalid_type_error: "isFree must be true or false" }).nullable().optional(),
});

export const updateTierSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  priceCents: z.number({ required_error: "priceCents is required", invalid_type_error: "priceCents must be a whole number" }).finite({ message: "priceCents must be a whole number" }).int({ message: "priceCents must be a whole number" }).min(0, { message: "priceCents must be at least $0.00" }).max(1000000, { message: "priceCents must be at most $10,000.00" }).nullable().optional(),
  capacity: z.number({ required_error: "capacity is required", invalid_type_error: "capacity must be a whole number" }).finite({ message: "capacity must be a whole number" }).int({ message: "capacity must be a whole number" }).min(1, { message: "capacity must be at least 1" }).max(100000, { message: "capacity must be at most 100,000" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const eventQuerySchema = listQuerySchema({
  category: z.string({ required_error: "category is required", invalid_type_error: "category must be a string" }).max(64, { message: "category must be at most 64 characters" }).optional(),
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
});

export const bookingQuerySchema = listQuerySchema({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
  eventId: z.string({ required_error: "eventId is required", invalid_type_error: "eventId must be a string" }).max(128, { message: "eventId must be at most 128 characters" }).optional(),
});

export const guestBookingActionSchema = strictObject({
  guestEmail: z.string({ required_error: "guestEmail is required", invalid_type_error: "guestEmail must be a string" }).email({ message: "guestEmail must be a valid email address" }),
});
