import { AppError, ErrorCodes } from '../errors/app-error';
import { toErrorEnvelope } from '../filters/all-exceptions.filter';
import {
  idParamSchema,
  listQuerySchema,
  moneyCentsSchema,
  optionalPhoneSchema,
  paginationQuerySchema,
  queryBooleanSchema,
  strictObject,
  trimmedString,
} from './zod-helpers';
import { ZodValidationPipe } from './zod-validation.pipe';

const body = { type: 'body' as const, metatype: undefined, data: undefined };
const query = { type: 'query' as const, metatype: undefined, data: undefined };
const param = { type: 'param' as const, metatype: String, data: 'id' };

function detailsOf(fn: () => unknown): Array<{ field: string; messages: string[] }> {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe(ErrorCodes.VALIDATION_ERROR);
    expect(appErr.getStatus()).toBe(400);
    return appErr.details as Array<{ field: string; messages: string[] }>;
  }
  throw new Error('expected validation to throw');
}

describe('ZodValidationPipe', () => {
  const schema = strictObject({
    name: trimmedString('name', { min: 1, max: 80 }),
    tags: strictObject({ label: trimmedString('label', { max: 10 }) }).optional(),
  });
  const pipe = new ZodValidationPipe(schema);

  it('passes valid input and applies transforms', () => {
    expect(pipe.transform({ name: '  Alex ' }, body)).toEqual({ name: 'Alex' });
  });

  it('rejects unknown keys with a field-level detail per key', () => {
    const details = detailsOf(() =>
      pipe.transform({ name: 'Alex', isAdmin: true }, body),
    );
    expect(details).toEqual([
      { field: 'isAdmin', messages: ['isAdmin is not a recognized field'] },
    ]);
  });

  it('rejects wrong types and missing fields by name', () => {
    expect(detailsOf(() => pipe.transform({ name: 42 }, body))).toEqual([
      { field: 'name', messages: ['name must be a string'] },
    ]);
    expect(detailsOf(() => pipe.transform({}, body))).toEqual([
      { field: 'name', messages: ['name is required'] },
    ]);
    expect(detailsOf(() => pipe.transform(undefined, body))).toEqual([
      { field: 'name', messages: ['name is required'] },
    ]);
  });

  it('rejects non-object bodies under the body field', () => {
    const details = detailsOf(() => pipe.transform(['x'], body));
    expect(details[0]?.field).toBe('body');
  });

  it('never leaks raw Zod defaults for shape mismatches (round 29C)', () => {
    // Was: "Expected object, received array" / "...received string".
    expect(detailsOf(() => pipe.transform(['x'], body))).toEqual([
      { field: 'body', messages: ['body must be an object'] },
    ]);
    expect(detailsOf(() => pipe.transform('hi', body))).toEqual([
      { field: 'body', messages: ['body must be an object'] },
    ]);
    expect(
      detailsOf(() => pipe.transform({ name: 'Alex', tags: 'x' }, body)),
    ).toEqual([{ field: 'tags', messages: ['tags must be an object'] }]);
    // Forbidden keys read like unknown keys, not class-validator jargon.
    expect(
      detailsOf(() =>
        pipe.transform(JSON.parse('{"name":"Alex","__proto__":{}}'), body),
      ),
    ).toEqual([
      { field: 'body', messages: ['__proto__ is not a recognized field'] },
    ]);
  });

  it('uses dotted paths for nested fields', () => {
    const details = detailsOf(() =>
      pipe.transform({ name: 'Alex', tags: { label: 1 } }, body),
    );
    expect(details[0]?.field).toBe('tags.label');
  });

  it('produces the existing error envelope shape', () => {
    let caught: unknown;
    try {
      pipe.transform({ name: 'Alex', nope: 1 }, body);
    } catch (err) {
      caught = err;
    }
    expect(toErrorEnvelope(caught, 'req-7')).toEqual({
      success: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      errorCode: 'VALIDATION_ERROR',
      message: 'Validation failed. Check the highlighted fields.',
      details: [{ field: 'nope', messages: ['nope is not a recognized field'] }],
      requestId: 'req-7',
      path: 'unknown',
      timestamp: expect.any(String),
    });
  });
});

describe('pagination/list query helpers', () => {
  const pipe = new ZodValidationPipe(paginationQuerySchema);

  it('defaults page/limit and derives skip/take', () => {
    expect(pipe.transform({}, query)).toEqual({
      page: 1,
      limit: 20,
      skip: 0,
      take: 20,
    });
  });

  it('coerces integer query strings explicitly', () => {
    expect(pipe.transform({ page: '3', limit: '50' }, query)).toEqual({
      page: 3,
      limit: 50,
      skip: 100,
      take: 50,
    });
    // The number form the global class-validator pipe produces.
    expect(pipe.transform({ page: 2, limit: 10 }, query)).toMatchObject({
      skip: 10,
      take: 10,
    });
  });

  it('rejects booleans, arrays, floats, blanks and out-of-range values', () => {
    for (const bad of [true, ['5'], '2.5', '', 'abc', 0, -1, 10_001]) {
      const details = detailsOf(() => pipe.transform({ page: bad }, query));
      expect(details[0]?.field).toBe('page');
    }
    expect(detailsOf(() => pipe.transform({ limit: '101' }, query))[0]?.field).toBe(
      'limit',
    );
  });

  it('list query keeps sort/search and rejects unknown keys', () => {
    const listPipe = new ZodValidationPipe(listQuerySchema({}));
    expect(listPipe.transform({ search: 'salmon' }, query)).toMatchObject({
      search: 'salmon',
      page: 1,
    });
    expect(
      detailsOf(() => listPipe.transform({ debug: '1' }, query)),
    ).toEqual([{ field: 'debug', messages: ['debug is not a recognized field'] }]);
  });

  it('query boolean accepts only true/false', () => {
    const boolPipe = new ZodValidationPipe(
      strictObject({ active: queryBooleanSchema('active') }),
    );
    expect(boolPipe.transform({ active: 'true' }, query)).toEqual({ active: true });
    expect(boolPipe.transform({ active: 'false' }, query)).toEqual({ active: false });
    for (const bad of ['1', 'yes', 'TRUE', 1]) {
      expect(detailsOf(() => boolPipe.transform({ active: bad }, query))[0]?.field).toBe(
        'active',
      );
    }
  });
});

describe('id param, money and phone helpers', () => {
  it('id param accepts cuid and seed-style ids, rejects malformed ids', () => {
    const pipe = new ZodValidationPipe(idParamSchema);
    expect(pipe.transform('clx1a2b3c4d5e6f7g8h9i0j1k', param)).toBe(
      'clx1a2b3c4d5e6f7g8h9i0j1k',
    );
    expect(pipe.transform('seed-reservation-policy', param)).toBe(
      'seed-reservation-policy',
    );
    for (const bad of ['', 'has space', 'a/b', 'x'.repeat(129), 42]) {
      expect(detailsOf(() => pipe.transform(bad, param))[0]?.field).toBe('id');
    }
  });

  it('money cents requires whole non-negative JSON numbers', () => {
    const pipe = new ZodValidationPipe(
      strictObject({ amountCents: moneyCentsSchema('amountCents') }),
    );
    expect(pipe.transform({ amountCents: 0 }, body)).toEqual({ amountCents: 0 });
    expect(pipe.transform({ amountCents: 1299 }, body)).toEqual({
      amountCents: 1299,
    });
    for (const bad of ['1299', 12.99, -1, true, null]) {
      expect(
        detailsOf(() => pipe.transform({ amountCents: bad }, body))[0]?.field,
      ).toBe('amountCents');
    }
  });

  it('optional phone normalizes like the DTO and rejects junk', () => {
    const pipe = new ZodValidationPipe(strictObject({ phone: optionalPhoneSchema() }));
    expect(pipe.transform({ phone: '+1 (212) 555-0123' }, body)).toEqual({
      phone: '+12125550123',
    });
    expect(pipe.transform({ phone: '  ' }, body)).toEqual({ phone: undefined });
    expect(pipe.transform({ phone: null }, body)).toEqual({ phone: null });
    expect(pipe.transform({}, body)).toEqual({});
    for (const bad of ['123', 'call-me', 2125550123]) {
      expect(detailsOf(() => pipe.transform({ phone: bad }, body))[0]?.field).toBe(
        'phone',
      );
    }
  });
});
