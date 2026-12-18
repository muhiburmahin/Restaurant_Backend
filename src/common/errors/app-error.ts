import { HttpException, HttpStatus } from '@nestjs/common';

/** Stable machine-readable error codes returned in the error envelope. */
export const ErrorCodes = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  TOKEN_INVALID: 'TOKEN_INVALID',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  INTEGRATION_NOT_CONFIGURED: 'INTEGRATION_NOT_CONFIGURED',
  DATABASE_UNAVAILABLE: 'DATABASE_UNAVAILABLE',
  PAYMENT_PROVIDER_ERROR: 'PAYMENT_PROVIDER_ERROR',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  BAD_GATEWAY: 'BAD_GATEWAY',
  GATEWAY_TIMEOUT: 'GATEWAY_TIMEOUT',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  THIRD_PARTY_ERROR: 'THIRD_PARTY_ERROR',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

/**
 * Typed application error. Throw this (not bare strings) so the global
 * filter can emit the error envelope { success:false, statusCode, code,
 * errorCode, message, details?, requestId, path, timestamp }.
 * `code` is the original field; `errorCode` is its alias (round 8) —
 * both always carry the same value so either client convention works.
 */
export class AppError extends HttpException {
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(
    code: ErrorCode,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    details?: unknown,
  ) {
    super(message, status);
    this.code = code;
    this.details = details;
  }

  static notFound(resource = 'Resource'): AppError {
    return new AppError(
      ErrorCodes.NOT_FOUND,
      `${resource} was not found.`,
      HttpStatus.NOT_FOUND,
    );
  }

  static conflict(message: string, details?: unknown): AppError {
    return new AppError(ErrorCodes.CONFLICT, message, HttpStatus.CONFLICT, details);
  }

  static forbidden(message = 'You do not have permission to do this.'): AppError {
    return new AppError(ErrorCodes.FORBIDDEN, message, HttpStatus.FORBIDDEN);
  }

  static unauthorized(message = 'Authentication is required.'): AppError {
    return new AppError(ErrorCodes.UNAUTHORIZED, message, HttpStatus.UNAUTHORIZED);
  }
}
