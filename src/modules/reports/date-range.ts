import { validationError } from '../audit-logs/shared.util';
import { isValidDateString } from '../reservations/reservation-engine';
import { restaurantTimezone } from '../../config/brand';

/** Historical fallback; live default resolves via restaurantTimezone(). */
export const RESTAURANT_TIMEZONE = 'America/New_York';

export type RangePreset = 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'month' | 'custom';

/** Hard cap on any report span so a custom range cannot scan years. */
export const MAX_RANGE_DAYS = 366;

export interface ResolvedRange {
  preset: RangePreset;
  timezone: string;
  /** Inclusive start instant (UTC). */
  from: Date;
  /** Exclusive end instant (UTC). */
  to: Date;
  localFrom: string;
  localToExclusive: string;
  /**
   * Equal-duration window immediately before `from` (same length in ms,
   * ending where the current range starts) — NOT the previous calendar
   * week/month: for the `month` preset it is the same number of days
   * before the 1st, which may start mid-previous-month.
   */
  previous: { from: Date; to: Date };
}

/** Offset (ms) of `timeZone` from UTC at the given instant. */
export function timezoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'), get('month') - 1, get('day'),
    get('hour') % 24, get('minute'), get('second'),
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** UTC instant of local midnight on `localDate` (YYYY-MM-DD) in `timeZone`. DST-safe. */
export function zonedMidnightUtc(localDate: string, timeZone: string = restaurantTimezone()): Date {
  const [y, m, d] = localDate.split('-').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!);
  let utc = guess - timezoneOffsetMs(new Date(guess), timeZone);
  // Refine once: the offset at the guessed instant can differ across a DST jump.
  utc = guess - timezoneOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

export function localDateString(instant: Date, timeZone: string = restaurantTimezone()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function addLocalDays(localDate: string, days: number): string {
  const [y, m, d] = localDate.split('-').map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d! + days));
  return date.toISOString().slice(0, 10);
}

/** True only for real calendar dates (2026-02-31 is a 400, not Mar 3). */
export const isRealDateOnly = isValidDateString;

/**
 * Resolve a preset/custom range. Precedence (round 20A, documented —
 * behaviour unchanged): an explicit non-custom `preset` WINS and any
 * `from`/`to` supplied alongside it are silently ignored; `from`/`to`
 * are used only when preset is 'custom' or omitted (omitted + from/to
 * implies 'custom', omitted alone defaults to 'today' here — exports
 * pass their own '30d' default). Callers echo the resolved preset and
 * local dates, so clients can see which window was actually used.
 */
export function resolveRange(params: {
  preset?: string;
  from?: string;
  to?: string;
  now?: Date;
  timeZone?: string;
}): ResolvedRange {
  const timeZone = params.timeZone ?? restaurantTimezone();
  const now = params.now ?? new Date();
  const today = localDateString(now, timeZone);
  const preset = (params.preset ?? (params.from || params.to ? 'custom' : 'today')) as RangePreset;
  if (!['today', 'yesterday', '7d', '30d', '90d', 'month', 'custom'].includes(preset)) {
    throw validationError(
      `Unknown range preset "${preset}". Use today, yesterday, 7d, 30d, 90d, month or custom.`,
      'range',
    );
  }
  let localFrom: string;
  let localToExclusive: string;
  switch (preset) {
    case 'today':
      localFrom = today;
      localToExclusive = addLocalDays(today, 1);
      break;
    case 'yesterday':
      localFrom = addLocalDays(today, -1);
      localToExclusive = today;
      break;
    case '7d':
      localFrom = addLocalDays(today, -6);
      localToExclusive = addLocalDays(today, 1);
      break;
    case '30d':
      localFrom = addLocalDays(today, -29);
      localToExclusive = addLocalDays(today, 1);
      break;
    case '90d':
      localFrom = addLocalDays(today, -89);
      localToExclusive = addLocalDays(today, 1);
      break;
    case 'month':
      localFrom = `${today.slice(0, 8)}01`;
      localToExclusive = addLocalDays(today, 1);
      break;
    case 'custom': {
      if (!params.from || !isRealDateOnly(params.from)) {
        throw validationError('from is required for a custom range and must be a real date (YYYY-MM-DD).', 'from');
      }
      if (!params.to || !isRealDateOnly(params.to)) {
        throw validationError('to is required for a custom range and must be a real date (YYYY-MM-DD).', 'to');
      }
      if (params.from > params.to) {
        throw validationError('from must be on or before to.', 'from');
      }
      // Round 19A: the exclusive bound for 9999-12-31 is 10000-01-01,
      // which the YYYY-MM-DD contract (and addLocalDays' slice) cannot
      // represent — it produced an Invalid Date / 500 downstream.
      if (params.to === '9999-12-31') {
        throw validationError(
          'to 9999-12-31 exceeds the maximum representable range end (9999-12-30).',
          'to',
        );
      }
      const spanDays =
        (Date.parse(`${params.to}T00:00:00Z`) - Date.parse(`${params.from}T00:00:00Z`)) / 86400000 + 1;
      if (spanDays > MAX_RANGE_DAYS) {
        throw validationError(
          `Custom range spans ${spanDays} days; the maximum is ${MAX_RANGE_DAYS} days. Narrow the range.`,
          'to',
        );
      }
      localFrom = params.from;
      localToExclusive = addLocalDays(params.to, 1);
      break;
    }
  }
  const from = zonedMidnightUtc(localFrom, timeZone);
  const to = zonedMidnightUtc(localToExclusive, timeZone);
  const lengthMs = to.getTime() - from.getTime();
  return {
    preset,
    timezone: timeZone,
    from,
    to,
    localFrom,
    localToExclusive,
    previous: { from: new Date(from.getTime() - lengthMs), to: from },
  };
}
