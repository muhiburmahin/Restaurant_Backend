import type { ZodTypeAny } from 'zod';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { ValidationFieldError } from '../../common/errors/validation-details';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  adminCreateReservationSchema,
  availabilitySchema,
  createReservationSchema,
  modifyReservationSchema,
  reservationCodeParamSchema,
  reservationListQuerySchema,
  reservationStatusSchema,
  updateReservationSchema,
  verifyReservationQuerySchema,
} from './reservations.validation';

function run(schema: ZodTypeAny, value: unknown, type: 'body' | 'query' | 'param' = 'body', data?: string) {
  return new ZodValidationPipe(schema).transform(value, { type, data });
}

function expectFieldError(
  schema: ZodTypeAny,
  value: unknown,
  field: string,
  type: 'body' | 'query' | 'param' = 'body',
  data?: string,
) {
  try {
    run(schema, value, type, data);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe(ErrorCodes.VALIDATION_ERROR);
    expect(appErr.getStatus()).toBe(400);
    const details = appErr.details as ValidationFieldError[];
    expect(details.map((d) => d.field)).toContain(field);
    expect(details.find((d) => d.field === field)?.messages.length).toBeGreaterThan(0);
    return;
  }
  throw new Error(`expected validation error for field ${field}`);
}

const validCreate = {
  date: '2026-12-19',
  time: '19:30',
  partySize: 2,
  guestName: 'Alex Morgan',
  guestPhone: '+1 (212) 555-0123',
};

describe('reservations Zod validation (round 7)', () => {
  it('accepts a valid create payload', () => {
    expect(run(createReservationSchema, validCreate)).toMatchObject(validCreate);
  });

  it('rejects unknown keys (strict)', () => {
    expectFieldError(createReservationSchema, { ...validCreate, isAdmin: true }, 'isAdmin');
    expectFieldError(availabilitySchema, { date: '2026-12-19', partySize: 2, tableId: 'x' }, 'tableId');
  });

  it('rejects bad date/time/partySize/email with field errors', () => {
    expectFieldError(createReservationSchema, { ...validCreate, date: '19/12/2026' }, 'date');
    expectFieldError(createReservationSchema, { ...validCreate, time: '25:00' }, 'time');
    expectFieldError(createReservationSchema, { ...validCreate, partySize: 0 }, 'partySize');
    expectFieldError(createReservationSchema, { ...validCreate, partySize: 2.5 }, 'partySize');
    expectFieldError(createReservationSchema, { ...validCreate, partySize: '2' }, 'partySize');
    expectFieldError(createReservationSchema, { ...validCreate, guestEmail: 'not-an-email' }, 'guestEmail');
    expectFieldError(createReservationSchema, { ...validCreate, guestName: '' }, 'guestName');
  });

  it('rejects missing required fields individually', () => {
    expectFieldError(createReservationSchema, {}, 'guestName');
    expectFieldError(createReservationSchema, undefined, 'guestPhone');
  });

  it('admin create accepts source/waiveDeposit but rejects bad source', () => {
    expect(run(adminCreateReservationSchema, { ...validCreate, source: 'PHONE', waiveDeposit: true })).toMatchObject({ source: 'PHONE' });
    expectFieldError(adminCreateReservationSchema, { ...validCreate, source: 'PIGEON' }, 'source');
    // source is admin-only: public schema is strict about it
    expectFieldError(createReservationSchema, { ...validCreate, source: 'PHONE' }, 'source');
  });

  it('modify/status/update reject invalid values', () => {
    // round 17C: modify bound aligned with create (200); policy maxOnlinePartySize decides
    expectFieldError(modifyReservationSchema, { phone: '+12125550123', partySize: 201 }, 'partySize');
    expectFieldError(reservationStatusSchema, { status: 'MAYBE' }, 'status');
    expectFieldError(reservationStatusSchema, { status: 'CONFIRMED', managerOverride: 'yes' }, 'managerOverride');
    expectFieldError(updateReservationSchema, { version: 0 }, 'version');
    expect(run(updateReservationSchema, { version: '3' })).toMatchObject({ version: 3 });
  });

  it('list query coerces page/limit, adds skip/take, rejects junk', () => {
    expect(run(reservationListQuerySchema, { page: '2', limit: '10' }, 'query')).toMatchObject({
      page: 2, limit: 10, skip: 10, take: 10,
    });
    expect(run(reservationListQuerySchema, {}, 'query')).toMatchObject({ page: 1, limit: 20, skip: 0, take: 20 });
    expectFieldError(reservationListQuerySchema, { limit: '101' }, 'limit', 'query');
    expectFieldError(reservationListQuerySchema, { page: 'abc' }, 'page', 'query');
    expectFieldError(reservationListQuerySchema, { status: 'PENDING', extra: '1' }, 'extra', 'query');
  });

  it('verify query and code param are strict', () => {
    expect(run(verifyReservationQuerySchema, {}, 'query')).toEqual({});
    expectFieldError(verifyReservationQuerySchema, { phone: 123 }, 'phone', 'query');
    expectFieldError(reservationCodeParamSchema, '', 'code', 'param', 'code');
    expect(run(reservationCodeParamSchema, 'EO-RES-1000-AB12', 'param', 'code')).toBe('EO-RES-1000-AB12');
  });
});
