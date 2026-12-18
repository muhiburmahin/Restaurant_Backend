import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { plainListQuerySchema, uploadMediaSchema } from './media.validation';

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

describe('media zod schemas', () => {
  it('upload metadata: altText/credit only, unknown keys and overlong rejected', () => {
    expect(ok(uploadMediaSchema, { altText: 'Dining room', credit: 'Alex' })).toMatchObject({ credit: 'Alex' });
    expect(ok(uploadMediaSchema, {})).toEqual({});
    // The file itself is validated by the interceptor/service, never the body.
    expect(fieldsOf(uploadMediaSchema, { file: 'x.png' })).toEqual(['file']);
    expect(fieldsOf(uploadMediaSchema, { altText: 'x'.repeat(301) })).toContain('altText');
    expect(fieldsOf(uploadMediaSchema, { credit: 42 })).toContain('credit');
  });
  it('list query: unknown key rejected', () => {
    expect(ok(plainListQuerySchema, { search: 'room' }, query)).toMatchObject({ skip: 0, take: 20 });
    expect(fieldsOf(plainListQuerySchema, { mimeType: 'image/png' }, query)).toEqual(['mimeType']);
  });
});
