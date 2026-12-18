/**
 * Dashboard validation — checks date-range, ROI and checklist requests. The
 * reports module reuses the date-range check from here.
 */
import { z } from 'zod';
import { strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the dashboard DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const rangeQuerySchema = strictObject({
  range: z.string({ required_error: "range is required", invalid_type_error: "range must be a string" }).max(64, { message: "range must be at most 64 characters" }).optional(),
  from: z.string({ required_error: "from is required", invalid_type_error: "from must be a string" }).max(64, { message: "from must be at most 64 characters" }).optional(),
  to: z.string({ required_error: "to is required", invalid_type_error: "to must be a string" }).max(64, { message: "to must be at most 64 characters" }).optional(),
});

export const roiSchema = strictObject({
  marketplaceOrdersPerMonth: z.number({ required_error: "marketplaceOrdersPerMonth is required", invalid_type_error: "marketplaceOrdersPerMonth must be a number" }).finite({ message: "marketplaceOrdersPerMonth must be a number" }).min(0, { message: "marketplaceOrdersPerMonth must be at least 0" }).max(100000, { message: "marketplaceOrdersPerMonth must be at most 100,000" }),
  avgOrderValueCents: z.number({ required_error: "avgOrderValueCents is required", invalid_type_error: "avgOrderValueCents must be a whole number" }).finite({ message: "avgOrderValueCents must be a whole number" }).int({ message: "avgOrderValueCents must be a whole number" }).min(0, { message: "avgOrderValueCents must be at least $0.00" }).max(10000000, { message: "avgOrderValueCents must be at most $100,000.00" }),
  commissionPercent: z.number({ required_error: "commissionPercent is required", invalid_type_error: "commissionPercent must be a number" }).finite({ message: "commissionPercent must be a number" }).min(0, { message: "commissionPercent must be at least 0" }).max(100, { message: "commissionPercent must be at most 100" }).default(25),
  cardFeePercent: z.number({ required_error: "cardFeePercent is required", invalid_type_error: "cardFeePercent must be a number" }).finite({ message: "cardFeePercent must be a number" }).min(0, { message: "cardFeePercent must be at least 0" }).max(100, { message: "cardFeePercent must be at most 100" }).default(2.9),
  shiftPercent: z.number({ required_error: "shiftPercent is required", invalid_type_error: "shiftPercent must be a number" }).finite({ message: "shiftPercent must be a number" }).min(0, { message: "shiftPercent must be at least 0" }).max(100, { message: "shiftPercent must be at most 100" }),
  websiteCostCents: z.number({ required_error: "websiteCostCents is required", invalid_type_error: "websiteCostCents must be a whole number" }).finite({ message: "websiteCostCents must be a whole number" }).int({ message: "websiteCostCents must be a whole number" }).min(0, { message: "websiteCostCents must be at least $0.00" }).max(1000000000, { message: "websiteCostCents must be at most $10,000,000.00" }).nullable().optional(),
});

export const checklistToggleSchema = strictObject({
  done: z.boolean({ required_error: "done is required", invalid_type_error: "done must be true or false" }).nullable().optional(),
});

export const createChecklistItemSchema = strictObject({
  label: z.string({ required_error: "label is required", invalid_type_error: "label must be a string" }).max(300, { message: "label must be at most 300 characters" }),
  phase: z.string({ required_error: "phase is required", invalid_type_error: "phase must be a string" }).max(64, { message: "phase must be at most 64 characters" }),
});

/** GET checklist ?phase= filter (optional, max matches CreateChecklistItemDto.phase). */
export const phaseQuerySchema = z.string({ invalid_type_error: 'phase must be a string' }).max(64, { message: 'phase must be at most 64 characters' }).optional();
