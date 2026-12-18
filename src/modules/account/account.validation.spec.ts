import { AppError } from '../../common/errors/app-error';
import { createAppValidationPipe } from '../../common/pipes/validation.pipe';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  AccountModifyReservationDto,
  AccountReservationsQueryDto,
} from './account.dto';
import {
  accountCancelSchema,
  accountModifyReservationSchema,
  accountOrdersQuerySchema,
  accountReservationsQuerySchema,
} from './account.validation';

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

describe('account zod schemas', () => {
  it('reservations query: defaults, coercion, skip/take', () => {
    expect(
      new ZodValidationPipe(accountReservationsQuerySchema).transform({}, query),
    ).toMatchObject({ page: 1, limit: 20, scope: 'upcoming', skip: 0, take: 20 });
    expect(
      new ZodValidationPipe(accountReservationsQuerySchema).transform(
        { page: '2', limit: '5', scope: 'past', status: 'NO_SHOW' },
        query,
      ),
    ).toMatchObject({ page: 2, limit: 5, scope: 'past', skip: 5, take: 5 });
  });

  it('queries reject bad scope/status, unknown keys and wrong types', () => {
    expect(fieldsOf(accountReservationsQuerySchema, { scope: 'soon' }, query)).toContain('scope');
    expect(fieldsOf(accountOrdersQuerySchema, { status: 'PENDING' }, query)).toContain('status');
    expect(fieldsOf(accountOrdersQuerySchema, { userId: 'x' }, query)).toEqual(['userId']);
    expect(fieldsOf(accountOrdersQuerySchema, { page: ['2'] }, query)).toContain('page');
    expect(
      new ZodValidationPipe(accountOrdersQuerySchema).transform({}, query),
    ).toMatchObject({ scope: 'all' });
  });

  it('modify: valid passes; partySize must be a JSON number 1-50', () => {
    expect(
      new ZodValidationPipe(accountModifyReservationSchema).transform(
        { date: '2026-12-20', time: '20:00', partySize: 4 },
        body,
      ),
    ).toMatchObject({ partySize: 4 });
    expect(fieldsOf(accountModifyReservationSchema, { partySize: '4' })).toContain('partySize');
    expect(fieldsOf(accountModifyReservationSchema, { partySize: 51 })).toContain('partySize');
    expect(fieldsOf(accountModifyReservationSchema, { partySize: 2.5 })).toContain('partySize');
    expect(fieldsOf(accountModifyReservationSchema, { date: '20/12/2026' })).toContain('date');
    expect(fieldsOf(accountModifyReservationSchema, { time: '25:00' })).toContain('time');
    expect(fieldsOf(accountModifyReservationSchema, { phone: '+12125550123' })).toEqual(['phone']);
  });

  it('cancel: empty and reason pass, unknown key and wrong type rejected', () => {
    expect(new ZodValidationPipe(accountCancelSchema).transform({}, body)).toEqual({});
    expect(
      new ZodValidationPipe(accountCancelSchema).transform({ reason: 'plans changed' }, body),
    ).toEqual({ reason: 'plans changed' });
    expect(fieldsOf(accountCancelSchema, { reason: 42 })).toContain('reason');
    expect(fieldsOf(accountCancelSchema, { refund: true })).toEqual(['refund']);
  });

  it('chain: global class-validator pipe then zod pipe keeps skip/take', async () => {
    // Nest runs global pipes before parameter pipes; simulate that order.
    const globalPipe = createAppValidationPipe();
    const dto = (await globalPipe.transform(
      { page: '2', limit: '5' },
      { type: 'query', metatype: AccountReservationsQueryDto, data: undefined },
    )) as AccountReservationsQueryDto;
    const out = new ZodValidationPipe(accountReservationsQuerySchema).transform(
      dto,
      query,
    ) as AccountReservationsQueryDto;
    expect(out.page).toBe(2);
    expect(out.scope).toBe('upcoming');
    expect(out.skip).toBe(5);
    expect(out.take).toBe(5);

    const bodyDto = (await globalPipe.transform(
      { partySize: 3 },
      { type: 'body', metatype: AccountModifyReservationDto, data: undefined },
    )) as AccountModifyReservationDto;
    expect(
      new ZodValidationPipe(accountModifyReservationSchema).transform(bodyDto, body),
    ).toMatchObject({ partySize: 3 });
  });
});
