import { isWithinWindow, parseTimeToMinutes } from '../restaurant-config/shared';

export interface AvailabilityScheduleRow {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isActive: boolean;
}

export interface AvailabilityInput {
  status: string; // LIVE | SOLD_OUT | HIDDEN | ARCHIVED
  availableDays: number[]; // 0-6, empty = every day
  availableFrom: string | null;
  availableTo: string | null;
  schedules: AvailabilityScheduleRow[];
}

export type AvailabilityReason =
  | 'AVAILABLE'
  | 'SOLD_OUT'
  | 'OUTSIDE_SCHEDULE'
  | 'HIDDEN';

export interface AvailabilityResult {
  availableNow: boolean;
  /** 86'd: visible on the menu, marked sold out, not orderable. */
  soldOut: boolean;
  reason: AvailabilityReason;
}

/**
 * "HH:MM" -> minutes, memoised: the public menu evaluates availability
 * for every item, and section schedules are shared across items, so the
 * same strings were re-parsed (regex) per item. Distinct valid values
 * are bounded (1440); the cache clears rather than growing past 2048
 * entries on pathological input.
 */
const parseCache = new Map<string, number | null>();
function parseCached(value: string | null | undefined): number | null {
  if (!value) return parseTimeToMinutes(value);
  let parsed = parseCache.get(value);
  if (parsed === undefined) {
    if (parseCache.size >= 2048) parseCache.clear();
    parsed = parseTimeToMinutes(value);
    parseCache.set(value, parsed);
  }
  return parsed;
}

function scheduleMatches(
  schedules: AvailabilityScheduleRow[],
  dayOfWeek: number,
  minutes: number,
): boolean {
  const prevDay = (dayOfWeek + 6) % 7;
  return schedules.some((s) => {
    if (!s.isActive) return false;
    const start = parseCached(s.startTime);
    const end = parseCached(s.endTime);
    if (start === null || end === null || start === end) return false;
    if (s.dayOfWeek === dayOfWeek && isWithinWindow(minutes, start, end)) {
      // For an overnight window, the after-midnight part belongs to
      // this schedule's day only in the evening portion; the early
      // morning portion is matched via the previous-day branch below.
      if (end > start) return true;
      return minutes >= start;
    }
    // Yesterday's overnight window spilling into this morning.
    if (s.dayOfWeek === prevDay && end <= start && minutes < end) return true;
    return false;
  });
}

/**
 * Menu item availability at a local wall-clock moment.
 * Precedence: HIDDEN/ARCHIVED > SOLD_OUT (86'd) > schedule windows.
 * Explicit MenuAvailabilitySchedule rows (item or its section, merged
 * by the caller) win over the item's availableDays/From/To shorthand.
 */
export function evaluateMenuAvailability(
  item: AvailabilityInput,
  local: { dayOfWeek: number; minutes: number },
): AvailabilityResult {
  if (item.status === 'HIDDEN' || item.status === 'ARCHIVED') {
    return { availableNow: false, soldOut: false, reason: 'HIDDEN' };
  }
  if (item.status === 'SOLD_OUT') {
    return { availableNow: false, soldOut: true, reason: 'SOLD_OUT' };
  }

  const activeSchedules = item.schedules.filter((s) => s.isActive);
  let inWindow: boolean;
  if (activeSchedules.length > 0) {
    inWindow = scheduleMatches(activeSchedules, local.dayOfWeek, local.minutes);
  } else {
    const days = item.availableDays;
    const dayAllowed = (dow: number) => days.length === 0 || days.includes(dow);
    const from = parseCached(item.availableFrom);
    const to = parseCached(item.availableTo);
    if (from === null || to === null) {
      inWindow = dayAllowed(local.dayOfWeek);
    } else if (to > from) {
      inWindow =
        dayAllowed(local.dayOfWeek) &&
        local.minutes >= from &&
        local.minutes < to;
    } else {
      // Overnight shorthand window, e.g. Fri 22:00 -> 02:00.
      const prevDay = (local.dayOfWeek + 6) % 7;
      inWindow =
        (dayAllowed(local.dayOfWeek) && local.minutes >= from) ||
        (dayAllowed(prevDay) && local.minutes < to);
    }
  }

  return inWindow
    ? { availableNow: true, soldOut: false, reason: 'AVAILABLE' }
    : { availableNow: false, soldOut: false, reason: 'OUTSIDE_SCHEDULE' };
}
