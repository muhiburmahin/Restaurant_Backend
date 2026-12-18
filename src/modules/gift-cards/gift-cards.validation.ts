/**
 * Gift-cards validation — checks gift-card orders, balance checks, corporate
 * orders and admin requests before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';
import { isSafeImageUrl } from '../../common/utils/security.util';
import { SLUG_PATTERN } from '../../common/dto/validators';

/**
 * Round-7 Zod schemas mirroring the gift-cards DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const createGiftCardOrderSchema = strictObject({
  amountCents: z.number({ required_error: "amountCents is required", invalid_type_error: "amountCents must be a whole number" }).finite({ message: "amountCents must be a whole number" }).int({ message: "amountCents must be a whole number" }).min(1, { message: "amountCents must be at least $0.01" }).max(100000, { message: "amountCents must be at most $1,000.00" }),
  quantity: z.number({ required_error: "quantity is required", invalid_type_error: "quantity must be a whole number" }).finite({ message: "quantity must be a whole number" }).int({ message: "quantity must be a whole number" }).min(1, { message: "quantity must be at least 1" }).max(20, { message: "quantity must be at most 20" }).nullable().optional().transform((v) => v ?? 1),
  designId: z.string({ required_error: "designId is required", invalid_type_error: "designId must be a string" }).max(100, { message: "designId must be at most 100 characters" }).nullable().optional(),
  deliveryMethod: enumSchema(["EMAIL_NOW", "EMAIL_SCHEDULED", "PRINT_AT_HOME"] as const, "deliveryMethod must be one of EMAIL_NOW, EMAIL_SCHEDULED, PRINT_AT_HOME").nullable().optional().transform((v) => v ?? "EMAIL_NOW"),
  scheduledAt: z.string({ required_error: "scheduledAt is required", invalid_type_error: "scheduledAt must be a string" }).max(64, { message: "scheduledAt must be at most 64 characters" }).nullable().optional(),
  recipientName: z.string({ required_error: "recipientName is required", invalid_type_error: "recipientName must be a string" }).max(120, { message: "recipientName must be at most 120 characters" }).nullable().optional(),
  recipientEmail: z.string({ required_error: "recipientEmail is required", invalid_type_error: "recipientEmail must be a string" }).email({ message: "recipientEmail must be a valid email address" }).nullable().optional(),
  senderName: z.string({ required_error: "senderName is required", invalid_type_error: "senderName must be a string" }).max(120, { message: "senderName must be at most 120 characters" }),
  buyerEmail: z.string({ required_error: "buyerEmail is required", invalid_type_error: "buyerEmail must be a string" }).email({ message: "buyerEmail must be a valid email address" }),
  message: z.string({ required_error: "message is required", invalid_type_error: "message must be a string" }).max(500, { message: "message must be at most 500 characters" }).nullable().optional(),
  occasion: z.string({ required_error: "occasion is required", invalid_type_error: "occasion must be a string" }).max(60, { message: "occasion must be at most 60 characters" }).nullable().optional(),
});

export const giftCardBalanceSchema = strictObject({
  code: z.string({ required_error: "code is required", invalid_type_error: "code must be a string" }).max(200, { message: "code must be at most 200 characters" }),
});

export const corporateEnquirySchema = strictObject({
  companyName: z.string({ required_error: "companyName is required", invalid_type_error: "companyName must be a string" }).max(160, { message: "companyName must be at most 160 characters" }),
  contactName: z.string({ required_error: "contactName is required", invalid_type_error: "contactName must be a string" }).max(120, { message: "contactName must be at most 120 characters" }),
  contactEmail: z.string({ required_error: "contactEmail is required", invalid_type_error: "contactEmail must be a string" }).email({ message: "contactEmail must be a valid email address" }),
  contactPhone: z.string({ required_error: "contactPhone is required", invalid_type_error: "contactPhone must be a string" }).max(30, { message: "contactPhone must be at most 30 characters" }).nullable().optional(),
  quantity: z.number({ required_error: "quantity is required", invalid_type_error: "quantity must be a whole number" }).finite({ message: "quantity must be a whole number" }).int({ message: "quantity must be a whole number" }).min(1, { message: "quantity must be at least 1" }).max(10000, { message: "quantity must be at most 10,000" }),
  amountPerCardCents: z.number({ required_error: "amountPerCardCents is required", invalid_type_error: "amountPerCardCents must be a whole number" }).finite({ message: "amountPerCardCents must be a whole number" }).int({ message: "amountPerCardCents must be a whole number" }).min(1, { message: "amountPerCardCents must be at least $0.01" }).max(100000, { message: "amountPerCardCents must be at most $1,000.00" }),
  message: z.string({ required_error: "message is required", invalid_type_error: "message must be a string" }).max(2000, { message: "message must be at most 2,000 characters" }).nullable().optional(),
});

export const adminIssueGiftCardSchema = strictObject({
  amountCents: z.number({ required_error: "amountCents is required", invalid_type_error: "amountCents must be a whole number" }).finite({ message: "amountCents must be a whole number" }).int({ message: "amountCents must be a whole number" }).min(1, { message: "amountCents must be at least $0.01" }).max(100000, { message: "amountCents must be at most $1,000.00" }),
  designId: z.string({ required_error: "designId is required", invalid_type_error: "designId must be a string" }).max(100, { message: "designId must be at most 100 characters" }).nullable().optional(),
  recipientName: z.string({ required_error: "recipientName is required", invalid_type_error: "recipientName must be a string" }).max(120, { message: "recipientName must be at most 120 characters" }).nullable().optional(),
  recipientEmail: z.string({ required_error: "recipientEmail is required", invalid_type_error: "recipientEmail must be a string" }).email({ message: "recipientEmail must be a valid email address" }).nullable().optional(),
  senderName: z.string({ required_error: "senderName is required", invalid_type_error: "senderName must be a string" }).max(120, { message: "senderName must be at most 120 characters" }).nullable().optional(),
  message: z.string({ required_error: "message is required", invalid_type_error: "message must be a string" }).max(500, { message: "message must be at most 500 characters" }).nullable().optional(),
  reason: z.string({ required_error: "reason is required", invalid_type_error: "reason must be a string" }).max(500, { message: "reason must be at most 500 characters" }),
  sendEmail: z.boolean({ required_error: "sendEmail is required", invalid_type_error: "sendEmail must be true or false" }).nullable().optional().transform((v) => v ?? false),
});

export const corporateRecipientSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).max(120, { message: "name must be at most 120 characters" }),
  email: z.string({ required_error: "email is required", invalid_type_error: "email must be a string" }).email({ message: "email must be a valid email address" }),
});

export const adminCorporateOrderSchema = strictObject({
  amountPerCardCents: z.number({ required_error: "amountPerCardCents is required", invalid_type_error: "amountPerCardCents must be a whole number" }).finite({ message: "amountPerCardCents must be a whole number" }).int({ message: "amountPerCardCents must be a whole number" }).min(1, { message: "amountPerCardCents must be at least $0.01" }).max(100000, { message: "amountPerCardCents must be at most $1,000.00" }),
  companyName: z.string({ required_error: "companyName is required", invalid_type_error: "companyName must be a string" }).max(160, { message: "companyName must be at most 160 characters" }),
  buyerEmail: z.string({ required_error: "buyerEmail is required", invalid_type_error: "buyerEmail must be a string" }).email({ message: "buyerEmail must be a valid email address" }),
  recipients: z.array(corporateRecipientSchema, { required_error: "recipients is required", invalid_type_error: "recipients must be an array" }).max(500, { message: "recipients must contain at most 500 entries" }).nullable().optional(),
  quantity: z.number({ required_error: "quantity is required", invalid_type_error: "quantity must be a whole number" }).finite({ message: "quantity must be a whole number" }).int({ message: "quantity must be a whole number" }).min(1, { message: "quantity must be at least 1" }).max(500, { message: "quantity must be at most 500" }).nullable().optional(),
  reason: z.string({ required_error: "reason is required", invalid_type_error: "reason must be a string" }).max(500, { message: "reason must be at most 500 characters" }),
});

export const adjustGiftCardSchema = strictObject({
  deltaCents: z.number({ required_error: "deltaCents is required", invalid_type_error: "deltaCents must be a whole number" }).finite({ message: "deltaCents must be a whole number" }).int({ message: "deltaCents must be a whole number" }).min(-100000, { message: "deltaCents must be at least $-1,000.00" }).max(100000, { message: "deltaCents must be at most $1,000.00" }),
  reason: z.string({ required_error: "reason is required", invalid_type_error: "reason must be a string" }).max(500, { message: "reason must be at most 500 characters" }),
});

export const disableGiftCardSchema = strictObject({
  reason: z.string({ required_error: "reason is required", invalid_type_error: "reason must be a string" }).max(500, { message: "reason must be at most 500 characters" }),
});

export const giftCardConfigSchema = strictObject({
  amountOptionsCents: z.array(z.number({ required_error: "amountOptionsCents is required", invalid_type_error: "amountOptionsCents must be a whole number" }).finite({ message: "amountOptionsCents must be a whole number" }).int({ message: "amountOptionsCents must be a whole number" }).min(1, { message: "amountOptionsCents must be at least $0.01" }).max(100000, { message: "amountOptionsCents must be at most $1,000.00" }), { required_error: "amountOptionsCents is required", invalid_type_error: "amountOptionsCents must be an array" }).max(20, { message: "amountOptionsCents must contain at most 20 entries" }).nullable().optional(),
  customMinCents: z.number({ required_error: "customMinCents is required", invalid_type_error: "customMinCents must be a whole number" }).finite({ message: "customMinCents must be a whole number" }).int({ message: "customMinCents must be a whole number" }).min(1, { message: "customMinCents must be at least $0.01" }).max(100000, { message: "customMinCents must be at most $1,000.00" }).nullable().optional(),
  customMaxCents: z.number({ required_error: "customMaxCents is required", invalid_type_error: "customMaxCents must be a whole number" }).finite({ message: "customMaxCents must be a whole number" }).int({ message: "customMaxCents must be a whole number" }).min(1, { message: "customMaxCents must be at least $0.01" }).max(100000, { message: "customMaxCents must be at most $1,000.00" }).nullable().optional(),
  neverExpires: z.boolean({ required_error: "neverExpires is required", invalid_type_error: "neverExpires must be true or false" }).nullable().optional(),
  expiryMonths: z.number({ required_error: "expiryMonths is required", invalid_type_error: "expiryMonths must be a whole number" }).finite({ message: "expiryMonths must be a whole number" }).int({ message: "expiryMonths must be a whole number" }).min(1, { message: "expiryMonths must be at least 1" }).max(120, { message: "expiryMonths must be at most 120" }).nullable().optional(),
});

export const adminGiftCardQuerySchema = listQuerySchema({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
  isCorporate: z.string({ required_error: "isCorporate is required", invalid_type_error: "isCorporate must be a string" }).max(64, { message: "isCorporate must be at most 64 characters" }).optional(),
});

export const createGiftCardDesignSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"house-classic\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(500, { message: "imageUrl must be at most 500 characters" }).refine(isSafeImageUrl, { message: "imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const updateGiftCardDesignSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"house-classic\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(500, { message: "imageUrl must be at most 500 characters" }).refine(isSafeImageUrl, { message: "imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

/** Direct ListQueryDto routes (pagination + sort/search only). */
export const plainListQuerySchema = listQuerySchema({});
