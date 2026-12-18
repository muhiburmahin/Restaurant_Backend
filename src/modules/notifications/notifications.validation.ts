/**
 * Notifications validation — checks message-template, test-send and log-
 * filter requests before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the notifications DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const upsertTemplateSchema = strictObject({
  key: z.string({ required_error: "key is required", invalid_type_error: "key must be a string" }).max(100, { message: "key must be at most 100 characters" }),
  channel: enumSchema(["EMAIL", "SMS"] as const, "channel must be one of EMAIL, SMS"),
  subject: z.string({ required_error: "subject is required", invalid_type_error: "subject must be a string" }).max(300, { message: "subject must be at most 300 characters" }).nullable().optional(),
  body: z.string({ required_error: "body is required", invalid_type_error: "body must be a string" }).max(5000, { message: "body must be at most 5,000 characters" }),
  isEnabled: z.boolean({ required_error: "isEnabled is required", invalid_type_error: "isEnabled must be true or false" }).nullable().optional(),
});

export const updateTemplateSchema = strictObject({
  key: z.string({ required_error: "key is required", invalid_type_error: "key must be a string" }).max(100, { message: "key must be at most 100 characters" }).nullable().optional(),
  channel: enumSchema(["EMAIL", "SMS"] as const, "channel must be one of EMAIL, SMS").nullable().optional(),
  subject: z.string({ required_error: "subject is required", invalid_type_error: "subject must be a string" }).max(300, { message: "subject must be at most 300 characters" }).nullable().optional(),
  body: z.string({ required_error: "body is required", invalid_type_error: "body must be a string" }).max(5000, { message: "body must be at most 5,000 characters" }).nullable().optional(),
  isEnabled: z.boolean({ required_error: "isEnabled is required", invalid_type_error: "isEnabled must be true or false" }).nullable().optional(),
});

export const testSendSchema = strictObject({
  templateKey: z.string({ required_error: "templateKey is required", invalid_type_error: "templateKey must be a string" }).max(100, { message: "templateKey must be at most 100 characters" }),
  channel: enumSchema(["EMAIL", "SMS"] as const, "channel must be one of EMAIL, SMS"),
  to: z.string({ required_error: "to is required", invalid_type_error: "to must be a string" }).max(200, { message: "to must be at most 200 characters" }),
  variables: z.record(z.unknown(), { invalid_type_error: "variables must be an object" }).refine((v) => !Array.isArray(v), { message: "variables must be an object" }).nullable().optional(),
});

export const logQuerySchema = listQuerySchema({
  channel: z.string({ required_error: "channel is required", invalid_type_error: "channel must be a string" }).max(64, { message: "channel must be at most 64 characters" }).optional(),
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
  templateKey: z.string({ required_error: "templateKey is required", invalid_type_error: "templateKey must be a string" }).max(64, { message: "templateKey must be at most 64 characters" }).optional(),
});

/** Direct ListQueryDto routes (pagination + sort/search only). */
export const plainListQuerySchema = listQuerySchema({});
