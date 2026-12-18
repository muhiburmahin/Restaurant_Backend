import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { adjustLoyaltySchema, loyaltyConfigSchema, membersQuerySchema } from './loyalty.validation';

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

describe('loyalty zod schemas', () => {
  it('adjust: valid passes; unknown key, fractional points rejected', () => {
    expect(ok(adjustLoyaltySchema, { deltaPoints: -50, reason: 'correction' })).toMatchObject({ deltaPoints: -50 });
    expect(fieldsOf(adjustLoyaltySchema, { deltaPoints: 1, reason: 'x', userId: 'u1' })).toEqual(['userId']);
    expect(fieldsOf(adjustLoyaltySchema, { deltaPoints: 1.5, reason: 'x' })).toContain('deltaPoints');
    expect(fieldsOf(adjustLoyaltySchema, { deltaPoints: 2000000, reason: 'x' })).toContain('deltaPoints');
  });
  it('config: nested tier unknown keys and bounds rejected', () => {
    expect(ok(loyaltyConfigSchema, { tiers: [{ name: 'VIP', minLifetimePoints: 5000 }] })).toBeTruthy();
    expect(fieldsOf(loyaltyConfigSchema, { tiers: [{ name: 'VIP', minLifetimePoints: 1, discount: 5 }] }))
      .toContain('tiers.0.discount');
    expect(fieldsOf(loyaltyConfigSchema, { earnPointsPerDollar: 101 })).toContain('earnPointsPerDollar');
  });
  it('members query: unknown key rejected', () => {
    expect(fieldsOf(membersQuerySchema, { email: 'x@y.z' }, query)).toEqual(['email']);
  });
});
