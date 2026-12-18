/**
 * Promotions validation — checks promo-code create/update and guest code-
 * check requests before they reach the service.
 */
import { z } from 'zod';
import {
  formatBoundValue,
  formatCharBound,
} from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring promotions.dto.ts. Every object is
 * .strict(): unknown keys are rejected with a field-level envelope
 * error (see ZodValidationPipe). Nullable fields mirror the DTO
 * `| null` types (null clears the stored value); the list query
 * re-adds the skip/take getters the service reads from PaginationDto.
 */

const str = (field: string, max: number, min = 0) =>
  z
    .string({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a string`,
    })
    .min(min, { message: `${field} must be at least ${formatCharBound(min)} characters` })
    .max(max, { message: `${field} must be at most ${formatCharBound(max)} characters` });

const int = (field: string, min: number, max: number) =>
  z
    .number({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a whole number`,
    })
    .int({ message: `${field} must be a whole number` })
    .min(min, { message: `${field} must be at least ${formatBoundValue(field, min)}` })
    .max(max, { message: `${field} must be at most ${formatBoundValue(field, max)}` });

const bool = (field: string) =>
  z.boolean({
    required_error: `${field} is required`,
    invalid_type_error: `${field} must be true or false`,
  });

const enumOf = <T extends readonly [string, ...string[]]>(
  field: string,
  values: T,
) =>
  z.enum(values, {
    required_error: `${field} is required`,
    message: `${field} must be one of ${values.join(', ')}`,
  });

/** Int that also accepts an integer string (raw query form). */
const coercedInt = (field: string, min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v),
    int(field, min, max),
  );

const listQuery = <T extends z.ZodRawShape>(extra: T) =>
  z
    .object({
      page: coercedInt('page', 1, 10_000).default(1),
      limit: coercedInt('limit', 1, 100).default(20),
      sort: str('sort', 200).optional(),
      search: str('search', 200).optional(),
      ...extra,
    })
    .strict()
    .transform((q) => {
      const page = q.page ?? 1;
      const limit = q.limit ?? 20;
      return { ...q, page, limit, skip: (page - 1) * limit, take: limit };
    });

export const promotionIdParamSchema = str('id', 128, 1);

export const validatePromoSchema = z
  .object({
    code: str('code', 60, 1),
    subtotalCents: int('subtotalCents', 0, 10_000_000),
    deliveryFeeCents: int('deliveryFeeCents', 0, 100_000).optional(),
    orderType: enumOf('orderType', ['PICKUP', 'DELIVERY']).optional(),
  })
  .strict();

const promoCode = () =>
  str('code', 60, 3).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, {
    message:
      'code must use letters, numbers, hyphens or underscores and start with a letter or number',
  });

const promoShape = {
  percentOff: int('percentOff', 1, 100).nullable().optional(),
  amountOffCents: int('amountOffCents', 1, 1_000_000).nullable().optional(),
  minSubtotalCents: int('minSubtotalCents', 0, 1_000_000).optional(),
  maxDiscountCents: int('maxDiscountCents', 1, 1_000_000).nullable().optional(),
  startsAt: str('startsAt', 40).nullable().optional(),
  endsAt: str('endsAt', 40).nullable().optional(),
  usageLimit: int('usageLimit', 1, 1_000_000).nullable().optional(),
  isActive: bool('isActive').optional(),
};

export const createPromoSchema = z
  .object({
    code: promoCode(),
    type: enumOf('type', ['PERCENT', 'FIXED_AMOUNT', 'FREE_DELIVERY']),
    ...promoShape,
  })
  .strict();

export const updatePromoSchema = z
  .object({
    code: promoCode().optional(),
    type: enumOf('type', ['PERCENT', 'FIXED_AMOUNT', 'FREE_DELIVERY']).optional(),
    ...promoShape,
  })
  .strict();

export const promotionListQuerySchema = listQuery({});
