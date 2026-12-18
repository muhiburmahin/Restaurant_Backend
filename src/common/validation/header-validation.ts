import { HttpStatus } from '@nestjs/common';
import { AppError, ErrorCodes } from '../errors/app-error';

/**
 * Validation for the request headers this API actually reads
 * (round 8). Header values land in database keys, lookup comparisons
 * and logs, so each one gets an explicit format instead of "any
 * string up to the parser limit":
 *
 *   - x-request-id: charset-validated in RequestIdMiddleware
 *     (invalid values are replaced with a fresh UUID, never echoed).
 *   - Idempotency-Key: validateIdempotencyKey() below, enforced by
 *     IdempotencyInterceptor on @Idempotent routes.
 *   - x-reservation-phone / x-waitlist-phone: guest lookup phones,
 *     validateGuestPhoneHeader() below, enforced by the two guest
 *     lookup controllers.
 *   - Authorization: format-checked by AuthGuard (Bearer token).
 * Error messages never echo the offending header value (a phone number
 * is PII; an idempotency key is a replay credential).
 */

export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/**
 * Idempotency-Key format: 1–128 chars, starting alphanumeric, then
 * letters/digits and `. _ ~ : -`. Covers UUIDs, ULIDs and prefixed
 * client keys (`order-2026-…`) while rejecting whitespace/control/
 * punctuation soup that would make a poor database key.
 */
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$/;

export function isValidIdempotencyKey(key: string): boolean {
  return IDEMPOTENCY_KEY_RE.test(key);
}

/** Throws the standard 400 VALIDATION_ERROR envelope for a bad key. */
export function assertValidIdempotencyKey(key: string): void {
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
      HttpStatus.BAD_REQUEST,
      { field: 'Idempotency-Key' },
    );
  }
  if (!isValidIdempotencyKey(key)) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'Idempotency-Key must start with a letter or digit and contain ' +
        'only letters, digits and the characters . _ ~ : - (a UUID is ideal).',
      HttpStatus.BAD_REQUEST,
      { field: 'Idempotency-Key' },
    );
  }
}

/**
 * Guest lookup phone header (x-reservation-phone / x-waitlist-phone).
 * Returns the trimmed value, or undefined when the header is absent /
 * blank (callers then fall back to the deprecated query phone).
 * A present-but-malformed value is a 400 naming the header — silently
 * treating it as "no match" would look like a wrong booking code.
 * Accepted shape mirrors the body phone rules: digits with optional
 * leading +, spaces and ( ) - formatting, 7–15 digits, max 25 chars.
 */
export function validateGuestPhoneHeader(
  value: string | undefined,
  headerName: 'x-reservation-phone' | 'x-waitlist-phone',
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const digits = trimmed.replace(/\D/g, '');
  const shapeOk =
    trimmed.length <= 25 &&
    /^\+?[0-9\s().-]+$/.test(trimmed) &&
    digits.length >= 7 &&
    digits.length <= 15;
  if (!shapeOk) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `${headerName} must be a phone number of 7 to 15 digits, ` +
        'optionally starting with + and using spaces, parentheses or hyphens.',
      HttpStatus.BAD_REQUEST,
      { field: headerName },
    );
  }
  return trimmed;
}
