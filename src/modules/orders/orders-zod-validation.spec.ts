import type { ZodTypeAny } from 'zod';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { ValidationFieldError } from '../../common/errors/validation-details';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  cancelOrderSchema,
  createOrderSchema,
  orderCodeParamSchema,
  orderListQuerySchema,
  orderStatusSchema,
  quoteOrderSchema,
} from './orders.validation';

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

const validQuote = {
  type: 'PICKUP',
  items: [{ menuItemId: 'item_1', quantity: 2, modifierOptionIds: ['opt_1'] }],
};

describe('orders Zod validation (round 7)', () => {
  it('accepts valid quote and create payloads', () => {
    expect(run(quoteOrderSchema, validQuote)).toMatchObject(validQuote);
    expect(
      run(createOrderSchema, {
        ...validQuote,
        type: 'DELIVERY',
        guestName: 'Alex Morgan',
        guestPhone: '+12125550123',
        paymentMethod: 'CARD',
        deliveryAddress: { line1: '128 Grove Street', city: 'New York', postalCode: '10014' },
      }),
    ).toMatchObject({ paymentMethod: 'CARD' });
  });

  it('rejects unknown keys at top level and nested', () => {
    expectFieldError(quoteOrderSchema, { ...validQuote, totalCents: 1 }, 'totalCents');
    expectFieldError(
      quoteOrderSchema,
      { ...validQuote, items: [{ menuItemId: 'i', quantity: 1, priceCents: 1 }] },
      'items.0.priceCents',
    );
    expectFieldError(
      createOrderSchema,
      {
        ...validQuote, guestName: 'A', guestPhone: '+12125550123', paymentMethod: 'CARD',
        deliveryAddress: { line1: 'x', city: 'y', postalCode: '10014', planet: 'Earth' },
      },
      'deliveryAddress.planet',
    );
  });

  it('rejects invalid items/money/enums with dotted field paths', () => {
    expectFieldError(quoteOrderSchema, { ...validQuote, items: [] }, 'items');
    expectFieldError(quoteOrderSchema, { ...validQuote, items: [{ quantity: 1 }] }, 'items.0.menuItemId');
    expectFieldError(quoteOrderSchema, { ...validQuote, items: [{ menuItemId: 'i', quantity: 0 }] }, 'items.0.quantity');
    expectFieldError(quoteOrderSchema, { ...validQuote, items: [{ menuItemId: 'i', quantity: 1.5 }] }, 'items.0.quantity');
    expectFieldError(quoteOrderSchema, { ...validQuote, tipCents: -5 }, 'tipCents');
    expectFieldError(quoteOrderSchema, { ...validQuote, type: 'DINE_IN' }, 'type');
    expectFieldError(quoteOrderSchema, { ...validQuote, scheduledFor: 'tomorrow-ish' }, 'scheduledFor');
  });

  it('create rejects bad payment method/email; cancel requires phone', () => {
    const base = { ...validQuote, guestName: 'A', guestPhone: '+12125550123' };
    expectFieldError(createOrderSchema, { ...base, paymentMethod: 'CASH' }, 'paymentMethod');
    expectFieldError(createOrderSchema, { ...base, paymentMethod: 'CARD', guestEmail: 'nope' }, 'guestEmail');
    expectFieldError(cancelOrderSchema, { reason: 'changed mind' }, 'phone');
  });

  it('status and list query validation', () => {
    expectFieldError(orderStatusSchema, { status: 'COOKING' }, 'status');
    expectFieldError(orderStatusSchema, { status: 'ACCEPTED', prepMinutes: 4 }, 'prepMinutes');
    expect(run(orderListQuerySchema, { page: '2', limit: '10', status: 'NEW' }, 'query')).toMatchObject({
      page: 2, limit: 10, skip: 10, take: 10,
    });
    expectFieldError(orderListQuerySchema, { type: 'DINE_IN' }, 'type', 'query');
    expectFieldError(orderListQuerySchema, { limit: '1000' }, 'limit', 'query');
  });

  it('code param is bounded', () => {
    expect(run(orderCodeParamSchema, 'EO-ORD-1000-AB12', 'param', 'code')).toBe('EO-ORD-1000-AB12');
    expectFieldError(orderCodeParamSchema, '', 'code', 'param', 'code');
  });
});
