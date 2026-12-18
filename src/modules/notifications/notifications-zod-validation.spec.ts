import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { logQuerySchema, testSendSchema, upsertTemplateSchema } from './notifications.validation';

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

describe('notifications zod schemas', () => {
  it('template: valid passes; unknown key, bad channel rejected', () => {
    expect(ok(upsertTemplateSchema, { key: 'welcome', channel: 'EMAIL', body: 'Hi {name}' })).toBeTruthy();
    expect(fieldsOf(upsertTemplateSchema, { key: 'welcome', channel: 'PUSH', body: 'x' })).toContain('channel');
    expect(fieldsOf(upsertTemplateSchema, { key: 'welcome', channel: 'SMS', body: 'x', provider: 'twilio' })).toEqual(['provider']);
  });
  it('test send: variables must be an object, not an array', () => {
    const valid = { templateKey: 'welcome', channel: 'EMAIL', to: 'alex@example.com' };
    expect(ok(testSendSchema, { ...valid, variables: { name: 'Alex' } })).toBeTruthy();
    expect(fieldsOf(testSendSchema, { ...valid, variables: ['Alex'] })).toContain('variables');
  });
  it('log query: unknown key rejected', () => {
    expect(fieldsOf(logQuerySchema, { recipient: 'x@y.z' }, query)).toEqual(['recipient']);
  });
});
