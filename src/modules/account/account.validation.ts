/**
 * Account validation — checks the filters and change/cancel requests for a
 * guest's own reservations and orders. Bad input is rejected before the
 * service runs.
 */
import { z } from 'zod';
import {
  enumSchema,
  listQuerySchema,
  optionalPlainString,
  plainString,
  strictObject,
} from '../../common/validation/zod-helpers';
import {
  ACCOUNT_ORDER_SCOPES,
  ACCOUNT_RESERVATION_SCOPES,
} from './account.dto';

/**
 * Round-7 Zod schemas mirroring account.dto.ts exactly (strict
 * unknown-key rejection). Query page/limit coerce explicitly from
 * query strings; body partySize must be a real JSON number.
 */

const DATE_MSG = 'date must be a calendar date in YYYY-MM-DD format';
const TIME_MSG = 'time must be a local time in HH:MM (24-hour) format';

export const accountReservationsQuerySchema = listQuerySchema({
  scope: enumSchema(ACCOUNT_RESERVATION_SCOPES, 'scope must be upcoming, past or all')
    .default('upcoming'),
  status: enumSchema(
    ['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] as const,
    'status must be PENDING, CONFIRMED, SEATED, COMPLETED, CANCELLED or NO_SHOW',
  ).optional(),
});

export const accountOrdersQuerySchema = listQuerySchema({
  scope: enumSchema(ACCOUNT_ORDER_SCOPES, 'scope must be active, past or all')
    .default('all'),
  status: enumSchema(
    [
      'NEW',
      'ACCEPTED',
      'PREPARING',
      'READY',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'COLLECTED',
      'CANCELLED',
    ] as const,
    'status must be NEW, ACCEPTED, PREPARING, READY, OUT_FOR_DELIVERY, DELIVERED, COLLECTED or CANCELLED',
  ).optional(),
});

export const accountModifyReservationSchema = strictObject({
  // DTO checks shape only (@Matches); real-calendar validation stays
  // in the service, unchanged.
  date: plainString('date').regex(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MSG })
    .nullable()
    .optional(),
  time: plainString('time')
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: TIME_MSG })
    .nullable()
    .optional(),
  partySize: z
    .number({
      invalid_type_error: 'partySize must be a whole number',
    })
    .int({ message: 'partySize must be a whole number' })
    .min(1, { message: 'partySize must be at least 1' })
    .max(50, { message: 'partySize must be at most 50' })
    .nullable()
    .optional(),
  areaSlug: optionalPlainString('areaSlug', { max: 64 }),
  occasion: optionalPlainString('occasion', { max: 120 }),
  allergyNote: optionalPlainString('allergyNote', { max: 500 }),
  guestNote: optionalPlainString('guestNote', { max: 1000 }),
});

export const accountCancelSchema = strictObject({
  reason: optionalPlainString('reason', { max: 500 }),
});
