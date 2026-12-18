import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { createSuiteSchema, enquiryQuerySchema, estimateSchema } from './enquiries.validation';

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

describe('enquiries zod schemas', () => {
  it('estimate: valid passes; unknown key, bad enum, guests bounds rejected', () => {
    expect(ok(estimateSchema, { type: 'PRIVATE_DINING', guests: 12, addOnSlugs: ['wine'] }))
      .toMatchObject({ guests: 12 });
    expect(fieldsOf(estimateSchema, { type: 'PRIVATE_DINING', guests: 12, discount: 5 })).toEqual(['discount']);
    expect(fieldsOf(estimateSchema, { type: 'WEDDING', guests: 12 })).toContain('type');
    expect(fieldsOf(estimateSchema, { type: 'CATERING', guests: 0 })).toContain('guests');
    expect(fieldsOf(estimateSchema, { type: 'CATERING', guests: '12' })).toContain('guests');
    expect(fieldsOf(estimateSchema, { type: 'CATERING', guests: 2, addOnSlugs: [42] })).toContain('addOnSlugs.0');
  });
  it('catalogue suite: slug pattern enforced, unknown key rejected', () => {
    expect(fieldsOf(createSuiteSchema, { slug: 'Bad Slug!', name: 'Suite', seatedCapacity: 10, standingCapacity: 20 })).toContain('slug');
    expect(fieldsOf(createSuiteSchema, { name: 'Suite', seatedCapacity: 10, standingCapacity: 20, price: 1 })).toEqual(['price']);
  });
  it('list query: pagination defaults + skip/take, unknown filter rejected', () => {
    expect(ok(enquiryQuerySchema, { status: 'NEW', page: '2', limit: '10' }, query))
      .toMatchObject({ status: 'NEW', skip: 10, take: 10 });
    expect(fieldsOf(enquiryQuerySchema, { guestName: 'x' }, query)).toEqual(['guestName']);
    expect(fieldsOf(enquiryQuerySchema, { limit: '101' }, query)).toContain('limit');
  });
});
