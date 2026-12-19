import { z } from 'zod';
import { listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

export const uploadMediaSchema = strictObject({
  altText: z.string({ required_error: "altText is required", invalid_type_error: "altText must be a string" }).max(300, { message: "altText must be at most 300 characters" }).nullable().optional(),
  credit: z.string({ required_error: "credit is required", invalid_type_error: "credit must be a string" }).max(300, { message: "credit must be at most 300 characters" }).nullable().optional(),
});

/** Direct ListQueryDto routes (pagination + sort/search only). */
export const plainListQuerySchema = listQuerySchema({});
