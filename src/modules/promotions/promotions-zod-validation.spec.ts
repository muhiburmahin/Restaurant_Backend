import type { ZodTypeAny } from 'zod';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { ValidationFieldError } from '../../common/errors/validation-details';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  createPromoSchema,
  promotionIdParamSchema,
  promotionListQuerySchema,
  updatePromoSchema,
  validatePromoSchema,
} from './promotions.validation';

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

describe('promotions Zod validation (round 7)', () => {
  it('accepts valid validate/create payloads (incl. null clears)', () => {
    expect(run(validatePromoSchema, { code: 'EMBER10', subtotalCents: 8500 })).toMatchObject({ subtotalCents: 8500 });
    expect(
      run(createPromoSchema, { code: 'EMBER10', type: 'PERCENT', percentOff: 10, usageLimit: null, endsAt: null }),
    ).toMatchObject({ code: 'EMBER10', usageLimit: null });
    expect(run(updatePromoSchema, {})).toEqual({});
  });

  it('rejects unknown keys and invalid values', () => {
    expectFieldError(validatePromoSchema, { code: 'X', subtotalCents: 1, userId: 'u' }, 'userId');
    expectFieldError(validatePromoSchema, { code: '', subtotalCents: 1 }, 'code');
    expectFieldError(validatePromoSchema, { code: 'X', subtotalCents: -1 }, 'subtotalCents');
    expectFieldError(validatePromoSchema, { code: 'X', subtotalCents: 1.5 }, 'subtotalCents');
    expectFieldError(validatePromoSchema, { code: 'X', subtotalCents: 1, orderType: 'DINE_IN' }, 'orderType');
    expectFieldError(createPromoSchema, { code: 'ab', type: 'PERCENT' }, 'code');
    expectFieldError(createPromoSchema, { code: 'HAS SPACE', type: 'PERCENT' }, 'code');
    expectFieldError(createPromoSchema, { code: 'EMBER10', type: 'BOGO' }, 'type');
    expectFieldError(createPromoSchema, { code: 'EMBER10', type: 'PERCENT', percentOff: 101 }, 'percentOff');
    expectFieldError(updatePromoSchema, { isActive: 'yes' }, 'isActive');
    expectFieldError(updatePromoSchema, { minSubtotalCents: null }, 'minSubtotalCents');
  });

  it('list query coerces pagination, adds skip/take, rejects junk', () => {
    expect(run(promotionListQuerySchema, { page: '2', limit: '10' }, 'query')).toMatchObject({
      page: 2, limit: 10, skip: 10, take: 10,
    });
    expectFieldError(promotionListQuerySchema, { page: '0' }, 'page', 'query');
    expectFieldError(promotionListQuerySchema, { type: 'PERCENT' }, 'type', 'query');
  });

  it('id param is bounded', () => {
    expectFieldError(promotionIdParamSchema, '', 'id', 'param', 'id');
    expect(run(promotionIdParamSchema, 'promo_1', 'param', 'id')).toBe('promo_1');
  });
});
