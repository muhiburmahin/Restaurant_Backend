import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { auditLogQuerySchema } from './audit-logs.validation';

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

describe('audit-logs zod schemas', () => {
  it('list query: filters + pagination pass, unknown keys and bad page rejected', () => {
    expect(ok(auditLogQuerySchema, { entityType: 'Order', page: '3', limit: '10' }, query))
      .toMatchObject({ entityType: 'Order', skip: 20, take: 10 });
    expect(fieldsOf(auditLogQuerySchema, { actorEmail: 'x@y.z' }, query)).toEqual(['actorEmail']);
    expect(fieldsOf(auditLogQuerySchema, { page: 'first' }, query)).toContain('page');
    expect(fieldsOf(auditLogQuerySchema, { limit: '1000' }, query)).toContain('limit');
    expect(fieldsOf(auditLogQuerySchema, { from: 'x'.repeat(65) }, query)).toContain('from');
  });
});
