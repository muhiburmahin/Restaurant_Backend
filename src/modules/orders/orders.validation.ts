/**
 * Orders validation — checks order quotes, checkout details, addresses and
 * tracking codes before they reach the service.
 */
import { z } from 'zod';
import {
  formatBoundValue,
  formatCharBound,
} from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring orders.dto.ts (nested line/address
 * objects are .strict() too). Unknown keys are rejected with a
 * field-level envelope error (see ZodValidationPipe). List queries
 * re-add the skip/take getters the service reads from PaginationDto.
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

const email = (field: string) =>
  str(field, 254).email({ message: `${field} must be a valid email address` });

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

const phone = (field: string) => str(field, 32, 1);

/** Required text that must contain a non-whitespace character. */
const nonBlank = (field: string, max: number) =>
  str(field, max, 1).refine((v) => v.trim().length > 0, {
    message: `${field} must not be blank`,
  });

export const orderCodeParamSchema = str('code', 128, 1);
export const orderIdParamSchema = str('id', 128, 1);

export const orderLineSchema = z
  .object({
    menuItemId: str('menuItemId', 64, 1),
    variantId: str('variantId', 64).optional(),
    quantity: int('quantity', 1, 50),
    modifierOptionIds: z
      .array(str('modifierOptionIds', 64), {
        invalid_type_error: 'modifierOptionIds must be a list of option ids',
      })
      .max(30, { message: 'modifierOptionIds must contain at most 30 ids' })
      .optional(),
    note: str('note', 300).optional(),
  })
  .strict();

export const deliveryAddressSchema = z
  .object({
    line1: nonBlank('line1', 200),
    line2: str('line2', 200).optional(),
    city: nonBlank('city', 100),
    state: str('state', 50).optional(),
    postalCode: nonBlank('postalCode', 20).refine((v) => v.trim().length >= 3, { message: 'postalCode must be at least 3 characters' }),
    note: str('note', 300).optional(),
  })
  .strict();

const quoteOrderShape = {
  type: enumOf('type', ['PICKUP', 'DELIVERY']),
  items: z
    .array(orderLineSchema, {
      required_error: 'items is required',
      invalid_type_error: 'items must be a list',
    })
    .min(1, { message: 'items must contain at least one dish' })
    .max(50, { message: 'items must contain at most 50 lines' }),
  promoCode: str('promoCode', 64).optional(),
  giftCardCode: str('giftCardCode', 128).optional(),
  userId: str('userId', 64).optional(),
  pointsToRedeem: int('pointsToRedeem', 0, 1_000_000).optional(),
  tipCents: int('tipCents', 0, 100_000).optional(),
  locationSlug: str('locationSlug', 64).optional(),
  scheduledFor: str('scheduledFor', 64)
    .refine(
      (v) =>
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(
          v,
        ) && !Number.isNaN(Date.parse(v)),
      { message: 'scheduledFor must be an ISO 8601 timestamp with a timezone offset (e.g. 2027-01-01T19:00:00-05:00)' },
    )
    .optional(),
};

export const quoteOrderSchema = z.object(quoteOrderShape).strict();

export const createOrderSchema = z
  .object({
    ...quoteOrderShape,
    guestName: nonBlank('guestName', 120),
    guestPhone: phone('guestPhone'),
    guestEmail: email('guestEmail').optional(),
    paymentMethod: enumOf('paymentMethod', ['CARD', 'PAY_AT_PICKUP']),
    deliveryAddress: deliveryAddressSchema.optional(),
    allergyNote: str('allergyNote', 500).optional(),
    customerNote: str('customerNote', 1000).optional(),
  })
  .strict()
  .superRefine((dto, ctx) => {
    // Cross-field: an address on a pickup order was silently stored
    // (and echoed back); a delivery order without one can never arrive.
    if (dto.type === 'PICKUP' && dto.deliveryAddress) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deliveryAddress'],
        message: 'deliveryAddress is only for delivery orders; remove it for pickup',
      });
    }
    if (dto.type === 'DELIVERY' && !dto.deliveryAddress) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deliveryAddress'],
        message: 'deliveryAddress is required for delivery orders',
      });
    }
  });

export const verifyOrderSchema = z
  .object({ phone: phone('phone') })
  .strict();

export const cancelOrderSchema = z
  .object({
    phone: phone('phone'),
    reason: str('reason', 500).optional(),
  })
  .strict();

const ORDER_STATUSES = [
  'NEW',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COLLECTED',
  'CANCELLED',
] as const;

export const orderListQuerySchema = listQuery({
  status: enumOf('status', ORDER_STATUSES).optional(),
  type: enumOf('type', ['PICKUP', 'DELIVERY']).optional(),
});

export const orderStatusSchema = z
  .object({
    status: enumOf('status', ORDER_STATUSES),
    reason: str('reason', 500).optional(),
    prepMinutes: int('prepMinutes', 5, 120).optional(),
    driverName: str('driverName', 120).optional(),
  })
  .strict();
