/**
 * Waitlist validation — checks join, claim, leave and list-filter requests
 * before they reach the service.
 */
import { z } from 'zod';
import {
  formatBoundValue,
  formatCharBound,
} from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring waitlist.dto.ts. Every object is
 * .strict(): unknown keys are rejected with a field-level envelope
 * error (see ZodValidationPipe). List queries re-add the skip/take
 * getters the service reads from PaginationDto.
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

const phone = (field: string) => str(field, 32, 1);
const nonBlank = (field: string, max: number) =>
  str(field, max, 1).refine((v) => v.trim().length > 0, {
    message: `${field} must not be blank`,
  });

export const waitlistCodeParamSchema = str('code', 128, 1);
export const waitlistIdParamSchema = str('id', 128, 1);

export const joinWaitlistSchema = z
  .object({
    guestName: nonBlank('guestName', 120),
    guestPhone: phone('guestPhone'),
    partySize: int('partySize', 1, 50),
    areaSlug: str('areaSlug', 64).optional(),
    preferredWindow: enumOf('preferredWindow', [
      'ASAP',
      '18-19',
      '19-20',
      '20+',
    ]).optional(),
    occasion: str('occasion', 120).optional(),
    allergyNote: str('allergyNote', 500).optional(),
    smsConsent: bool('smsConsent').optional(),
    locationSlug: str('locationSlug', 64).optional(),
  })
  .strict();

export const waitlistGuestActionSchema = z
  .object({ phone: phone('phone') })
  .strict();

/** Deprecated ?phone= lookup (header preferred); unknown keys rejected. */
export const waitlistLookupQuerySchema = z
  .object({ phone: phone('phone').optional() })
  .strict();

export const waitlistListQuerySchema = listQuery({
  locationSlug: str('locationSlug', 64).optional(),
  locationId: str('locationId', 64).optional(),
  status: enumOf('status', [
    'WAITING',
    'NOTIFIED',
    'CLAIMED',
    'SEATED',
    'LEFT',
    'EXPIRED',
    'REMOVED',
  ]).optional(),
});

export const waitlistActionSchema = z
  .object({
    reason: str('reason', 500).optional(),
    tableId: str('tableId', 64).optional(),
  })
  .strict();
