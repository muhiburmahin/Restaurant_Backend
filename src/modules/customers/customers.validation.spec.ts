import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  anonymizeCustomerSchema,
  createCustomerSchema,
  customerQuerySchema,
  preferencesSchema,
  updateCustomerSchema,
} from './customers.validation';

const body = { type: 'body' as const, metatype: undefined, data: undefined };
const query = { type: 'query' as const, metatype: undefined, data: undefined };

function fieldsOf(
  schema: ConstructorParameters<typeof ZodValidationPipe>[0],
  input: unknown,
  meta: typeof body | typeof query = body,
): string[] {
  try {
    new ZodValidationPipe(schema).transform(input, meta);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    return ((err as AppError).details as Array<{ field: string }>).map((d) => d.field);
  }
  throw new Error('expected validation to throw');
}

describe('customers zod schemas', () => {
  it('list query: segment/pagination pass, unknown keys and bad page rejected', () => {
    expect(
      new ZodValidationPipe(customerQuerySchema).transform(
        { segment: 'vip', page: '2', limit: '10' },
        query,
      ),
    ).toMatchObject({ segment: 'vip', skip: 10, take: 10 });
    expect(fieldsOf(customerQuerySchema, { role: 'HOST' }, query)).toEqual(['role']);
    expect(fieldsOf(customerQuerySchema, { page: 'first' }, query)).toContain('page');
  });

  it('create: valid passes; missing phone, bad email, unknown key, wrong type rejected', () => {
    expect(
      new ZodValidationPipe(createCustomerSchema).transform(
        { firstName: 'Alex', phone: '+12125550123', email: 'alex@example.com' },
        body,
      ),
    ).toMatchObject({ firstName: 'Alex' });
    expect(fieldsOf(createCustomerSchema, { firstName: 'Alex' })).toContain('phone');
    expect(
      fieldsOf(createCustomerSchema, { firstName: 'Alex', phone: '123', email: 'nope' }),
    ).toContain('email');
    expect(
      fieldsOf(createCustomerSchema, { firstName: 'Alex', phone: '123', consentSms: true }),
    ).toEqual(['consentSms']);
    expect(
      fieldsOf(createCustomerSchema, { firstName: 'Alex', phone: 2125550123 }),
    ).toContain('phone');
  });

  it('update: consent must be a real boolean, tags bounded, unknown keys rejected', () => {
    expect(
      new ZodValidationPipe(updateCustomerSchema).transform(
        { consentSms: false, tags: ['regular'] },
        body,
      ),
    ).toMatchObject({ consentSms: false });
    expect(fieldsOf(updateCustomerSchema, { consentSms: 'true' })).toContain('consentSms');
    expect(fieldsOf(updateCustomerSchema, { tags: 'regular' })).toContain('tags');
    expect(fieldsOf(updateCustomerSchema, { tags: [42] })).toContain('tags.0');
    expect(fieldsOf(updateCustomerSchema, { email: 'a@b.co' })).toEqual(['email']);
  });

  it('anonymize: reason required, unknown keys rejected', () => {
    expect(
      new ZodValidationPipe(anonymizeCustomerSchema).transform(
        { reason: 'customer request' },
        body,
      ),
    ).toEqual({ reason: 'customer request' });
    expect(fieldsOf(anonymizeCustomerSchema, {})).toContain('reason');
    expect(fieldsOf(anonymizeCustomerSchema, { reason: 'x', force: true })).toEqual(['force']);
  });

  it('preferences: dietary tags enum, consent booleans, unknown keys rejected', () => {
    expect(
      new ZodValidationPipe(preferencesSchema).transform(
        { dietaryTags: ['VEGAN'], consentEmail: true },
        body,
      ),
    ).toMatchObject({ dietaryTags: ['VEGAN'] });
    expect(fieldsOf(preferencesSchema, { dietaryTags: ['KETO'] })).toContain('dietaryTags.0');
    expect(fieldsOf(preferencesSchema, { consentSmsTransactional: 'yes' })).toContain(
      'consentSmsTransactional',
    );
    expect(fieldsOf(preferencesSchema, { phone: '+12125550123' })).toEqual(['phone']);
  });
});
