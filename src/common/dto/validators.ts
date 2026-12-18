import { Matches } from 'class-validator';

/**
 * Shared DTO patterns (round-6 dedupe: the slug regex was copy-pasted
 * into five files and the HH:MM decorator factory into two).
 * Per-module slug *messages* keep their own example slug.
 */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** @MatchesTime('venueOpen') — 24-hour HH:MM with a field-level message. */
export function MatchesTime(field: string): PropertyDecorator {
  return Matches(TIME_PATTERN, {
    message: `${field} must be a 24-hour time in HH:MM format (for example "17:00")`,
  });
}
