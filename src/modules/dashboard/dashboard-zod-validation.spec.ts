import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { checklistToggleSchema, phaseQuerySchema, rangeQuerySchema, roiSchema } from './dashboard.validation';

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

describe('dashboard zod schemas', () => {
  it('roi: defaults applied; unknown key, negative and fractional cents rejected', () => {
    const valid = { marketplaceOrdersPerMonth: 100, avgOrderValueCents: 5000, shiftPercent: 20 };
    expect(ok(roiSchema, valid)).toMatchObject({ commissionPercent: 25, cardFeePercent: 2.9 });
    expect(fieldsOf(roiSchema, { ...valid, revenueCents: 1 })).toEqual(['revenueCents']);
    expect(fieldsOf(roiSchema, { ...valid, avgOrderValueCents: -1 })).toContain('avgOrderValueCents');
    expect(fieldsOf(roiSchema, { ...valid, avgOrderValueCents: 10.5 })).toContain('avgOrderValueCents');
    expect(fieldsOf(roiSchema, { ...valid, shiftPercent: '20' })).toContain('shiftPercent');
  });
  it('range + phase queries and checklist toggle', () => {
    expect(fieldsOf(rangeQuerySchema, { preset: '7d' }, query)).toEqual(['preset']);
    expect(ok(phaseQuerySchema, undefined, { ...query, data: 'phase' })).toBeUndefined();
    expect(fieldsOf(phaseQuerySchema, 'x'.repeat(65), { ...query, data: 'phase' })).toContain('phase');
    expect(ok(checklistToggleSchema, { done: false })).toEqual({ done: false });
    expect(fieldsOf(checklistToggleSchema, { done: 'false' })).toContain('done');
    expect(fieldsOf(checklistToggleSchema, { label: 'x' })).toEqual(['label']);
  });
});
