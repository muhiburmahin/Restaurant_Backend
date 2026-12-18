import { z } from 'zod';
import { MAX_PAGE, MAX_PAGE_SIZE } from '../dto/pagination.dto';

/**
 * Round-7 shared Zod building blocks. Module schemas
 * (src/modules/*\/*.validation.ts) compose these so every route enforces
 * the same shapes the class-validator DTOs declare.
 *
 * Rules:
 * - Objects are strict (strictObject): unknown keys are rejected.
 * - No z.coerce anywhere: it turns `true`/`''`/`null`/`[]` into
 *   numbers/booleans. Coercion happens only in the explicit query
 *   helpers below, where values genuinely arrive as strings.
 * - Optional body fields are .nullable().optional() to mirror
 *   class-validator's @IsOptional(), which skips both null and
 *   undefined (frontends clear fields by sending null). The parsed
 *   value passes null through, exactly as the DTO layer does today.
 * - Messages name the field, matching the DTO messages, so the
 *   [{ field, messages[] }] envelope reads the same from either layer.
 */


/**
 * Round-30B bound-message formatting (message text only; the bound
 * values themselves never change). Money fields (*Cents, integer
 * cents on the wire) render in dollars with thousands commas and
 * two decimals, matching the formatCents style: 1000000 ->
 * "$10,000.00", -100000 -> "$-1,000.00". Every other numeric bound
 * gets thousands commas at >= 1000: 10000 -> "10,000". Units stay
 * in the field name (percentMilli, waitlistHoldMinutes, maxSeats);
 * milli-percent callers keep their "(100%)" suffix.
 */
export function formatBoundValue(field: string, value: number): string {
  if (field.endsWith('Cents')) {
    const dollars = (Math.abs(value) / 100).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return value < 0 ? `$-${dollars}` : `$${dollars}`;
  }
  return value.toLocaleString('en-US');
}

/** Character-count bound: thousands commas at >= 1000. */
export function formatCharBound(value: number): string {
  return value.toLocaleString('en-US');
}

export function strictObject<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).strict();
}

interface StringOpts {
  min?: number;
  max?: number;
  minMessage?: string;
  maxMessage?: string;
}

function stringBase(field: string, trim: boolean, opts: StringOpts) {
  let schema = z.string({
    required_error: `${field} is required`,
    invalid_type_error: `${field} must be a string`,
  });
  if (trim) schema = schema.trim();
  if (opts.min !== undefined) {
    schema = schema.min(opts.min, {
      message: opts.minMessage ?? `${field} must be at least ${formatCharBound(opts.min)} characters`,
    });
  }
  if (opts.max !== undefined) {
    schema = schema.max(opts.max, {
      message: opts.maxMessage ?? `${field} must be at most ${formatCharBound(opts.max)} characters`,
    });
  }
  return schema;
}

/** String with the DTO @Trim() transform mirrored (trim, then length). */
export function trimmedString(field: string, opts: StringOpts = {}) {
  return stringBase(field, true, opts);
}

/** String with no trim, for DTO fields that declare no @Trim(). */
export function plainString(field: string, opts: StringOpts = {}) {
  return stringBase(field, false, opts);
}

/** @IsOptional() trimmed string: null/undefined pass through. */
export function optionalTrimmedString(field: string, opts: StringOpts = {}) {
  return trimmedString(field, opts).nullable().optional();
}

/** @IsOptional() plain string: null/undefined pass through. */
export function optionalPlainString(field: string, opts: StringOpts = {}) {
  return plainString(field, opts).nullable().optional();
}

/**
 * Email mirroring @TrimLower() + @IsEmail() (+ @MaxLength(254) where
 * the DTO declares it; pass maxLength: undefined where it does not).
 */
export function emailSchema(
  field = 'email',
  opts: { maxLength?: number; normalize?: boolean } = { maxLength: 254 },
) {
  let base = z.string({
    required_error: `${field} is required`,
    invalid_type_error: `${field} must be a string`,
  });
  // normalize:false mirrors DTOs with plain @IsEmail() (no @TrimLower).
  if (opts.normalize !== false) base = base.trim().toLowerCase();
  let schema = base.email({
    message: `${field} must be a valid email address`,
  });
  if (opts.maxLength !== undefined) {
    schema = schema.max(opts.maxLength, {
      message: `${field} must be at most ${formatCharBound(opts.maxLength)} characters`,
    });
  }
  return schema;
}

/** @IsOptional() email: null/undefined pass, '' is rejected (as today). */
export function optionalEmailSchema(
  field = 'email',
  opts: { maxLength?: number; normalize?: boolean } = { maxLength: 254 },
) {
  return emailSchema(field, opts).nullable().optional();
}

const PHONE_RE = /^\+?[0-9]{7,15}$/;
const PHONE_MSG = 'phone must be 7-15 digits, optionally starting with +';

/**
 * Optional phone mirroring the auth/staff DTO @Phone() transform:
 * spaces/()/- are stripped, blank becomes undefined, then the value
 * must be 7-15 digits with an optional leading + (max 20 chars).
 */
export function optionalPhoneSchema(field = 'phone') {
  return z.preprocess(
    (value) => {
      if (typeof value !== 'string') return value;
      const stripped = value.trim().replace(/[\s()-]/g, '');
      return stripped === '' ? undefined : stripped;
    },
    z
      .string({ invalid_type_error: `${field} must be a string` })
      .max(20, { message: `${field} must be at most 20 characters` })
      .regex(PHONE_RE, { message: PHONE_MSG })
      .nullable()
      .optional(),
  );
}

/** New-password rules shared by register/reset/change/invite DTOs. */
export function passwordSchema(field = 'password') {
  return z
    .string({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a string`,
    })
    .min(8, { message: `${field} must be at least 8 characters` })
    .max(128, { message: `${field} must be at most 128 characters` })
    .regex(/[a-zA-Z]/, { message: `${field} must contain a letter` })
    .regex(/[0-9]/, { message: `${field} must contain a number` });
}

/** Existing-password confirmation fields (login/delete/change current). */
export function currentPasswordSchema(field = 'password') {
  return z
    .string({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a string`,
    })
    .min(1, { message: `${field} is required` })
    .max(128, { message: `${field} must be at most 128 characters` });
}

/** Opaque emailed token fields (refresh/reset/verify/invite): trimmed. */
export function tokenSchema(field = 'token') {
  return trimmedString(field, {
    min: 10,
    max: 512,
    minMessage: `${field} is required`,
    maxMessage: `${field} is too long`,
  });
}

/** Enum with a caller-supplied field-level message (mirrors DTO text). */
export function enumSchema<T extends readonly [string, ...string[]]>(
  values: T,
  message: string,
) {
  return z.enum(values, { errorMap: () => ({ message }) });
}

/**
 * Explicit query-string integer: accepts a real integer or an integer
 * string ("2", "-3"); rejects booleans, arrays, floats, "" and junk
 * that @Type(() => Number) would silently coerce. Body numbers must
 * use plain z.number() schemas instead — no coercion there.
 */
export function queryIntSchema(
  field: string,
  opts: { min: number; max: number; defaultValue: number },
): z.ZodType<number, z.ZodTypeDef, unknown>;
export function queryIntSchema(
  field: string,
  opts: { min: number; max: number; defaultValue?: undefined },
): z.ZodType<number | undefined, z.ZodTypeDef, unknown>;
export function queryIntSchema(
  field: string,
  opts: { min: number; max: number; defaultValue?: number },
) {
  const base = z.preprocess(
    (value) =>
      typeof value === 'string' && /^-?\d+$/.test(value.trim())
        ? Number(value.trim())
        : value,
    z
      .number({
        required_error: `${field} is required`,
        invalid_type_error: `${field} must be a whole number`,
      })
      .int({ message: `${field} must be a whole number` })
      .min(opts.min, { message: `${field} must be at least ${formatBoundValue(field, opts.min)}` })
      .max(opts.max, { message: `${field} must be at most ${formatBoundValue(field, opts.max)}` }),
  );
  // Casts: ZodEffects.default() types the output as possibly
  // undefined, but a defaulted query int always produces a number.
  return opts.defaultValue === undefined
    ? (base.optional() as unknown as z.ZodType<
        number | undefined,
        z.ZodTypeDef,
        unknown
      >)
    : (base.default(opts.defaultValue) as unknown as z.ZodType<
        number,
        z.ZodTypeDef,
        unknown
      >);
}

/**
 * Explicit query-string boolean: only "true"/"false" (or a real
 * boolean). "1"/"0"/"yes" are rejected rather than guessed.
 */
export function queryBooleanSchema(field: string) {
  return z
    .preprocess(
      (value) =>
        value === 'true' ? true : value === 'false' ? false : value,
      z.boolean({
        required_error: `${field} is required`,
        invalid_type_error: `${field} must be true or false`,
      }),
    )
    .optional();
}

/**
 * Pagination query mirroring PaginationDto (page 1..10000 default 1,
 * limit 1..100 default 20). The transform re-adds the skip/take
 * values services read from the DTO getters, since the pipe returns
 * the parsed plain object.
 */
export const paginationQuerySchema = strictObject({
  page: queryIntSchema('page', { min: 1, max: MAX_PAGE, defaultValue: 1 }),
  limit: queryIntSchema('limit', {
    min: 1,
    max: MAX_PAGE_SIZE,
    defaultValue: 20,
  }),
}).transform((q) => {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    return { ...q, page, limit, skip: (page - 1) * limit, take: limit };
  });

/**
 * List query mirroring ListQueryDto: pagination + sort/search
 * (each a string of at most 200 chars). Compose module filters with
 * listQuerySchema(extraShape) — strictness is preserved.
 */
export function listQuerySchema<T extends z.ZodRawShape>(extra: T) {
  return strictObject({
    page: queryIntSchema('page', { min: 1, max: MAX_PAGE, defaultValue: 1 }),
    limit: queryIntSchema('limit', {
      min: 1,
      max: MAX_PAGE_SIZE,
      defaultValue: 20,
    }),
    sort: plainString('sort', { max: 200 }).optional(),
    search: plainString('search', { max: 200 }).optional(),
    ...extra,
  }).transform((q) => {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    return { ...q, page, limit, skip: (page - 1) * limit, take: limit };
  });
}

/**
 * Route id param. Ids are Prisma cuid()s, but seed/demo rows use
 * readable ids (e.g. "seed-..."), so this deliberately does not
 * require cuid shape: a non-empty, whitespace-free token of at most
 * 128 chars. Tightening vs today: a malformed id (empty, overlong,
 * containing spaces/control chars) now fails 400 VALIDATION_ERROR
 * instead of reaching the service and 404ing.
 */
export const idParamSchema = z
  .string({
    required_error: 'id is required',
    invalid_type_error: 'id must be a string',
  })
  .trim()
  .min(1, { message: 'id is required' })
  .max(128, { message: 'id must be at most 128 characters' })
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, {
    message: 'id must contain only letters, numbers, dots, underscores or hyphens',
  });

/**
 * Money is integer cents everywhere (see common/utils/money.util.ts). Body
 * schema: a real JSON number, whole cents, never coerced from a
 * string. Defaults to non-negative; pass min/max for signed amounts
 * (refunds/adjustments) or caps.
 */
export function moneyCentsSchema(
  field: string,
  opts: { min?: number; max?: number } = {},
) {
  const min = opts.min ?? 0;
  let schema = z
    .number({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a whole number of cents`,
    })
    .int({ message: `${field} must be a whole number of cents` })
    .min(min, { message: `${field} must be at least ${formatBoundValue(field, min)}` });
  if (opts.max !== undefined) {
    schema = schema.max(opts.max, {
      message: `${field} must be at most ${formatBoundValue(field, opts.max)}`,
    });
  }
  return schema;
}
