import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { createExportSchema, exportQuerySchema } from './exports.validation';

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

describe('exports zod schemas', () => {
  it('create: format defaults to CSV; unknown key, bad type/format rejected', () => {
    expect(ok(createExportSchema, { type: 'orders' })).toMatchObject({ format: 'CSV' });
    expect(fieldsOf(createExportSchema, { type: 'orders', emailTo: 'x@y.z' })).toEqual(['emailTo']);
    expect(fieldsOf(createExportSchema, { type: 'staff' })).toContain('type');
    expect(fieldsOf(createExportSchema, { type: 'orders', format: 'XLSX' })).toContain('format');
    expect(fieldsOf(createExportSchema, { type: 'orders', filters: [] })).toContain('filters');
  });
  it('list query: unknown key rejected, pagination bounded', () => {
    expect(ok(exportQuerySchema, { type: 'orders', limit: '5' }, query)).toMatchObject({ take: 5 });
    expect(fieldsOf(exportQuerySchema, { format: 'CSV' }, query)).toEqual(['format']);
    expect(fieldsOf(exportQuerySchema, { page: '0' }, query)).toContain('page');
  });
});
