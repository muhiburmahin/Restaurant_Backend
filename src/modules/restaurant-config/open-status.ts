import {
  dateOnlyString,
  parseTimeToMinutes,
  zonedParts,
} from './shared';

export interface DayHours {
  isClosed: boolean;
  venueOpen: string | null;
  venueClose: string | null;
  kitchenOpen: string | null;
  kitchenClose: string | null;
}

export interface OpeningHourRow extends DayHours {
  dayOfWeek: number;
}

export interface SpecialDateRow {
  date: Date;
  label: string;
  isClosed: boolean;
  venueOpen: string | null;
  venueClose: string | null;
  kitchenClose: string | null;
  note: string | null;
}

export type OpenStatusCode = 'OPEN' | 'KITCHEN_CLOSED' | 'CLOSED';

export interface OpenStatus {
  status: OpenStatusCode;
  isOpen: boolean;
  kitchenOpen: boolean;
  timezone: string;
  localDate: string;
  localTime: string;
  dayOfWeek: number;
  /** Effective hours for the local date (special date wins). */
  today: DayHours & { label: string | null; isSpecialDate: boolean };
  /** Human line for the live status strip, e.g. "Open now · kitchen until 22:00". */
  message: string;
}

function effectiveDay(
  localDate: string,
  dayOfWeek: number,
  hours: OpeningHourRow[],
  specials: SpecialDateRow[],
): DayHours & { label: string | null; isSpecialDate: boolean } {
  const special = specials.find((s) => dateOnlyString(s.date) === localDate);
  if (special) {
    const regular = hours.find((h) => h.dayOfWeek === dayOfWeek);
    return {
      isClosed: special.isClosed,
      venueOpen: special.venueOpen ?? regular?.venueOpen ?? null,
      venueClose: special.venueClose ?? regular?.venueClose ?? null,
      // Kitchen opens with the special venue opening when that is
      // earlier than the regular kitchen opening (e.g. holiday lunch).
      kitchenOpen: (() => {
        const regularKitchen = regular?.kitchenOpen ?? regular?.venueOpen ?? null;
        if (!special.venueOpen) return regularKitchen;
        if (!regularKitchen) return special.venueOpen;
        const a = parseTimeToMinutes(special.venueOpen) ?? 0;
        const b = parseTimeToMinutes(regularKitchen) ?? 0;
        return a < b ? special.venueOpen : regularKitchen;
      })(),
      kitchenClose: special.kitchenClose ?? regular?.kitchenClose ?? null,
      label: special.label,
      isSpecialDate: true,
    };
  }
  const regular = hours.find((h) => h.dayOfWeek === dayOfWeek);
  if (!regular) {
    return {
      isClosed: true,
      venueOpen: null,
      venueClose: null,
      kitchenOpen: null,
      kitchenClose: null,
      label: null,
      isSpecialDate: false,
    };
  }
  return { ...regular, label: null, isSpecialDate: false };
}

/**
 * Live open/closed + kitchen status in the restaurant timezone.
 *
 * Rules:
 * - A SpecialDate for the local date overrides the weekly OpeningHour.
 * - Venue and kitchen windows are separate; kitchen defaults to the
 *   venue window when its own times are unset.
 * - Windows crossing midnight (close <= open, e.g. 17:00-02:00) stay
 *   open past midnight; the early-morning spill is attributed to the
 *   previous local date's schedule, so 01:00 Saturday still follows
 *   Friday's hours (and Friday's special date, if any).
 * - DST is handled by Intl wall-clock conversion: the instant is
 *   converted to America/New_York wall time, then compared with the
 *   HH:MM windows. Spring-forward/fall-back need no offset maths.
 */
export function computeOpenStatus(params: {
  now: Date;
  timezone: string;
  hours: OpeningHourRow[];
  specialDates: SpecialDateRow[];
}): OpenStatus {
  const { now, timezone, hours, specialDates } = params;
  const local = zonedParts(now, timezone);
  const today = effectiveDay(local.date, local.dayOfWeek, hours, specialDates);

  const evaluate = (day: DayHours, minutes: number, spillOnly: boolean) => {
    if (day.isClosed) return { venue: false, kitchen: false };
    const vOpen = parseTimeToMinutes(day.venueOpen);
    const vClose = parseTimeToMinutes(day.venueClose);
    if (vOpen === null || vClose === null) return { venue: false, kitchen: false };
    // For yesterday's schedule only the past-midnight spill counts.
    // For today's schedule an overnight window (17:00-02:00) covers
    // only its evening portion today; the early-morning portion
    // belongs to YESTERDAY's schedule and is evaluated as spill —
    // otherwise today being overnight would mask yesterday's early
    // close / closed special date at 01:00.
    const inTodayWindow = (start: number, end: number) =>
      end > start ? minutes >= start && minutes < end : minutes >= start;
    const venue = spillOnly
      ? vClose <= vOpen && minutes < vClose
      : inTodayWindow(vOpen, vClose);
    const kOpen = parseTimeToMinutes(day.kitchenOpen) ?? vOpen;
    const kClose = parseTimeToMinutes(day.kitchenClose) ?? vClose;
    const kitchen = spillOnly
      ? kClose <= kOpen && minutes < kClose
      : inTodayWindow(kOpen, kClose);
    return { venue, kitchen: venue && kitchen };
  };

  const todayEval = evaluate(today, local.minutes, false);
  let { venue, kitchen } = todayEval;
  // The day whose hours are actually in force (yesterday during
  // past-midnight spill, including yesterday's special date).
  let activeDay: DayHours & { label: string | null; isSpecialDate: boolean } = today;
  if (!venue || !kitchen) {
    // Yesterday in local time: step back 12h of absolute time from a
    // midday-ish anchor is unreliable around DST, so derive the
    // previous local date arithmetically from today's date string.
    // Spill is OR-ed in per surface: yesterday's kitchen can still be
    // open at 00:30 even when today's venue already opened at 00:00
    // with a later kitchen start.
    const [y, m, d] = local.date.split('-').map(Number);
    const prev = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) - 1));
    const prevDate = prev.toISOString().slice(0, 10);
    const prevDow = (local.dayOfWeek + 6) % 7;
    const yesterday = effectiveDay(prevDate, prevDow, hours, specialDates);
    const spill = evaluate(yesterday, local.minutes, true);
    if (spill.kitchen && !kitchen) {
      kitchen = true;
      venue = true;
      activeDay = yesterday;
    } else if (spill.venue && !venue) {
      venue = true;
      activeDay = yesterday;
    }
  }

  const status: OpenStatusCode = !venue
    ? 'CLOSED'
    : kitchen
      ? 'OPEN'
      : 'KITCHEN_CLOSED';

  const message =
    status === 'OPEN'
      ? `Open now${activeDay.kitchenClose ? ` · kitchen until ${activeDay.kitchenClose}` : ''}`
      : status === 'KITCHEN_CLOSED'
        ? `Open now · kitchen closed${activeDay.venueClose ? ` · bar until ${activeDay.venueClose}` : ''}`
        : today.isClosed
          ? today.label
            ? `Closed today (${today.label})`
            : 'Closed today'
          : today.venueOpen
            ? `Closed · opens ${today.venueOpen}`
            : 'Closed';

  return {
    status,
    isOpen: venue,
    kitchenOpen: kitchen,
    timezone,
    localDate: local.date,
    localTime: local.time,
    dayOfWeek: local.dayOfWeek,
    today,
    message,
  };
}
