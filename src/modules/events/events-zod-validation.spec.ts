import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { bookEventSchema, eventQuerySchema, updateEventSchema } from './events.validation';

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

describe('events zod schemas', () => {
  const valid = { guestName: 'Alex', guestEmail: 'alex@example.com', guestPhone: '+12125550123', quantity: 2 };
  it('book: valid passes; unknown key, bad email, quantity bounds rejected', () => {
    expect(ok(bookEventSchema, valid)).toMatchObject({ quantity: 2 });
    expect(fieldsOf(bookEventSchema, { ...valid, priceCents: 1 })).toEqual(['priceCents']);
    expect(fieldsOf(bookEventSchema, { ...valid, guestEmail: 'nope' })).toContain('guestEmail');
    expect(fieldsOf(bookEventSchema, { ...valid, quantity: 21 })).toContain('quantity');
    expect(fieldsOf(bookEventSchema, { ...valid, joinWaitlist: 'yes' })).toContain('joinWaitlist');
  });
  it('update (partial): empty passes, unknown/wrong-typed fields rejected', () => {
    expect(ok(updateEventSchema, {})).toEqual({});
    expect(fieldsOf(updateEventSchema, { capacity: 'many' })).toContain('capacity');
    expect(fieldsOf(updateEventSchema, { status: 'OPEN' })).toContain('status');
  });
  it('list query: unknown key rejected', () => {
    expect(ok(eventQuerySchema, { category: 'MUSIC' }, query)).toMatchObject({ skip: 0, take: 20 });
    expect(fieldsOf(eventQuerySchema, { venue: 'x' }, query)).toEqual(['venue']);
  });
});
