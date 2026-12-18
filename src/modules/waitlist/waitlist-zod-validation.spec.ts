import type { ZodTypeAny } from 'zod';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { ValidationFieldError } from '../../common/errors/validation-details';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  joinWaitlistSchema,
  waitlistActionSchema,
  waitlistCodeParamSchema,
  waitlistGuestActionSchema,
  waitlistListQuerySchema,
  waitlistLookupQuerySchema,
} from './waitlist.validation';

function run(schema: ZodTypeAny, value: unknown, type: 'body' | 'query' | 'param' = 'body', data?: string) {
  return new ZodValidationPipe(schema).transform(value, { type, data });
}

function expectFieldError(schema: ZodTypeAny, value: unknown, field: string, type: 'body' | 'query' | 'param' = 'body', data?: string) {
  try {
    run(schema, value, type, data);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe(ErrorCodes.VALIDATION_ERROR);
    expect(appErr.getStatus()).toBe(400);
    const details = appErr.details as ValidationFieldError[];
    expect(details.map((d) => d.field)).toContain(field);
    return;
  }
  throw new Error(`expected validation error for field ${field}`);
}

const validJoin = { guestName: 'Alex Morgan', guestPhone: '+12125550123', partySize: 2 };

describe('waitlist Zod validation (round 7)', () => {
  it('accepts a valid join payload', () => {
    expect(run(joinWaitlistSchema, validJoin)).toMatchObject(validJoin);
  });

  it('rejects unknown keys and invalid values', () => {
    expectFieldError(joinWaitlistSchema, { ...validJoin, priority: 1 }, 'priority');
    expectFieldError(joinWaitlistSchema, { ...validJoin, partySize: 51 }, 'partySize');
    expectFieldError(joinWaitlistSchema, { ...validJoin, partySize: '2' }, 'partySize');
    expectFieldError(joinWaitlistSchema, { ...validJoin, preferredWindow: '21-22' }, 'preferredWindow');
    expectFieldError(joinWaitlistSchema, { ...validJoin, smsConsent: 'yes' }, 'smsConsent');
    expectFieldError(joinWaitlistSchema, {}, 'guestName');
  });

  it('guest action requires phone and nothing else', () => {
    expect(run(waitlistGuestActionSchema, { phone: '+12125550123' })).toEqual({ phone: '+12125550123' });
    expectFieldError(waitlistGuestActionSchema, {}, 'phone');
    expectFieldError(waitlistGuestActionSchema, { phone: '+12125550123', code: 'x' }, 'code');
  });

  it('admin action is all-optional but strict and typed', () => {
    expect(run(waitlistActionSchema, {})).toEqual({});
    expect(run(waitlistActionSchema, undefined)).toEqual({});
    expectFieldError(waitlistActionSchema, { tableId: 42 }, 'tableId');
    expectFieldError(waitlistActionSchema, { force: true }, 'force');
  });

  it('list query coerces pagination, adds skip/take, rejects junk', () => {
    expect(run(waitlistListQuerySchema, { page: '3', limit: '5', status: 'WAITING' }, 'query')).toMatchObject({
      page: 3, limit: 5, skip: 10, take: 5, status: 'WAITING',
    });
    expectFieldError(waitlistListQuerySchema, { status: 'SLEEPING' }, 'status', 'query');
    expectFieldError(waitlistListQuerySchema, { limit: '0' }, 'limit', 'query');
    expectFieldError(waitlistListQuerySchema, { nope: '1' }, 'nope', 'query');
  });

  it('lookup query and code param are strict', () => {
    expect(run(waitlistLookupQuerySchema, {}, 'query')).toEqual({});
    expectFieldError(waitlistLookupQuerySchema, { phone: '+12125550123', debug: '1' }, 'debug', 'query');
    expectFieldError(waitlistCodeParamSchema, 'x'.repeat(129), 'code', 'param', 'code');
  });
});
