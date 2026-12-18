import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { adminCorporateOrderSchema, adminGiftCardQuerySchema, createGiftCardOrderSchema } from './gift-cards.validation';

type Meta = { type: 'body' | 'query'; metatype: undefined; data: string | undefined };
const body: Meta = { type: 'body', metatype: undefined, data: undefined };
const query: Meta = { type: 'query', metatype: undefined, data: undefined };

function fieldsOf(
  schema: ConstructorParameters<typeof ZodValidationPipe>[0],
  input: unknown,
  meta: Meta = body,
): string[] {
  try {
    new ZodValidationPipe(schema).transform(input, meta);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    return ((err as AppError).details as Array<{ field: string }>).map((d) => d.field);
  }
  throw new Error('expected validation to throw');
}
function ok(
  schema: ConstructorParameters<typeof ZodValidationPipe>[0],
  input: unknown,
  meta: Meta = body,
): Record<string, unknown> {
  return new ZodValidationPipe(schema).transform(input, meta) as Record<string, unknown>;
}

describe('gift-cards zod schemas', () => {
  const valid = { amountCents: 5000, senderName: 'Alex', buyerEmail: 'alex@example.com' };
  it('order: defaults applied; unknown key, amount bounds, bad enum rejected', () => {
    expect(ok(createGiftCardOrderSchema, valid)).toMatchObject({ quantity: 1, deliveryMethod: 'EMAIL_NOW' });
    expect(fieldsOf(createGiftCardOrderSchema, { ...valid, discountCents: 1 })).toEqual(['discountCents']);
    expect(fieldsOf(createGiftCardOrderSchema, { ...valid, amountCents: 0 })).toContain('amountCents');
    expect(fieldsOf(createGiftCardOrderSchema, { ...valid, amountCents: 50.5 })).toContain('amountCents');
    expect(fieldsOf(createGiftCardOrderSchema, { ...valid, deliveryMethod: 'PIGEON' })).toContain('deliveryMethod');
  });
  it('corporate order: nested recipient unknown keys rejected', () => {
    const corp = { amountPerCardCents: 2500, companyName: 'Acme', buyerEmail: 'a@acme.example', reason: 'gifts' };
    expect(ok(adminCorporateOrderSchema, { ...corp, recipients: [{ name: 'Sam', email: 'x@acme.example' }] })).toBeTruthy();
    expect(fieldsOf(adminCorporateOrderSchema, { ...corp, recipients: [{ name: 'Sam', email: 'x@acme.example', amountCents: 1 }] }))
      .toContain('recipients.0.amountCents');
    expect(fieldsOf(adminCorporateOrderSchema, { ...corp, recipients: [{ name: 'Sam', email: 'nope' }] }))
      .toContain('recipients.0.email');
  });
  it('admin list query: unknown key rejected', () => {
    expect(fieldsOf(adminGiftCardQuerySchema, { buyerEmail: 'x@y.z' }, query)).toEqual(['buyerEmail']);
  });
});
