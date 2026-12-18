/**
 * Media validation — checks media upload details and list filters before
 * they reach the service.
 */
import { z } from 'zod';
import { listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the media DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const uploadMediaSchema = strictObject({
  altText: z.string({ required_error: "altText is required", invalid_type_error: "altText must be a string" }).max(300, { message: "altText must be at most 300 characters" }).nullable().optional(),
  credit: z.string({ required_error: "credit is required", invalid_type_error: "credit must be a string" }).max(300, { message: "credit must be at most 300 characters" }).nullable().optional(),
});

/** Direct ListQueryDto routes (pagination + sort/search only). */
export const plainListQuerySchema = listQuerySchema({});
