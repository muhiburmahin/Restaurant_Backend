/**
 * Public-content validation — checks content, gallery, contact-message and
 * newsletter requests before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the public-content DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const galleryQuerySchema = listQuerySchema({
  category: enumSchema(["FOOD", "ROOM", "BAR", "EVENTS"] as const, "category must be FOOD, ROOM, BAR or EVENTS").optional(),
});

export const faqQuerySchema = listQuerySchema({
  category: z.string({ required_error: "category is required", invalid_type_error: "category must be a string" }).max(60, { message: "category must be at most 60 characters" }).optional(),
});

export const contactSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  email: z.string({ required_error: "email is required", invalid_type_error: "email must be a string" }).email({ message: "email must be a valid email address" }).max(254, { message: "email must be at most 254 characters" }),
  phone: z.string({ required_error: "phone is required", invalid_type_error: "phone must be a string" }).max(32, { message: "phone must be at most 32 characters" }).nullable().optional(),
  topic: enumSchema(["RESERVATION_HELP", "PRIVATE_DINING", "CATERING", "LOST_AND_FOUND", "FEEDBACK", "OTHER"] as const, "topic must be RESERVATION_HELP, PRIVATE_DINING, CATERING, LOST_AND_FOUND, FEEDBACK or OTHER").nullable().optional(),
  subject: z.string({ required_error: "subject is required", invalid_type_error: "subject must be a string" }).max(200, { message: "subject must be at most 200 characters" }).nullable().optional(),
  message: z.string({ required_error: "message is required", invalid_type_error: "message must be a string" }).min(10, { message: "message must be at least 10 characters" }).max(5000, { message: "message must be at most 5,000 characters" }),
});

export const newsletterSchema = strictObject({
  email: z.string({ required_error: "email is required", invalid_type_error: "email must be a string" }).email({ message: "email must be a valid email address" }).max(254, { message: "email must be at most 254 characters" }),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  source: z.string({ required_error: "source is required", invalid_type_error: "source must be a string" }).max(60, { message: "source must be at most 60 characters" }).nullable().optional(),
  consent: z.boolean({ required_error: "consent is required", invalid_type_error: "consent must be true to subscribe" }),
});

export const newsletterTokenSchema = strictObject({
  token: z.string({ required_error: "token is required", invalid_type_error: "token must be a string" }).max(1000, { message: "token must be at most 1,000 characters" }),
});

export const contactMessageQuerySchema = listQuerySchema({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
  topic: z.string({ required_error: "topic is required", invalid_type_error: "topic must be a string" }).max(64, { message: "topic must be at most 64 characters" }).optional(),
});

export const updateContactMessageSchema = strictObject({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(40, { message: "status must be at most 40 characters" }),
});

export const newsletterQuerySchema = listQuerySchema({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
});

export const createContentBlockSchema = strictObject({
  pageKey: enumSchema(["HOME", "STORY", "VISIT", "LOYALTY", "PRESS", "PRIVACY", "TERMS", "FOOTER", "ANNOUNCEMENT"] as const, "pageKey must be HOME, STORY, VISIT, LOYALTY, PRESS, PRIVACY, TERMS, FOOTER or ANNOUNCEMENT"),
  blockKey: z.string({ required_error: "blockKey is required", invalid_type_error: "blockKey must be a string" }).max(80, { message: "blockKey must be at most 80 characters" }).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "blockKey must use lowercase letters, numbers and single hyphens" }),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).max(300, { message: "title must be at most 300 characters" }).nullable().optional(),
  body: z.string({ required_error: "body is required", invalid_type_error: "body must be a string" }).max(20000, { message: "body must be at most 20,000 characters" }).nullable().optional(),
  data: z.unknown().nullable().optional(),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(1000, { message: "imageUrl must be at most 1,000 characters" }).nullable().optional(),
  isPlaceholder: z.boolean({ required_error: "isPlaceholder is required", invalid_type_error: "isPlaceholder must be true or false" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const updateContentBlockSchema = strictObject({
  pageKey: enumSchema(["HOME", "STORY", "VISIT", "LOYALTY", "PRESS", "PRIVACY", "TERMS", "FOOTER", "ANNOUNCEMENT"] as const, "pageKey must be HOME, STORY, VISIT, LOYALTY, PRESS, PRIVACY, TERMS, FOOTER or ANNOUNCEMENT").nullable().optional(),
  blockKey: z.string({ required_error: "blockKey is required", invalid_type_error: "blockKey must be a string" }).max(80, { message: "blockKey must be at most 80 characters" }).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "blockKey must use lowercase letters, numbers and single hyphens" }).nullable().optional(),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).max(300, { message: "title must be at most 300 characters" }).nullable().optional(),
  body: z.string({ required_error: "body is required", invalid_type_error: "body must be a string" }).max(20000, { message: "body must be at most 20,000 characters" }).nullable().optional(),
  data: z.unknown().nullable().optional(),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(1000, { message: "imageUrl must be at most 1,000 characters" }).nullable().optional(),
  isPlaceholder: z.boolean({ required_error: "isPlaceholder is required", invalid_type_error: "isPlaceholder must be true or false" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const contentBlocksListQuerySchema = listQuerySchema({
  pageKey: enumSchema(["HOME", "STORY", "VISIT", "LOYALTY", "PRESS", "PRIVACY", "TERMS", "FOOTER", "ANNOUNCEMENT"] as const, "pageKey must be HOME, STORY, VISIT, LOYALTY, PRESS, PRIVACY, TERMS, FOOTER or ANNOUNCEMENT").optional(),
});

export const createGalleryItemSchema = strictObject({
  category: enumSchema(["FOOD", "ROOM", "BAR", "EVENTS"] as const, "category must be FOOD, ROOM, BAR or EVENTS"),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).min(1, { message: "imageUrl is required" }).max(1000, { message: "imageUrl must be at most 1,000 characters" }),
  imageAlt: z.string({ required_error: "imageAlt is required", invalid_type_error: "imageAlt must be a string" }).min(1, { message: "imageAlt is required for accessibility" }).max(300, { message: "imageAlt must be at most 300 characters" }),
  caption: z.string({ required_error: "caption is required", invalid_type_error: "caption must be a string" }).max(500, { message: "caption must be at most 500 characters" }).nullable().optional(),
  credit: z.string({ required_error: "credit is required", invalid_type_error: "credit must be a string" }).max(300, { message: "credit must be at most 300 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const updateGalleryItemSchema = strictObject({
  category: enumSchema(["FOOD", "ROOM", "BAR", "EVENTS"] as const, "category must be FOOD, ROOM, BAR or EVENTS").nullable().optional(),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).min(1, { message: "imageUrl must not be empty" }).max(1000, { message: "imageUrl must be at most 1,000 characters" }).nullable().optional(),
  imageAlt: z.string({ required_error: "imageAlt is required", invalid_type_error: "imageAlt must be a string" }).min(1, { message: "imageAlt must not be empty" }).max(300, { message: "imageAlt must be at most 300 characters" }).nullable().optional(),
  caption: z.string({ required_error: "caption is required", invalid_type_error: "caption must be a string" }).max(500, { message: "caption must be at most 500 characters" }).nullable().optional(),
  credit: z.string({ required_error: "credit is required", invalid_type_error: "credit must be a string" }).max(300, { message: "credit must be at most 300 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const createFaqSchema = strictObject({
  category: z.string({ required_error: "category is required", invalid_type_error: "category must be a string" }).min(1, { message: "category is required" }).max(60, { message: "category must be at most 60 characters" }),
  question: z.string({ required_error: "question is required", invalid_type_error: "question must be a string" }).min(3, { message: "question is required" }).max(500, { message: "question must be at most 500 characters" }),
  answer: z.string({ required_error: "answer is required", invalid_type_error: "answer must be a string" }).min(3, { message: "answer is required" }).max(10000, { message: "answer must be at most 10,000 characters" }),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const updateFaqSchema = strictObject({
  category: z.string({ required_error: "category is required", invalid_type_error: "category must be a string" }).min(1, { message: "category must not be empty" }).max(60, { message: "category must be at most 60 characters" }).nullable().optional(),
  question: z.string({ required_error: "question is required", invalid_type_error: "question must be a string" }).min(3, { message: "question must not be empty" }).max(500, { message: "question must be at most 500 characters" }).nullable().optional(),
  answer: z.string({ required_error: "answer is required", invalid_type_error: "answer must be a string" }).min(3, { message: "answer must not be empty" }).max(10000, { message: "answer must be at most 10,000 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const createTeamMemberSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  roleTitle: z.string({ required_error: "roleTitle is required", invalid_type_error: "roleTitle must be a string" }).min(1, { message: "roleTitle is required" }).max(120, { message: "roleTitle must be at most 120 characters" }),
  bio: z.string({ required_error: "bio is required", invalid_type_error: "bio must be a string" }).max(5000, { message: "bio must be at most 5,000 characters" }).nullable().optional(),
  photoUrl: z.string({ required_error: "photoUrl is required", invalid_type_error: "photoUrl must be a string" }).max(1000, { message: "photoUrl must be at most 1,000 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const updateTeamMemberSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  roleTitle: z.string({ required_error: "roleTitle is required", invalid_type_error: "roleTitle must be a string" }).min(1, { message: "roleTitle must not be empty" }).max(120, { message: "roleTitle must be at most 120 characters" }).nullable().optional(),
  bio: z.string({ required_error: "bio is required", invalid_type_error: "bio must be a string" }).max(5000, { message: "bio must be at most 5,000 characters" }).nullable().optional(),
  photoUrl: z.string({ required_error: "photoUrl is required", invalid_type_error: "photoUrl must be a string" }).max(1000, { message: "photoUrl must be at most 1,000 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const createTimelineItemSchema = strictObject({
  yearLabel: z.string({ required_error: "yearLabel is required", invalid_type_error: "yearLabel must be a string" }).min(1, { message: "yearLabel is required" }).max(40, { message: "yearLabel must be at most 40 characters" }),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).min(1, { message: "title is required" }).max(200, { message: "title must be at most 200 characters" }),
  body: z.string({ required_error: "body is required", invalid_type_error: "body must be a string" }).max(5000, { message: "body must be at most 5,000 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const updateTimelineItemSchema = strictObject({
  yearLabel: z.string({ required_error: "yearLabel is required", invalid_type_error: "yearLabel must be a string" }).min(1, { message: "yearLabel must not be empty" }).max(40, { message: "yearLabel must be at most 40 characters" }).nullable().optional(),
  title: z.string({ required_error: "title is required", invalid_type_error: "title must be a string" }).min(1, { message: "title must not be empty" }).max(200, { message: "title must be at most 200 characters" }).nullable().optional(),
  body: z.string({ required_error: "body is required", invalid_type_error: "body must be a string" }).max(5000, { message: "body must be at most 5,000 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const createSupplierSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(160, { message: "name must be at most 160 characters" }),
  kind: z.string({ required_error: "kind is required", invalid_type_error: "kind must be a string" }).max(80, { message: "kind must be at most 80 characters" }).nullable().optional(),
  distanceLabel: z.string({ required_error: "distanceLabel is required", invalid_type_error: "distanceLabel must be a string" }).max(80, { message: "distanceLabel must be at most 80 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const updateSupplierSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(160, { message: "name must be at most 160 characters" }).nullable().optional(),
  kind: z.string({ required_error: "kind is required", invalid_type_error: "kind must be a string" }).max(80, { message: "kind must be at most 80 characters" }).nullable().optional(),
  distanceLabel: z.string({ required_error: "distanceLabel is required", invalid_type_error: "distanceLabel must be a string" }).max(80, { message: "distanceLabel must be at most 80 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
});

export const createPressItemSchema = strictObject({
  outletName: z.string({ required_error: "outletName is required", invalid_type_error: "outletName must be a string" }).max(160, { message: "outletName must be at most 160 characters" }).nullable().optional(),
  quote: z.string({ required_error: "quote is required", invalid_type_error: "quote must be a string" }).max(2000, { message: "quote must be at most 2,000 characters" }).nullable().optional(),
  awardLabel: z.string({ required_error: "awardLabel is required", invalid_type_error: "awardLabel must be a string" }).max(300, { message: "awardLabel must be at most 300 characters" }).nullable().optional(),
  url: z.string({ required_error: "url is required", invalid_type_error: "url must be a string" }).max(1000, { message: "url must be at most 1,000 characters" }).nullable().optional(),
  isPlaceholder: z.boolean({ required_error: "isPlaceholder is required", invalid_type_error: "isPlaceholder must be true or false" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const updatePressItemSchema = strictObject({
  outletName: z.string({ required_error: "outletName is required", invalid_type_error: "outletName must be a string" }).max(160, { message: "outletName must be at most 160 characters" }).nullable().optional(),
  quote: z.string({ required_error: "quote is required", invalid_type_error: "quote must be a string" }).max(2000, { message: "quote must be at most 2,000 characters" }).nullable().optional(),
  awardLabel: z.string({ required_error: "awardLabel is required", invalid_type_error: "awardLabel must be a string" }).max(300, { message: "awardLabel must be at most 300 characters" }).nullable().optional(),
  url: z.string({ required_error: "url is required", invalid_type_error: "url must be a string" }).max(1000, { message: "url must be at most 1,000 characters" }).nullable().optional(),
  isPlaceholder: z.boolean({ required_error: "isPlaceholder is required", invalid_type_error: "isPlaceholder must be true or false" }).nullable().optional(),
  isPublished: z.boolean({ required_error: "isPublished is required", invalid_type_error: "isPublished must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

/** Direct ListQueryDto routes (pagination + sort/search only). */
export const plainListQuerySchema = listQuerySchema({});

/** GET newsletter confirm/unsubscribe link token (max matches NewsletterTokenDto). */
export const newsletterTokenQuerySchema = z.string({ required_error: 'token is required', invalid_type_error: 'token must be a string' }).min(1, { message: 'token is required' }).max(1000, { message: 'token must be at most 1,000 characters' });
