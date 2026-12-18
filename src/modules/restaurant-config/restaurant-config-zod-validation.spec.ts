import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { availabilityDataQuerySchema, createSettingSchema, plainListQuerySchema, upsertHoursSchema } from './restaurant-config.validation';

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

describe('restaurant-config zod schemas', () => {
  it('setting: value key required (any JSON), unknown key + bad key rejected', () => {
    expect(ok(createSettingSchema, { key: 'reservations.policy', group: 'reservations', label: 'Policy', value: { a: 1 } })).toBeTruthy();
    expect(ok(createSettingSchema, { key: 'a.b', group: 'g', label: 'l', value: null })).toBeTruthy();
    expect(fieldsOf(createSettingSchema, { key: 'a.b', group: 'g', label: 'l' })).toContain('value');
    expect(fieldsOf(createSettingSchema, { key: 'Bad Key', group: 'g', label: 'l', value: 1 })).toContain('key');
    expect(fieldsOf(createSettingSchema, { key: 'a.b', group: 'g', label: 'l', value: 1, isSystem: true })).toEqual(['isSystem']);
  });
  it('hours: nested day unknown keys, dayOfWeek and time format rejected', () => {
    expect(ok(upsertHoursSchema, { days: [{ dayOfWeek: 1, venueOpen: '17:00', venueClose: '23:00' }] })).toBeTruthy();
    expect(fieldsOf(upsertHoursSchema, { days: [{ dayOfWeek: 7 }] })).toContain('days.0.dayOfWeek');
    expect(fieldsOf(upsertHoursSchema, { days: [{ dayOfWeek: 1, venueOpen: '5pm' }] })).toContain('days.0.venueOpen');
    expect(fieldsOf(upsertHoursSchema, { days: [{ dayOfWeek: 1, note: 'x' }] })).toContain('days.0.note');
  });
  it('queries: partySize integer string accepted, junk + unknown keys rejected', () => {
    expect(ok(availabilityDataQuerySchema, { partySize: '4' }, query)).toMatchObject({ partySize: 4 });
    expect(fieldsOf(availabilityDataQuerySchema, { partySize: 'four' }, query)).toContain('partySize');
    expect(fieldsOf(plainListQuerySchema, { locationId: 'x' }, query)).toEqual(['locationId']);
  });
});
