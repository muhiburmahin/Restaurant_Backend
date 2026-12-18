import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { AppError, ErrorCodes, type ErrorCode } from '../errors/app-error';
import {
  groupValidationMessages,
  normalizeValidationDetails,
} from '../errors/validation-details';
import type { RequestWithId } from '../middleware/request-id.middleware';
import { safePath } from '../logging/json-logger';
import {
  ErrorTrackingService,
  markHttpCounted,
  MetricsService,
} from '../observability/observability';

/**
 * The one error envelope for the whole API (round 8 adds `path`,
 * `timestamp` and `errorCode`; every pre-existing field keeps its name,
 * type and meaning, so older clients are unaffected):
 *
 *   { success:false, statusCode, code, errorCode, message,
 *     details?, requestId, path, timestamp }
 *
 * `errorCode` is an alias of `code` (identical value) for clients that
 * follow the `errorCode` naming convention. `path` is the request path
 * with the query string stripped and guest lookup codes masked
 * (safePath) — never the raw URL. `timestamp` is ISO-8601 UTC.
 * Full status/code contract: docs/api/http-status.md.
 */
export interface ErrorEnvelope {
  success: false;
  statusCode: number;
  code: ErrorCode | string;
  errorCode: ErrorCode | string;
  message: string;
  details?: unknown;
  requestId: string;
  path: string;
  timestamp: string;
}

export interface ErrorEnvelopeContext {
  /** Request path (already safePath()-masked by the caller). */
  path?: string;
  /** ISO-8601 timestamp; injectable for deterministic tests. */
  timestamp?: string;
}

type CoreEnvelope = Omit<ErrorEnvelope, 'errorCode' | 'path' | 'timestamp'>;

/** Network error codes that mean "an upstream/provider call failed". */
const PROVIDER_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_SOCKET',
]);

/** Network error codes that mean "an upstream/provider call timed out". */
const TIMEOUT_NETWORK_CODES = new Set([
  'ETIMEDOUT',
  'ECONNABORTED',
  'ESOCKETTIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * SMTP (nodemailer) failure codes: the mail provider could not complete
 * the send. EAUTH is a server-side credential/config failure, ECONNECTION
 * / ESOCKET a transport failure — both are provider failures (502), never
 * a bare 500 and never the raw SMTP text (which can echo addresses).
 */
const SMTP_PROVIDER_CODES = new Set([
  'EAUTH',
  'ECONNECTION',
  'ESOCKET',
  'EENVELOPE',
  'EMESSAGE',
  'ESTREAM',
]);

/**
 * Local filesystem failures that mean "storage is unavailable right now"
 * (round 12: disk full on uploads surfaced as 500 INTERNAL_ERROR, which
 * clients/operators read as a code bug, not a retryable capacity outage).
 */
const STORAGE_UNAVAILABLE_CODES = new Set([
  'ENOSPC',
  'EDQUOT',
  'EROFS',
  'EIO',
  'EACCES',
  'EPERM',
]);

function stringField(exception: unknown, field: string): string | undefined {
  if (!exception || typeof exception !== 'object') return undefined;
  const value = (exception as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Error code of the exception or its `cause` (undici/fetch wraps the
 * socket error: TypeError "fetch failed" with cause.code=ECONNREFUSED —
 * without unwrapping, an SMS/provider outage fell through to 500).
 */
function errorCodeOf(exception: unknown): string | undefined {
  const direct = stringField(exception, 'code');
  if (direct) return direct;
  if (!exception || typeof exception !== 'object') return undefined;
  return stringField((exception as Record<string, unknown>).cause, 'code');
}

/** Pure mapping exception -> envelope (unit-tested without HTTP). */
export function toErrorEnvelope(
  exception: unknown,
  requestId: string,
  context: ErrorEnvelopeContext = {},
): ErrorEnvelope {
  const core = mapException(exception, requestId);
  return {
    ...core,
    errorCode: core.code,
    path: context.path ?? 'unknown',
    timestamp: context.timestamp ?? new Date().toISOString(),
  };
}

function mapException(exception: unknown, requestId: string): CoreEnvelope {
  if (exception instanceof AppError) {
    const status = exception.getStatus();
    if (status >= 500) {
      // Never echo internal 5xx messages/details to clients. The code
      // is preserved so 502 THIRD_PARTY_ERROR / 504 GATEWAY_TIMEOUT /
      // 503 DATABASE_UNAVAILABLE stay distinguishable from a 500.
      return {
        success: false,
        statusCode: status,
        code: exception.code,
        message:
          status === HttpStatus.GATEWAY_TIMEOUT
            ? 'The request timed out. Please try again.'
            : status === HttpStatus.BAD_GATEWAY
              ? 'A service we depend on could not complete this request. Please try again.'
              : 'Something went wrong. Please try again.',
        requestId,
      };
    }
    // One validation details shape (Round-3 finding 6): service
    // validationError { field } and pipe [{ field, messages[] }] both
    // leave as [{ field, messages[] }]. Other codes pass through.
    const details =
      exception.code === ErrorCodes.VALIDATION_ERROR
        ? normalizeValidationDetails(exception.details, exception.message)
        : exception.details;
    return {
      success: false,
      statusCode: status,
      code: exception.code,
      message: exception.message,
      ...(details !== undefined ? { details } : {}),
      requestId,
    };
  }

  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    if (exception.code === 'P2002') {
      // Static message: meta.target may be a string or string[] and naming
      // the column leaks schema/enumeration detail.
      return {
        success: false,
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCodes.CONFLICT,
        message: 'A record with these unique values already exists.',
        requestId,
      };
    }
    if (exception.code === 'P2025') {
      return {
        success: false,
        statusCode: HttpStatus.NOT_FOUND,
        code: ErrorCodes.NOT_FOUND,
        message: 'The requested record was not found.',
        requestId,
      };
    }
    if (exception.code === 'P2034') {
      // Write conflict / deadlock: the transaction was rolled back
      // whole (no partial writes); a client retry can succeed.
      return {
        success: false,
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCodes.CONFLICT,
        message: 'This action conflicted with a concurrent update. Please try again.',
        requestId,
      };
    }
    if (
      [
        // Connection / reachability / pool exhaustion (DB down).
        'P1000', 'P1001', 'P1002', 'P1003', 'P1008', 'P1010', 'P1011',
        'P1013', 'P1017', 'P2024', 'P2037',
        // Schema drift / partial migration: table or column missing,
        // model missing, unsupported feature, transaction timeout.
        'P1014', 'P1015', 'P1016', 'P2021', 'P2022', 'P2028',
        // Unsupported feature / multiple errors / missing fulltext
        // index / replica-set or external-connector config (round
        // 19C): deployment/schema state, not a client or code error.
        'P2026', 'P2027', 'P2030', 'P2031', 'P2036',
      ].includes(exception.code)
    ) {
      return {
        success: false,
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        code: ErrorCodes.DATABASE_UNAVAILABLE,
        message: 'Database is temporarily unavailable. Please try again shortly.',
        requestId,
      };
    }
    if (exception.code === 'P2003') {
      return {
        success: false,
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCodes.CONFLICT,
        message: 'This action conflicts with related records.',
        requestId,
      };
    }
    // Round-16 fuzz: client-input Prisma errors that escaped the Zod
    // layer (value too long for the column, out-of-range / too-large
    // number, invalid value, input error, inconsistent column data,
    // query-parameter limit from a huge items array, check/null/
    // missing-value constraint) are the caller's data, not a server
    // bug — they used to fall through to 500 INTERNAL_ERROR. Static
    // message: Prisma's text names columns/values.
    if (
      [
        'P2000', 'P2004', 'P2006', 'P2007', 'P2011', 'P2012', 'P2013',
        'P2019', 'P2020', 'P2023', 'P2029', 'P2033',
      ].includes(exception.code)
    ) {
      return {
        success: false,
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCodes.VALIDATION_ERROR,
        message: 'The request data is invalid.',
        requestId,
      };
    }
    // Referenced record does not exist (search target / related /
    // required connected record): same answer as P2025.
    if (['P2001', 'P2015', 'P2018'].includes(exception.code)) {
      return {
        success: false,
        statusCode: HttpStatus.NOT_FOUND,
        code: ErrorCodes.NOT_FOUND,
        message: 'The requested record was not found.',
        requestId,
      };
    }
    if (exception.code === 'P2010') {
      // Raw query failed (round 19C): the $queryRaw paths (outbox
      // claim, gift-card issuance) surface Postgres errors here, and
      // they used to fall through to 500. Classify by the underlying
      // SQLSTATE in meta: unique/FK conflicts are the caller's 409,
      // check/not-null/invalid-input are 400, anything else is the
      // database being unavailable. Static messages throughout.
      const pgCode = (exception.meta as { code?: unknown } | undefined)?.code;
      if (pgCode === '23505' || pgCode === '23503') {
        return {
          success: false,
          statusCode: HttpStatus.CONFLICT,
          code: ErrorCodes.CONFLICT,
          message: 'A record with these unique values already exists.',
          requestId,
        };
      }
      if (
        pgCode === '23514' ||
        pgCode === '23502' ||
        pgCode === '22P02' ||
        pgCode === '22003'
      ) {
        return {
          success: false,
          statusCode: HttpStatus.BAD_REQUEST,
          code: ErrorCodes.VALIDATION_ERROR,
          message: 'The request data is invalid.',
          requestId,
        };
      }
      return {
        success: false,
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        code: ErrorCodes.DATABASE_UNAVAILABLE,
        message: 'Database is temporarily unavailable. Please try again shortly.',
        requestId,
      };
    }
    // Relation-shape conflict (change violates a relation, records
    // not connected, assertion violation): retryable only with
    // different input, so 409 like the other write conflicts.
    if (['P2014', 'P2017', 'P2035'].includes(exception.code)) {
      return {
        success: false,
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCodes.CONFLICT,
        message: 'This action conflicts with related records.',
        requestId,
      };
    }
  }

  // Prisma infrastructure failures -> 503 (never leak internals).
  // UnknownRequestError is the DB layer failing in a way Prisma could
  // not classify (connection dropped mid-query etc.) — retryable 503,
  // not a 500 code-bug signal (round 12).
  if (
    exception instanceof Prisma.PrismaClientInitializationError ||
    exception instanceof Prisma.PrismaClientRustPanicError ||
    exception instanceof Prisma.PrismaClientUnknownRequestError
  ) {
    return {
      success: false,
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      code: ErrorCodes.DATABASE_UNAVAILABLE,
      message: 'Database is temporarily unavailable. Please try again shortly.',
      requestId,
    };
  }
  if (exception instanceof Prisma.PrismaClientValidationError) {
    return {
      success: false,
      statusCode: HttpStatus.BAD_REQUEST,
      code: ErrorCodes.VALIDATION_ERROR,
      message: 'The request data is invalid.',
      requestId,
    };
  }

  // Stripe SDK errors (duck-typed by name to avoid coupling the filter).
  // Card declines are the client's problem (402); a connection failure
  // is a provider timeout (504); every other Stripe failure is a
  // provider failure (502). See docs/api/http-status.md.
  const errName = stringField(exception, 'name');
  if (errName && errName.startsWith('Stripe')) {
    if (errName === 'StripeCardError') {
      return {
        success: false,
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        code: ErrorCodes.PAYMENT_PROVIDER_ERROR,
        message:
          'Your card was declined. Check the card details or use another card.',
        requestId,
      };
    }
    if (errName === 'StripeConnectionError') {
      return {
        success: false,
        statusCode: HttpStatus.GATEWAY_TIMEOUT,
        code: ErrorCodes.GATEWAY_TIMEOUT,
        message:
          'The payment provider did not respond in time. Please try again.',
        requestId,
      };
    }
    if (errName === 'StripeRateLimitError') {
      return {
        success: false,
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: ErrorCodes.RATE_LIMITED,
        message:
          'The payment provider is busy. Please wait a moment and try again.',
        requestId,
      };
    }
    return {
      success: false,
      statusCode: HttpStatus.BAD_GATEWAY,
      code: ErrorCodes.PAYMENT_PROVIDER_ERROR,
      message:
        'The payment provider could not complete this request. Please try again.',
      requestId,
    };
  }

  // Malformed JSON body from the body parser.
  if (exception instanceof SyntaxError && 'body' in exception) {
    return {
      success: false,
      statusCode: HttpStatus.BAD_REQUEST,
      code: ErrorCodes.VALIDATION_ERROR,
      message: 'Request body is not valid JSON.',
      requestId,
    };
  }
  // Body-parser / multer failures. body-parser (http-errors) tags its
  // errors with `type`, multer with `code` — check both. (Round 8:
  // `entity.too.large` was previously only checked against `code`,
  // which body-parser never sets, so a live oversized JSON body fell
  // through to 500 instead of 413.)
  const errCode = errorCodeOf(exception);
  const errType = stringField(exception, 'type');
  if (
    errCode === 'LIMIT_FILE_SIZE' ||
    errCode === 'entity.too.large' ||
    errType === 'entity.too.large'
  ) {
    return {
      success: false,
      statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
      code: ErrorCodes.PAYLOAD_TOO_LARGE,
      message: 'The uploaded file or request body is too large.',
      requestId,
    };
  }
  if (errType === 'charset.unsupported' || errType === 'encoding.unsupported') {
    return {
      success: false,
      statusCode: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      code: ErrorCodes.UNSUPPORTED_MEDIA_TYPE,
      message:
        'Unsupported Content-Type or charset. Send application/json (UTF-8), application/x-www-form-urlencoded, or multipart/form-data for uploads.',
      requestId,
    };
  }
  if (errType === 'request.aborted' || errType === 'request.size.invalid') {
    // Client went away mid-body / sent a bogus Content-Length
    // (round 19C): the caller's request, not a 500.
    return {
      success: false,
      statusCode: HttpStatus.BAD_REQUEST,
      code: ErrorCodes.VALIDATION_ERROR,
      message: 'The request body could not be read.',
      requestId,
    };
  }
  if (
    exception instanceof Error &&
    /^(Unexpected end of form|Malformed part header|Multipart: Boundary not found)/.test(
      exception.message,
    )
  ) {
    // Busboy (multer's parser) malformed-multipart errors carry no
    // code/type (round 19C); they are client input, not a 500.
    return {
      success: false,
      statusCode: HttpStatus.BAD_REQUEST,
      code: ErrorCodes.VALIDATION_ERROR,
      message: 'The upload does not match the expected form fields or limits.',
      requestId,
    };
  }
  if (errType === 'entity.parse.failed') {
    return {
      success: false,
      statusCode: HttpStatus.BAD_REQUEST,
      code: ErrorCodes.VALIDATION_ERROR,
      message: 'Request body is not valid JSON.',
      requestId,
    };
  }
  if (errCode && errCode.startsWith('LIMIT_')) {
    // Other multer limits (file/field count, unexpected field, ...).
    return {
      success: false,
      statusCode: HttpStatus.BAD_REQUEST,
      code: ErrorCodes.VALIDATION_ERROR,
      message: 'The upload does not match the expected form fields or limits.',
      requestId,
    };
  }

  // Upstream/provider network failures that escaped a service-level
  // catch (SMTP/SMS/S3/fetch): timeouts are 504, other connection
  // failures are 502 — never a bare 500, never the raw error text.
  // Database failures are handled above as 503 DATABASE_UNAVAILABLE,
  // so a raw socket code here is not the database. AbortSignal.timeout
  // surfaces as a DOMException named TimeoutError.
  if (
    errName === 'TimeoutError' ||
    (errCode !== undefined && TIMEOUT_NETWORK_CODES.has(errCode))
  ) {
    return {
      success: false,
      statusCode: HttpStatus.GATEWAY_TIMEOUT,
      code: ErrorCodes.GATEWAY_TIMEOUT,
      message: 'A service we depend on did not respond in time. Please try again.',
      requestId,
    };
  }
  if (errCode !== undefined && PROVIDER_NETWORK_CODES.has(errCode)) {
    return {
      success: false,
      statusCode: HttpStatus.BAD_GATEWAY,
      code: ErrorCodes.THIRD_PARTY_ERROR,
      message:
        'A service we depend on could not complete this request. Please try again.',
      requestId,
    };
  }
  // SMTP provider failures that escaped a service-level catch (auth
  // token mail, staff invite): 502, never the raw SMTP response.
  if (errCode !== undefined && SMTP_PROVIDER_CODES.has(errCode)) {
    return {
      success: false,
      statusCode: HttpStatus.BAD_GATEWAY,
      code: ErrorCodes.THIRD_PARTY_ERROR,
      message:
        'Email could not be sent right now. Please try again shortly.',
      requestId,
    };
  }
  // Disk full / read-only / permission failure on local storage:
  // retryable capacity outage (503), not a 500. The upload was not
  // stored (StorageService writes atomically), so a retry is safe.
  if (errCode !== undefined && STORAGE_UNAVAILABLE_CODES.has(errCode)) {
    return {
      success: false,
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      code: ErrorCodes.SERVICE_UNAVAILABLE,
      message:
        'File storage is temporarily unavailable. Please try again shortly.',
      requestId,
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const body = exception.getResponse();
    let message = exception.message;
    let details: unknown;
    if (typeof body === 'object' && body !== null) {
      const b = body as Record<string, unknown>;
      if (Array.isArray(b.message)) {
        // class-validator flat message list (a pipe not created via
        // createAppValidationPipe): group into the unified
        // [{ field, messages[] }] details shape, never vague.
        details = groupValidationMessages(
          b.message.filter((m): m is string => typeof m === 'string'),
        );
        message = 'Validation failed. Check the highlighted fields.';
      } else if (typeof b.message === 'string') {
        message = b.message;
      }
    }
    // Nest's route-not-found message is `Cannot GET /path?query` — it
    // echoes the raw URL, including query tokens and guest lookup
    // codes in the path. Never reflect it (round 8 live check).
    if (status === HttpStatus.NOT_FOUND && /^Cannot [A-Z]+ \//.test(message)) {
      message = 'The requested route was not found.';
    }
    // Body-parser JSON failures reach here wrapped as a 400
    // HttpException carrying the raw parser message; normalise it to
    // the same wording as the SyntaxError branch above.
    // Nest's throttler throws "ThrottlerException: Too Many Requests"
    // — an internal class name, not a user message. Emit the wording
    // the OpenAPI 429 example already promises (round 29C). A custom
    // 429 message from our own code is preserved.
    if (
      status === 429 &&
      (/^ThrottlerException:/.test(message) || message === 'Too Many Requests')
    ) {
      message = 'Too many requests. Please try again later.';
    }
    if (
      status === HttpStatus.BAD_REQUEST &&
      (/in JSON at position \d+/.test(message) ||
        /^Unexpected token .* in JSON/.test(message) ||
        message.includes('is not valid JSON'))
    ) {
      message = 'Request body is not valid JSON.';
    }
    if (status >= 500) {
      // Keep the status and give it its own code (round 8: a thrown
      // 502/503/504 used to collapse to INTERNAL_ERROR). Message stays
      // generic — internals are never echoed.
      const code: ErrorCode =
        status === HttpStatus.BAD_GATEWAY
          ? ErrorCodes.BAD_GATEWAY
          : status === HttpStatus.GATEWAY_TIMEOUT
            ? ErrorCodes.GATEWAY_TIMEOUT
            : status === HttpStatus.SERVICE_UNAVAILABLE
              ? ErrorCodes.SERVICE_UNAVAILABLE
              : ErrorCodes.INTERNAL_ERROR;
      return {
        success: false,
        statusCode: status,
        code,
        message:
          status === HttpStatus.GATEWAY_TIMEOUT
            ? 'The request timed out. Please try again.'
            : status === HttpStatus.BAD_GATEWAY
              ? 'A service we depend on could not complete this request. Please try again.'
              : 'Something went wrong. Please try again.',
        requestId,
      };
    }
    const code: ErrorCode =
      status === HttpStatus.UNAUTHORIZED
        ? ErrorCodes.UNAUTHORIZED
        : status === HttpStatus.FORBIDDEN
          ? ErrorCodes.FORBIDDEN
          : status === HttpStatus.NOT_FOUND
            ? ErrorCodes.NOT_FOUND
            : status === HttpStatus.METHOD_NOT_ALLOWED
              ? ErrorCodes.METHOD_NOT_ALLOWED
              : status === HttpStatus.CONFLICT
                ? ErrorCodes.CONFLICT
                : status === HttpStatus.UNPROCESSABLE_ENTITY
                  ? // 422 is not emitted by this API (validation is 400
                    // VALIDATION_ERROR — see docs/api/http-status.md);
                    // if one is ever thrown it keeps its status and
                    // the shared validation code.
                    ErrorCodes.VALIDATION_ERROR
                  : status === 429
                    ? ErrorCodes.RATE_LIMITED
                    : status === HttpStatus.PAYLOAD_TOO_LARGE
                      ? ErrorCodes.PAYLOAD_TOO_LARGE
                      : status === HttpStatus.PAYMENT_REQUIRED
                        ? ErrorCodes.PAYMENT_PROVIDER_ERROR
                        : status === HttpStatus.UNSUPPORTED_MEDIA_TYPE
                          ? ErrorCodes.UNSUPPORTED_MEDIA_TYPE
                          : status === HttpStatus.BAD_REQUEST
                            ? ErrorCodes.VALIDATION_ERROR
                            : ErrorCodes.INTERNAL_ERROR;
    return {
      success: false,
      statusCode: status,
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      requestId,
    };
  }

  return {
    success: false,
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    code: ErrorCodes.INTERNAL_ERROR,
    message: 'Something went wrong. Please try again.',
    requestId,
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly errorTracking?: ErrorTrackingService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<RequestWithId>();
    const requestId = request.requestId ?? 'unknown';
    const envelope = toErrorEnvelope(exception, requestId, {
      path: safePath(request.url),
    });

    this.metrics?.increment(`errors.${envelope.code}`);
    // Guard rejections / 404s never reach the logging interceptor, so
    // count the response here; markHttpCounted keeps handler errors
    // (which reach both) exactly-once.
    if (markHttpCounted(request)) {
      this.metrics?.increment(
        `http.requests.${Math.floor(envelope.statusCode / 100)}xx`,
      );
    }
    if (envelope.statusCode >= 500) {
      this.errorTracking?.capture(exception, {
        requestId,
        method: request.method,
        path: safePath(request.url),
        statusCode: envelope.statusCode,
        errorCode: envelope.code,
      });
      this.logger.error(
        {
          event: 'http.error',
          method: request.method,
          path: safePath(request.url),
          statusCode: envelope.statusCode,
          errorCode: envelope.code,
        },
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    // The per-request timeout middleware may already have sent a 504
    // envelope while the handler kept running; its late throw (or
    // Nest's late response write) lands here. Never double-send.
    if (response.headersSent || response.writableEnded) {
      if (!response.writableEnded) response.end();
      return;
    }
    response.status(envelope.statusCode).json(envelope);
  }
}
