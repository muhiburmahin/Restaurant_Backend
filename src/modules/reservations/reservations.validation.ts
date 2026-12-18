/**
 * Reservations validation — checks availability, booking, change and lookup
 * requests before they reach the service.
 */
import { z } from 'zod';
import {
  formatBoundValue,
  formatCharBound,
} from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring reservations.dto.ts. Every object is
 * .strict(): unknown keys are rejected with a field-level envelope
 * error (see ZodValidationPipe). Query ints accept the raw query
 * string form as well as the number the global class-validator pipe
 * (which runs first) produces; list queries re-add the skip/take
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

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const date = (field: string) =>
  str(field, 10).regex(DATE, {
    message: `${field} must be a calendar date in YYYY-MM-DD format`,
  });
const time = (field: string) =>
  str(field, 5).regex(TIME, {
    message: `${field} must be a local time in HH:MM (24-hour) format`,
  });
const phone = (field: string) => str(field, 32, 1);
const nonBlank = (field: string, max: number) =>
  str(field, max, 1).refine((v) => v.trim().length > 0, {
    message: `${field} must not be blank`,
  });

export const reservationCodeParamSchema = str('code', 128, 1);
export const reservationIdParamSchema = str('id', 128, 1);

export const availabilitySchema = z
  .object({
    date: date('date'),
    partySize: int('partySize', 1, 200),
    areaSlug: str('areaSlug', 64).optional(),
    locationSlug: str('locationSlug', 64).optional(),
  })
  .strict();

const createReservationShape = {
  date: date('date'),
  time: time('time'),
  partySize: int('partySize', 1, 200),
  guestName: nonBlank('guestName', 120),
  guestPhone: phone('guestPhone'),
  guestEmail: email('guestEmail').optional(),
  areaSlug: str('areaSlug', 64).optional(),
  locationSlug: str('locationSlug', 64).optional(),
  occasion: str('occasion', 120).optional(),
  allergyNote: str('allergyNote', 500).optional(),
  guestNote: str('guestNote', 1000).optional(),
  policyAccepted: bool('policyAccepted').optional(),
  userId: str('userId', 64).optional(),
};

export const createReservationSchema = z.object(createReservationShape).strict();

export const adminCreateReservationSchema = z
  .object({
    ...createReservationShape,
    source: enumOf('source', [
      'DIRECT_WEB',
      'PHONE',
      'GOOGLE',
      'WALK_IN',
      'ADMIN',
    ]).optional(),
    waiveDeposit: bool('waiveDeposit').optional(),
  })
  .strict();

export const verifyReservationQuerySchema = z
  .object({ phone: phone('phone').optional() })
  .strict();

export const cancelReservationSchema = z
  .object({
    phone: phone('phone'),
    reason: str('reason', 500).optional(),
  })
  .strict();

export const modifyReservationSchema = z
  .object({
    phone: phone('phone'),
    date: date('date').optional(),
    time: time('time').optional(),
    partySize: int('partySize', 1, 200).optional(),
    areaSlug: str('areaSlug', 64).optional(),
    occasion: str('occasion', 120).optional(),
    allergyNote: str('allergyNote', 500).optional(),
    guestNote: str('guestNote', 1000).optional(),
  })
  .strict();

export const reservationListQuerySchema = listQuery({
  date: date('date').optional(),
  status: enumOf('status', [
    'PENDING',
    'CONFIRMED',
    'SEATED',
    'COMPLETED',
    'CANCELLED',
    'NO_SHOW',
  ]).optional(),
  areaSlug: str('areaSlug', 64).optional(),
  locationSlug: str('locationSlug', 64).optional(),
  locationId: str('locationId', 64).optional(),
});

export const updateReservationSchema = z
  .object({
    guestName: nonBlank('guestName', 120).optional(),
    guestPhone: phone('guestPhone').optional(),
    guestEmail: email('guestEmail').optional(),
    occasion: str('occasion', 120).optional(),
    allergyNote: str('allergyNote', 500).optional(),
    guestNote: str('guestNote', 1000).optional(),
    version: coercedInt('version', 1, 1_000_000_000).optional(),
  })
  .strict();

export const reservationStatusSchema = z
  .object({
    status: enumOf('status', [
      'PENDING',
      'CONFIRMED',
      'SEATED',
      'COMPLETED',
      'CANCELLED',
      'NO_SHOW',
    ]),
    reason: str('reason', 500).optional(),
    waiveDepositForfeit: bool('waiveDepositForfeit').optional(),
    waiveDeposit: bool('waiveDeposit').optional(),
    managerOverride: bool('managerOverride').optional(),
  })
  .strict();

export const resumePaymentSchema = z
  .object({ phone: phone('phone') })
  .strict();
