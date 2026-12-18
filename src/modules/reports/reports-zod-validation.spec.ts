import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { rangeQuerySchema } from '../dashboard/dashboard.validation';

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

describe('reports zod schemas (range query)', () => {
  it('valid range passes; unknown key and overlong values rejected', () => {
    expect(ok(rangeQuerySchema, { range: '30d' }, query)).toEqual({ range: '30d' });
    expect(ok(rangeQuerySchema, { from: '2026-12-01', to: '2026-12-17' }, query)).toBeTruthy();
    expect(fieldsOf(rangeQuerySchema, { preset: '30d' }, query)).toEqual(['preset']);
    expect(fieldsOf(rangeQuerySchema, { range: 'x'.repeat(65) }, query)).toContain('range');
    expect(fieldsOf(rangeQuerySchema, { from: 20261201 }, query)).toContain('from');
  });
});
