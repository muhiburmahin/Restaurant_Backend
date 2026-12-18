/**
 * Exports validation — checks which export an admin asked for and the list
 * filters.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the exports DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const createExportSchema = strictObject({
  type: enumSchema(["orders", "reservations", "customers", "gift-cards", "payments", "enquiries", "reviews"] as const, "type must be one of orders, reservations, customers, gift-cards, payments, enquiries, reviews"),
  format: enumSchema(["CSV", "PDF"] as const, "format must be one of CSV, PDF").nullable().optional().transform((v) => v ?? 'CSV'),
  from: z.string({ required_error: "from is required", invalid_type_error: "from must be a string" }).max(64, { message: "from must be at most 64 characters" }).nullable().optional(),
  to: z.string({ required_error: "to is required", invalid_type_error: "to must be a string" }).max(64, { message: "to must be at most 64 characters" }).nullable().optional(),
  range: z.string({ required_error: "range is required", invalid_type_error: "range must be a string" }).max(64, { message: "range must be at most 64 characters" }).nullable().optional(),
  filters: z.record(z.unknown(), { invalid_type_error: "filters must be an object" }).refine((v) => !Array.isArray(v), { message: "filters must be an object" }).nullable().optional(),
});

export const exportQuerySchema = listQuerySchema({
  type: z.string({ required_error: "type is required", invalid_type_error: "type must be a string" }).max(64, { message: "type must be at most 64 characters" }).optional(),
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
});
