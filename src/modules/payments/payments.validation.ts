/**
 * Payments validation — checks refund requests and payment/refund list
 * filters before they reach the service.
 */
import { z } from 'zod';
import {
  formatBoundValue,
  formatCharBound,
} from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring payments.dto.ts. Every object is
 * .strict(): unknown keys are rejected with a field-level envelope
 * error (see ZodValidationPipe). List queries re-add the skip/take
 * getters the service reads from PaginationDto.
 *
 * The Stripe webhook route deliberately has NO schema here: its raw
 * body must reach signature verification byte-for-byte, unparsed.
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

const enumOf = <T extends readonly [string, ...string[]]>(
  field: string,
  values: T,
) =>
  z.enum(values, {
    required_error: `${field} is required`,
    message: `${field} must be one of ${values.join(', ')}`,
  });

/** Int that also accepts an integer string (query / @Type(() => Number) fields). */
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

export const paymentIdParamSchema = str('id', 128, 1);

export const refundSchema = z
  .object({
    amountCents: int('amountCents', 1, 100_000_000).optional(),
    reason: str('reason', 500, 1),
    idempotencyKey: str('idempotencyKey', 128).optional(),
  })
  .strict();

export const paymentListQuerySchema = listQuery({
  purpose: enumOf('purpose', [
    'ORDER',
    'RESERVATION_DEPOSIT',
    'GIFT_CARD_PURCHASE',
    'EVENT_TICKET',
    'ENQUIRY_DEPOSIT',
  ]).optional(),
  status: enumOf('status', [
    'UNPAID',
    'PENDING',
    'PAID',
    'PAY_AT_PICKUP',
    'DEPOSIT_HELD',
    'DEPOSIT_FORFEITED',
    'REFUNDED',
    'PARTIALLY_REFUNDED',
    'FAILED',
  ]).optional(),
  orderId: str('orderId', 64).optional(),
  reservationId: str('reservationId', 64).optional(),
  giftCardId: str('giftCardId', 64).optional(),
});

export const refundListQuerySchema = listQuery({
  status: enumOf('status', [
    'PENDING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
  ]).optional(),
  paymentId: str('paymentId', 64).optional(),
  minAmountCents: coercedInt('minAmountCents', 0, 100_000_000).optional(),
});
