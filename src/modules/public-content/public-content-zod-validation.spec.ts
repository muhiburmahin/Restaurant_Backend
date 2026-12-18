import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { contactSchema, createContentBlockSchema, galleryQuerySchema, newsletterTokenQuerySchema } from './public-content.validation';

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

describe('public-content zod schemas', () => {
  it('contact: valid passes; unknown key, short message, bad topic rejected', () => {
    const valid = { name: 'Alex', email: 'alex@example.com', message: 'Hello, I have a question.' };
    expect(ok(contactSchema, valid)).toMatchObject({ name: 'Alex' });
    expect(fieldsOf(contactSchema, { ...valid, isSpam: false })).toEqual(['isSpam']);
    expect(fieldsOf(contactSchema, { ...valid, message: 'hi' })).toContain('message');
    expect(fieldsOf(contactSchema, { ...valid, topic: 'SALES' })).toContain('topic');
  });
  it('content block: free-form data allowed, unknown top-level key rejected', () => {
    expect(ok(createContentBlockSchema, { pageKey: 'HOME', blockKey: 'hero', data: { any: ['shape'] } })).toBeTruthy();
    expect(fieldsOf(createContentBlockSchema, { pageKey: 'HOME', blockKey: 'hero', html: '<b>x</b>' })).toEqual(['html']);
    expect(fieldsOf(createContentBlockSchema, { pageKey: 'HOME', blockKey: 'Bad Key' })).toContain('blockKey');
  });
  it('gallery query + newsletter token query', () => {
    expect(ok(galleryQuerySchema, { category: 'FOOD' }, query)).toMatchObject({ skip: 0 });
    expect(fieldsOf(galleryQuerySchema, { category: 'PETS' }, query)).toContain('category');
    expect(ok(newsletterTokenQuerySchema, 'abc.def', { ...query, data: 'token' })).toBe('abc.def');
    expect(fieldsOf(newsletterTokenQuerySchema, '', { ...query, data: 'token' })).toContain('token');
    expect(fieldsOf(newsletterTokenQuerySchema, undefined, { ...query, data: 'token' })).toContain('token');
  });
});
