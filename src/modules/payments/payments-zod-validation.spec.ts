import { readFileSync } from 'fs';
import { join } from 'path';
import type { ZodTypeAny } from 'zod';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { ValidationFieldError } from '../../common/errors/validation-details';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  paymentIdParamSchema,
  paymentListQuerySchema,
  refundListQuerySchema,
  refundSchema,
} from './payments.validation';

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

describe('payments Zod validation (round 7)', () => {
  it('accepts a valid refund payload', () => {
    expect(run(refundSchema, { amountCents: 500, reason: 'Guest cancelled' })).toMatchObject({ amountCents: 500 });
    expect(run(refundSchema, { reason: 'Full refund' })).toMatchObject({ reason: 'Full refund' });
  });

  it('rejects unknown keys and invalid refund values', () => {
    expectFieldError(refundSchema, { reason: 'x', currency: 'usd' }, 'currency');
    expectFieldError(refundSchema, { amountCents: 0, reason: 'x' }, 'amountCents');
    expectFieldError(refundSchema, { amountCents: 10.5, reason: 'x' }, 'amountCents');
    expectFieldError(refundSchema, { amountCents: '500', reason: 'x' }, 'amountCents');
    expectFieldError(refundSchema, { amountCents: 500 }, 'reason');
    expectFieldError(refundSchema, { reason: '' }, 'reason');
  });

  it('list queries coerce pagination, add skip/take, reject junk', () => {
    expect(run(paymentListQuerySchema, { page: '2', limit: '10', purpose: 'ORDER' }, 'query')).toMatchObject({
      page: 2, limit: 10, skip: 10, take: 10,
    });
    expectFieldError(paymentListQuerySchema, { purpose: 'TIP' }, 'purpose', 'query');
    expectFieldError(paymentListQuerySchema, { status: 'MAYBE' }, 'status', 'query');
    expect(run(refundListQuerySchema, { minAmountCents: '100' }, 'query')).toMatchObject({ minAmountCents: 100 });
    expectFieldError(refundListQuerySchema, { minAmountCents: '-1' }, 'minAmountCents', 'query');
    expectFieldError(refundListQuerySchema, { extra: '1' }, 'extra', 'query');
  });

  it('id param is bounded', () => {
    expect(run(paymentIdParamSchema, 'pay_123', 'param', 'id')).toBe('pay_123');
    expectFieldError(paymentIdParamSchema, '', 'id', 'param', 'id');
  });

  it('webhook route has no body validation pipe (raw body reaches signature verify)', () => {
    const source = readFileSync(join(__dirname, 'payments.controller.ts'), 'utf8');
    const webhook = source.slice(
      source.indexOf("@Post('payments/stripe/webhook')"),
      source.indexOf("@Get('payments/:id/status')"),
    );
    expect(webhook).toContain('@Req()');
    expect(webhook).toContain('req.rawBody');
    expect(webhook).not.toContain('ZodValidationPipe');
    expect(webhook).not.toContain('@Body');
  });
});
