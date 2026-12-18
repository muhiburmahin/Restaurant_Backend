import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { adminRoleQuerySchema, applicationQuerySchema, applySchema, upsertRoleSchema } from './careers.validation';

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

describe('careers zod schemas', () => {
  it('apply: valid passes; unknown key, bad email, availability bounds rejected', () => {
    const valid = { fullName: 'Alex', email: 'alex@example.com', phone: '+12125550123', consent: true };
    expect(ok(applySchema, valid)).toMatchObject({ consent: true });
    expect(fieldsOf(applySchema, { ...valid, hired: true })).toEqual(['hired']);
    expect(fieldsOf(applySchema, { ...valid, email: 'nope' })).toContain('email');
    expect(fieldsOf(applySchema, { ...valid, availability: Array(15).fill('Mon') })).toContain('availability');
    expect(fieldsOf(applySchema, { ...valid, yearsExperience: 71 })).toContain('yearsExperience');
  });
  it('role: department/type enums enforced', () => {
    expect(ok(upsertRoleSchema, { title: 'Chef', department: 'KITCHEN', type: 'FULL_TIME' })).toBeTruthy();
    expect(fieldsOf(upsertRoleSchema, { title: 'Chef', department: 'SALES', type: 'FULL_TIME' })).toContain('department');
  });
  it('admin roles query: inherits pagination + department filter', () => {
    expect(ok(adminRoleQuerySchema, { department: 'KITCHEN', isOpen: 'true', page: '2', limit: '5' }, query))
      .toMatchObject({ department: 'KITCHEN', skip: 5, take: 5 });
    expect(fieldsOf(adminRoleQuerySchema, { title: 'Chef' }, query)).toEqual(['title']);
  });
  it('applications query: unknown key rejected', () => {
    expect(fieldsOf(applicationQuerySchema, { email: 'x@y.z' }, query)).toEqual(['email']);
  });
});
