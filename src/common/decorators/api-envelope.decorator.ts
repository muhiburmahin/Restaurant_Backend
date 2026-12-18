import { applyDecorators, HttpStatus, type Type } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { ErrorCodes } from '../errors/app-error';

/**
 * OpenAPI envelope documentation (round-5 completeness pass, round-12
 * frontend-contract pass: named schemas + a concrete example per status).
 *
 * Every JSON response leaves through ResponseInterceptor as
 * { success: true, data, requestId } and every error through
 * AllExceptionsFilter as
 * { success: false, statusCode, code, errorCode, message, details?,
 * requestId, path, timestamp } (errorCode aliases code; path is
 * query-stripped with guest codes masked).
 * The `data` shape is endpoint-specific and is deliberately NOT faked
 * here as a schema — SuccessEnvelopeDto documents the envelope only.
 * File downloads (StreamableFile/Buffer) bypass the success envelope.
 */
export const SUCCESS_ENVELOPE_DESCRIPTION =
  'Success envelope: { success: true, data, requestId } ' +
  '(data shape is endpoint-specific)';

export const ERROR_ENVELOPE_DESCRIPTION =
  'Error envelope: { success: false, statusCode, code, errorCode, ' +
  'message, details?, requestId, path, timestamp }';

/** One field-level validation failure inside a 400 error envelope. */
export class ValidationErrorDetailDto {
  @ApiProperty({ example: 'partySize', description: 'Request field that failed validation' })
  field!: string;

  @ApiProperty({
    type: [String],
    example: ['partySize must be at least 1'],
    description: 'Exact, field-level messages (never vague)',
  })
  messages!: string[];
}

/**
 * Error `details` shape 2 of 3 (round 25B): a non-validation error
 * tied to one request field, e.g. a 409 promo/gift-card conflict
 * `{ field: 'promoCode' }`, a 404 lookup `{ field: 'code' }` or a
 * 409 state conflict `{ field: 'status', status: 'COMPLETED' }`.
 * Extra context keys vary per error (status, waitlistOffered,
 * menuItemId, ...) — hence additionalProperties in the oneOf branch.
 * Validation errors never use this shape on the wire:
 * AllExceptionsFilter normalises their `{ field }` throws to the
 * ValidationErrorDetailDto[] array (shape 1).
 */
export class FieldErrorDetailDto {
  @ApiProperty({
    example: 'promoCode',
    description: 'Request field the error is tied to',
  })
  field!: string;

  [key: string]: unknown;
}

/**
 * Error `details` shape 3 of 3 (round 25B): a conflict/context
 * object with no single field — state-transition conflicts
 * `{ entity, from, to }` (INVALID_STATE_TRANSITION), version
 * conflicts `{ entity, currentVersion, expectedVersion }`
 * (VERSION_CONFLICT), and small context objects such as
 * `{ paymentId }` / `{ reason }`. All keys are optional and extra
 * context keys may appear (additionalProperties in the oneOf
 * branch); the branch excludes `field` so it never overlaps
 * FieldErrorDetailDto. 5xx details are stripped by the filter and
 * never reach the wire.
 */
export class ConflictErrorDetailDto {
  @ApiPropertyOptional({
    example: 'Reservation',
    description: 'Entity in conflict (state/version conflicts)',
  })
  entity?: string;

  @ApiPropertyOptional({
    example: 'COMPLETED',
    description: 'Current state (INVALID_STATE_TRANSITION)',
  })
  from?: string;

  @ApiPropertyOptional({
    example: 'CONFIRMED',
    description: 'Rejected target state (INVALID_STATE_TRANSITION)',
  })
  to?: string;

  @ApiPropertyOptional({
    type: 'integer',
    example: 3,
    description: 'Stored version (VERSION_CONFLICT)',
  })
  currentVersion?: number;

  @ApiPropertyOptional({
    type: 'integer',
    example: 2,
    description: 'Version the client based its edit on (VERSION_CONFLICT)',
  })
  expectedVersion?: number;

  [key: string]: unknown;
}

/** The one error shape for the whole API (see AllExceptionsFilter). */
export class ErrorEnvelopeDto {
  @ApiProperty({ enum: [false], example: false })
  success!: false;

  @ApiProperty({ type: 'integer', example: 400, description: 'HTTP status code, repeated in the body' })
  statusCode!: number;

  @ApiProperty({
    enum: Object.values(ErrorCodes),
    example: ErrorCodes.VALIDATION_ERROR,
    description: 'Stable machine-readable error code — branch on this, not on message',
  })
  code!: string;

  @ApiProperty({
    enum: Object.values(ErrorCodes),
    example: ErrorCodes.VALIDATION_ERROR,
    description: 'Alias of code (identical value) for errorCode-style clients',
  })
  errorCode!: string;

  @ApiProperty({
    example: 'Validation failed. Check the highlighted fields.',
    description: 'Human-readable message; 5xx messages are generic by design',
  })
  message!: string;

  @ApiPropertyOptional({
    description:
      'Present only when the error carries detail; exactly one of the ' +
      'three shapes below. Validation failures (400 VALIDATION_ERROR, ' +
      'and slug-conflict 409s) use the [{ field, messages[] }] array; ' +
      'non-validation errors tied to one field use a { field, ... } ' +
      'object; state/version conflicts and other context use a ' +
      'field-less object. Never contains stack traces or secrets, ' +
      'and 5xx errors never carry details.',
    oneOf: [
      {
        title: 'ValidationErrorDetails',
        description:
          'Validation failures: one entry per failed field ' +
          '(400 VALIDATION_ERROR; also slug-conflict 409s).',
        type: 'array',
        items: { $ref: getSchemaPath(ValidationErrorDetailDto) },
        example: [
          { field: 'partySize', messages: ['partySize must be at least 1'] },
        ],
      },
      {
        title: 'FieldErrorDetail',
        description:
          'Non-validation error tied to one request field ' +
          '(e.g. 409 { field: "promoCode" }, 404 { field: "code" }); ' +
          'extra context keys vary per error.',
        allOf: [
          { $ref: getSchemaPath(FieldErrorDetailDto) },
          { type: 'object', additionalProperties: true },
        ],
        example: { field: 'status', status: 'COMPLETED' },
      },
      {
        title: 'ConflictErrorDetail',
        description:
          'State/version conflict or other field-less context object ' +
          '(e.g. { entity, from, to }, ' +
          '{ entity, currentVersion, expectedVersion }, { paymentId }).',
        allOf: [
          { $ref: getSchemaPath(ConflictErrorDetailDto) },
          {
            type: 'object',
            additionalProperties: true,
            // Keep the oneOf unambiguous: anything carrying `field`
            // is the FieldErrorDetail shape above, never this one.
            not: { required: ['field'] },
          },
        ],
        example: { entity: 'Reservation', from: 'COMPLETED', to: 'CONFIRMED' },
      },
    ],
  })
  details?:
    | ValidationErrorDetailDto[]
    | FieldErrorDetailDto
    | ConflictErrorDetailDto;

  @ApiProperty({
    example: 'req_01J9Z8K7Q6M5N4P3R2S1T0V9W8',
    description: 'Correlation id; also returned in the x-request-id response header',
  })
  requestId!: string;

  @ApiProperty({
    example: '/api/v1/public/reservations',
    description: 'Request path, query-stripped with guest lookup codes masked',
  })
  path!: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-18T00:00:00.000Z' })
  timestamp!: string;
}

/** The one success shape for JSON responses (see ResponseInterceptor). */
export class SuccessEnvelopeDto {
  @ApiProperty({ enum: [true], example: true })
  success!: true;

  @ApiProperty({
    description:
      'Endpoint-specific payload (object, list result { items, meta }, ' +
      'array or scalar). Shape is documented per endpoint in docs/api/README.md.',
    oneOf: [
      { type: 'object', additionalProperties: true },
      { type: 'array', items: { type: 'object', additionalProperties: true } },
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
    ],
    example: {},
  })
  data!: unknown;

  @ApiProperty({
    example: 'req_01J9Z8K7Q6M5N4P3R2S1T0V9W8',
    description: 'Correlation id; also returned in the x-request-id response header',
  })
  requestId!: string;
}

const EXAMPLE_REQUEST_ID = 'req_01J9Z8K7Q6M5N4P3R2S1T0V9W8';
const EXAMPLE_TIMESTAMP = '2026-12-18T00:00:00.000Z';

/**
 * Concrete error-envelope example for one status. Shape and code match
 * AllExceptionsFilter exactly; messages are illustrative examples of
 * that status (5xx wording is the filter's generic message verbatim).
 */
export function errorEnvelopeExample(
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): Record<string, unknown> {
  return {
    success: false,
    statusCode,
    code,
    errorCode: code,
    message,
    ...(details !== undefined ? { details } : {}),
    requestId: EXAMPLE_REQUEST_ID,
    path: '/api/v1/public/reservations',
    timestamp: EXAMPLE_TIMESTAMP,
  };
}

const successEnvelopeExample = {
  success: true,
  data: {},
  requestId: EXAMPLE_REQUEST_ID,
};

/**
 * Round 25B: RequestIdMiddleware sends x-request-id on every
 * response (echoing a valid client-supplied id, else a fresh UUID)
 * and main.ts CORS-exposes it, but no response declared it, so
 * generated clients could not read the correlation id from headers.
 * Declared on every error-envelope response below;
 * config/swagger.ts hoists the repeated block into
 * components.headers.XRequestId (and adds it to the one
 * hand-written error response, health 503) so the snapshot
 * carries a $ref instead of ~4,500 copies. Success responses
 * cannot declare it here — Nest replaces (not merges) a
 * status's headers object, so a success-envelope header would
 * clobber ETag/X-Cache/Cache-Control on public-cache 200s
 * (verified round 25B) — so round 27 added it to every
 * success/304/file-download response by post-processing in
 * config/swagger.ts, merged alongside any cache headers.
 * All 4,912 declared responses now carry it. Documentation
 * only — no runtime change.
 */
export const REQUEST_ID_RESPONSE_HEADERS = {
  'x-request-id': {
    description:
      'Correlation id echoed on every response; matches the ' +
      'envelope requestId when an envelope is present (304s and ' +
      'file downloads have no envelope). Quote it in support requests.',
    schema: { type: 'string', example: EXAMPLE_REQUEST_ID },
  },
} as const;

function errorResponse(
  status: HttpStatus,
  description: string,
  code: string,
  message: string,
  details?: unknown,
): MethodDecorator & ClassDecorator {
  return ApiResponse({
    status,
    description: `${description} ${ERROR_ENVELOPE_DESCRIPTION}`,
    type: ErrorEnvelopeDto,
    headers: REQUEST_ID_RESPONSE_HEADERS,
    // Top-level example: Nest's response mapper builds the content
    // block from `type` and would drop a hand-written one.
    example: errorEnvelopeExample(status, code, message, details),
  });
}

/** 200 success envelope (GET/PATCH/PUT/DELETE and @HttpCode(OK) POSTs). */
export const ApiOkEnvelopeResponse = (): MethodDecorator =>
  ApiResponse({
    status: HttpStatus.OK,
    description: SUCCESS_ENVELOPE_DESCRIPTION,
    type: SuccessEnvelopeDto,
    example: successEnvelopeExample,
  });

/** 201 success envelope (POST routes without @HttpCode(OK)). */
export const ApiCreatedEnvelopeResponse = (): MethodDecorator =>
  ApiResponse({
    status: HttpStatus.CREATED,
    description: SUCCESS_ENVELOPE_DESCRIPTION,
    type: SuccessEnvelopeDto,
    example: successEnvelopeExample,
  });

/**
 * Typed success envelope (round 21B): same runtime envelope, but the
 * OpenAPI schema pins `data` to a real DTO via allOf over
 * SuccessEnvelopeDto, so generated frontend clients get the payload
 * type instead of `unknown`. Documentation only — no runtime change.
 * `exampleData` should be a realistic payload example for the DTO;
 * passing one is safe since round 22C — dedupeEnvelopeExamples in
 * config/swagger.ts names distinct examples distinctly per
 * operation instead of colliding under "SuccessEnvelope".
 */
function typedEnvelopeResponse<T>(
  status: HttpStatus,
  dataType: Type<T>,
  exampleData?: Record<string, unknown>,
): MethodDecorator {
  return applyDecorators(
    ApiExtraModels(dataType),
    ApiResponse({
      status,
      description:
        `${SUCCESS_ENVELOPE_DESCRIPTION} ` +
        `data is ${dataType.name} (see schema).`,
      schema: {
        allOf: [
          { $ref: getSchemaPath(SuccessEnvelopeDto) },
          {
            type: 'object',
            properties: {
              data: { $ref: getSchemaPath(dataType) },
            },
          },
        ],
      },
      example: {
        success: true,
        data: exampleData ?? {},
        requestId: EXAMPLE_REQUEST_ID,
      },
    }),
  );
}

/** 200 success envelope with a typed `data` DTO. */
export const ApiOkTypedEnvelopeResponse = <T>(
  dataType: Type<T>,
  exampleData?: Record<string, unknown>,
): MethodDecorator => typedEnvelopeResponse(HttpStatus.OK, dataType, exampleData);

/** 201 success envelope with a typed `data` DTO. */
export const ApiCreatedTypedEnvelopeResponse = <T>(
  dataType: Type<T>,
  exampleData?: Record<string, unknown>,
): MethodDecorator =>
  typedEnvelopeResponse(HttpStatus.CREATED, dataType, exampleData);

/** File download: stream body, no JSON success envelope. */
export const ApiFileDownloadResponse = (): MethodDecorator =>
  ApiResponse({
    status: HttpStatus.OK,
    description:
      'File download (stream; bypasses the JSON success envelope). ' +
      `Errors use the ${ERROR_ENVELOPE_DESCRIPTION}`,
  });

/**
 * Class-level common error responses. Not every status applies to every
 * route (e.g. public routes rarely 401/403); the set documents the error
 * envelope contract shared by the whole controller.
 */
export const ApiErrorEnvelopeResponses = (): ClassDecorator =>
  applyDecorators(
    errorResponse(
      HttpStatus.BAD_REQUEST,
      'Validation error.',
      ErrorCodes.VALIDATION_ERROR,
      'Validation failed. Check the highlighted fields.',
      [{ field: 'partySize', messages: ['partySize must be at least 1'] }],
    ),
    errorResponse(
      HttpStatus.UNAUTHORIZED,
      'Authentication required or invalid.',
      ErrorCodes.UNAUTHORIZED,
      'Authentication is required.',
    ),
    errorResponse(
      HttpStatus.FORBIDDEN,
      'Authenticated but not permitted.',
      ErrorCodes.FORBIDDEN,
      'You do not have permission to do this.',
    ),
    errorResponse(
      HttpStatus.NOT_FOUND,
      'Resource not found.',
      ErrorCodes.NOT_FOUND,
      'Resource was not found.',
      // Field-object details shape (e.g. guest code/phone lookups).
      { field: 'code' },
    ),
    errorResponse(
      HttpStatus.CONFLICT,
      'Conflict (duplicate, version or state transition).',
      ErrorCodes.CONFLICT,
      'A record with these unique values already exists.',
    ),
    errorResponse(
      HttpStatus.TOO_MANY_REQUESTS,
      'Rate limited.',
      ErrorCodes.RATE_LIMITED,
      'Too many requests. Please try again later.',
    ),
    errorResponse(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'Request body or upload too large.',
      ErrorCodes.PAYLOAD_TOO_LARGE,
      'The uploaded file or request body is too large.',
    ),
    errorResponse(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'Unsupported Content-Type (send application/json, ' +
        'application/x-www-form-urlencoded, or multipart/form-data).',
      ErrorCodes.UNSUPPORTED_MEDIA_TYPE,
      'Unsupported Content-Type or charset. Send application/json (UTF-8), ' +
        'application/x-www-form-urlencoded, or multipart/form-data for uploads.',
    ),
    errorResponse(
      HttpStatus.BAD_GATEWAY,
      'A provider/upstream service failed.',
      ErrorCodes.BAD_GATEWAY,
      'A service we depend on could not complete this request. Please try again.',
    ),
    errorResponse(
      HttpStatus.SERVICE_UNAVAILABLE,
      'Database or service temporarily unavailable.',
      ErrorCodes.SERVICE_UNAVAILABLE,
      'Something went wrong. Please try again.',
    ),
    errorResponse(
      HttpStatus.GATEWAY_TIMEOUT,
      'Request or provider timed out.',
      ErrorCodes.GATEWAY_TIMEOUT,
      'The request timed out. Please try again.',
    ),
    errorResponse(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal error (details never echoed).',
      ErrorCodes.INTERNAL_ERROR,
      'Something went wrong. Please try again.',
    ),
  );
