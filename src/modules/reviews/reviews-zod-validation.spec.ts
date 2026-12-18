import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { createReviewSchema, moderateSchema, reviewQuerySchema } from './reviews.validation';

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

describe('reviews zod schemas', () => {
  const valid = { authorName: 'Alex', rating: 5, body: 'Great dinner.' };
  it('create: valid passes; unknown key, rating bounds, tag types rejected', () => {
    expect(ok(createReviewSchema, valid)).toMatchObject({ rating: 5 });
    expect(fieldsOf(createReviewSchema, { ...valid, isPublished: true })).toEqual(['isPublished']);
    expect(fieldsOf(createReviewSchema, { ...valid, rating: 6 })).toContain('rating');
    expect(fieldsOf(createReviewSchema, { ...valid, rating: '5' })).toContain('rating');
    expect(fieldsOf(createReviewSchema, { ...valid, dishTags: [42] })).toContain('dishTags.0');
  });
  it('moderate: action enum enforced', () => {
    expect(ok(moderateSchema, { action: 'approve' })).toEqual({ action: 'approve' });
    expect(fieldsOf(moderateSchema, { action: 'delete' })).toContain('action');
  });
  it('list query: unknown key rejected', () => {
    expect(fieldsOf(reviewQuerySchema, { authorName: 'Alex' }, query)).toEqual(['authorName']);
  });
});
