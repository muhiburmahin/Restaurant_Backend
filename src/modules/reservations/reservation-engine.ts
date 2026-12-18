/**
 * Pure reservation-engine maths (unit-tested, no database):
 *  - America/New_York (or any IANA zone) wall-clock <-> UTC conversion
 *    that is DST-safe: spring-forward gap times are reported as
 *    non-existent, fall-back ambiguous times resolve to the FIRST
 *    occurrence.
 *  - Slot generation from service periods / opening hours.
 *  - Deposit rule ($25/guest for parties at/above the threshold and for
 *    deposit areas such as Chef's Counter — values come from policy).
 *  - Best-fit table assignment, including configured combinations:
 *    smallest sufficient capacity wins, single tables beat combinations
 *    at equal waste, so large tables stay free for large parties.
 *  - Cancellation / deposit-forfeit policy evaluation.
 */

import { codeRef, restaurantTimezone } from '../../config/brand';

/** Historical fallback; live default resolves via restaurantTimezone(). */
export const DEFAULT_TIMEZONE = 'America/New_York';

// ---------------------------------------------------------- time helpers

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** 0=Sunday ... 6=Saturday for a YYYY-MM-DD calendar date. */
export function dayOfWeekOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function timeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

export function minutesToTime(minutes: number): string {
  const wrapped = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function zonedParts(instant: Date, timeZone: string): {
  year: number; month: number; day: number; hour: number; minute: number; second: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'), month: get('month'), day: get('day'),
    hour: get('hour') % 24, minute: get('minute'), second: get('second'),
  };
}

/** Offset of `timeZone` at `instant`, in ms (local = utc + offset). */
function tzOffsetMs(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

export interface ZonedConversion {
  utc: Date;
  /** false when the wall-clock time never occurs (DST spring-forward gap). */
  exists: boolean;
  /** true when the wall-clock time occurs twice (DST fall-back). */
  ambiguous: boolean;
}

/**
 * Convert a local wall-clock date+time in `timeZone` to a UTC instant.
 * Gap times (e.g. 02:30 on spring-forward day) return exists=false and
 * the instant shifted forward past the gap; callers must not book them.
 * Ambiguous times (01:30 on fall-back day) resolve to the first
 * (daylight) occurrence.
 */
export function zonedTimeToUtc(date: string, time: string, timeZone: string = restaurantTimezone()): ZonedConversion {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi);
  let utcMs = wallAsUtc - tzOffsetMs(new Date(wallAsUtc), timeZone);
  // Refine once: the offset at the first guess can differ across a
  // transition boundary.
  utcMs = wallAsUtc - tzOffsetMs(new Date(utcMs), timeZone);

  const roundTrip = zonedParts(new Date(utcMs), timeZone);
  const matches =
    roundTrip.year === y && roundTrip.month === mo && roundTrip.day === d &&
    roundTrip.hour === h && roundTrip.minute === mi;
  if (!matches) {
    // Spring-forward gap: shift forward by the size of the gap so the
    // returned instant is the first real time at/after the request.
    const actualAsUtc = Date.UTC(
      roundTrip.year, roundTrip.month - 1, roundTrip.day, roundTrip.hour, roundTrip.minute,
    );
    const shifted = utcMs + (wallAsUtc - actualAsUtc);
    return { utc: new Date(shifted), exists: false, ambiguous: false };
  }
  // Ambiguous if the same wall time also maps an hour later.
  const laterParts = zonedParts(new Date(utcMs + 3_600_000), timeZone);
  const ambiguous =
    laterParts.year === y && laterParts.month === mo && laterParts.day === d &&
    laterParts.hour === h && laterParts.minute === mi;
  return { utc: new Date(utcMs), exists: true, ambiguous };
}

/** Local calendar date (YYYY-MM-DD) of an instant in `timeZone`. */
export function localDateOf(instant: Date, timeZone: string = restaurantTimezone()): string {
  const p = zonedParts(instant, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Local wall-clock HH:MM of an instant in `timeZone`. */
export function localTimeOf(instant: Date, timeZone: string = restaurantTimezone()): string {
  const p = zonedParts(instant, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/**
 * Add calendar months to an instant, preserving the local wall-clock
 * date/time in `timeZone` (so a 12:00 EST issue expires 12:00 EDT after
 * a DST change, not 13:00). The day clamps to the target month's last
 * day (Jan 31 + 1 month = Feb 28/29). A target wall time inside the
 * spring-forward gap shifts forward past the gap.
 */
export function addMonthsZoned(
  instant: Date,
  months: number,
  timeZone: string = restaurantTimezone(),
): Date {
  const p = zonedParts(instant, timeZone);
  const totalMonths = p.year * 12 + (p.month - 1) + months;
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(p.day, lastDay);
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const time = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  const conv = zonedTimeToUtc(date, time, timeZone);
  return new Date(
    conv.utc.getTime() + p.second * 1000 + instant.getMilliseconds(),
  );
}

// ------------------------------------------------------------- policies

export interface ReservationPolicyValues {
  bookingWindowDays: number;
  minAdvanceMinutes: number;
  maxOnlinePartySize: number;
  minPartySize: number;
  depositPerGuestCents: number;
  depositPartyThreshold: number;
  depositAreaSlugs: string[];
  graceMinutes: number;
  slotIntervalMinutes: number;
  defaultDurationMinutes: number;
  waitlistHoldMinutes: number;
  waitlistExtensionMinutes: number;
}

export const DEFAULT_POLICY: ReservationPolicyValues = {
  bookingWindowDays: 30,
  minAdvanceMinutes: 60,
  maxOnlinePartySize: 8,
  minPartySize: 1,
  depositPerGuestCents: 2500,
  depositPartyThreshold: 6,
  depositAreaSlugs: ['chefs-counter'],
  graceMinutes: 15,
  slotIntervalMinutes: 15,
  defaultDurationMinutes: 105,
  waitlistHoldMinutes: 10,
  waitlistExtensionMinutes: 5,
};

/**
 * Deposit rule: per-guest deposit when the party is at/above the
 * threshold OR the chosen area requires a deposit (Chef's Counter).
 */
export function depositForParty(
  partySize: number,
  areaSlug: string | null | undefined,
  areaRequiresDeposit: boolean,
  policy: Pick<ReservationPolicyValues, 'depositPerGuestCents' | 'depositPartyThreshold' | 'depositAreaSlugs'>,
): number {
  // Round-10: sanitize policy/party inputs — a fractional party, a
  // 0 threshold (every party charged) or a negative per-guest amount
  // (negative deposit = money created) must never reach a booking.
  const party = Math.max(0, Math.trunc(partySize) || 0);
  const threshold =
    Number.isInteger(policy.depositPartyThreshold) && policy.depositPartyThreshold >= 1
      ? policy.depositPartyThreshold
      : DEFAULT_POLICY.depositPartyThreshold;
  const perGuest = Math.max(0, Math.trunc(policy.depositPerGuestCents) || 0);
  const largeParty = party >= threshold;
  const depositArea =
    areaRequiresDeposit || (areaSlug != null && policy.depositAreaSlugs.includes(areaSlug));
  return largeParty || depositArea ? perGuest * party : 0;
}

export interface CancellationEvaluation {
  freeCancellation: boolean;
  /** Deposit cents forfeited if cancelled now (0 when free / no deposit). */
  forfeitCents: number;
  /** Deposit cents refundable if cancelled now. */
  refundableCents: number;
  freeCancelDeadline: Date;
}

export function evaluateCancellation(params: {
  now: Date;
  startsAt: Date;
  freeCancelHours: number;
  depositPaidCents: number;
}): CancellationEvaluation {
  const freeCancelHours = Math.max(0, params.freeCancelHours || 0);
  const paid = Math.max(0, Math.trunc(params.depositPaidCents) || 0);
  const deadline = new Date(params.startsAt.getTime() - freeCancelHours * 3_600_000);
  const free = params.now.getTime() <= deadline.getTime();
  return {
    freeCancellation: free,
    forfeitCents: free ? 0 : paid,
    refundableCents: free ? paid : 0,
    freeCancelDeadline: deadline,
  };
}

// ---------------------------------------------------------------- slots

export interface ServiceWindow {
  name: string;
  /** Local HH:MM first seating. */
  startTime: string;
  /** Local HH:MM last seating (inclusive). */
  lastSeatingTime: string;
  slotIntervalMinutes: number;
  durationMinutes: number;
  maxCoversPerSlot: number | null;
  /** 1 when the whole window sits after midnight of the service date. */
  startDayOffset?: number;
}

export interface GeneratedSlot {
  time: string; // local HH:MM
  startsAt: Date; // UTC instant
  endsAt: Date;
  serviceName: string;
  durationMinutes: number;
  maxCoversPerSlot: number | null;
}

/**
 * Generate bookable slot start times for one local date. Windows whose
 * last seating is after midnight (e.g. 00:30) roll into the next local
 * date; DST-gap times are skipped, never shifted into a duplicate slot.
 */
export function generateSlots(
  date: string,
  windows: ServiceWindow[],
  timeZone: string = restaurantTimezone(),
): GeneratedSlot[] {
  const byStart = new Map<number, GeneratedSlot>();
  for (const window of windows) {
    const startMin = timeToMinutes(window.startTime) + (window.startDayOffset ?? 0) * 1440;
    let lastMin = timeToMinutes(window.lastSeatingTime) + (window.startDayOffset ?? 0) * 1440;
    if (lastMin < startMin) lastMin += 1440; // seating past midnight
    const interval = Math.max(5, window.slotIntervalMinutes);
    for (let t = startMin; t <= lastMin; t += interval) {
      const slotDate = addDays(date, Math.floor(t / 1440));
      const time = minutesToTime(t);
      const conv = zonedTimeToUtc(slotDate, time, timeZone);
      if (!conv.exists) continue; // DST gap: this wall time never happens
      const key = conv.utc.getTime();
      if (byStart.has(key)) continue;
      // Period duration is admin/DB data: clamp to the policy range
      // so a negative/absurd value can never yield endsAt <= startsAt
      // (occupancy windows, exclusion constraint) or block a table
      // for days.
      const durationMinutes = clampPolicyNumber(
        window.durationMinutes, DEFAULT_POLICY.defaultDurationMinutes, 15, 600,
      );
      byStart.set(key, {
        time,
        startsAt: conv.utc,
        endsAt: new Date(conv.utc.getTime() + durationMinutes * 60_000),
        serviceName: window.name,
        durationMinutes,
        maxCoversPerSlot: window.maxCoversPerSlot,
      });
    }
  }
  return [...byStart.values()].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

// ------------------------------------------------------- table assignment

export interface TableCandidate {
  id: string;
  label: string;
  seats: number;
  minSeats: number | null;
  maxSeats: number | null;
  isCombinable: boolean;
  areaId: string;
  areaSlug: string;
  areaSortOrder: number;
}

export interface CombinationCandidate {
  id: string;
  name: string;
  areaId: string | null;
  minParty: number;
  maxParty: number;
  memberTableIds: string[];
}

export interface Assignment {
  tableIds: string[];
  areaId: string;
  areaSlug: string;
  capacity: number;
  /** Seats wasted by this assignment (capacity - partySize). */
  waste: number;
  combinationId: string | null;
}

/**
 * Best-fit assignment. `busyTableIds` are tables with an overlapping
 * blocking reservation. Returns null when nothing fits — the caller
 * then offers the waitlist instead of overbooking.
 */
export function assignBestFit(params: {
  partySize: number;
  tables: TableCandidate[];
  combinations: CombinationCandidate[];
  busyTableIds: ReadonlySet<string>;
  /** Restrict to one area when the guest picked an area. */
  areaSlug?: string | null;
}): Assignment | null {
  const { partySize, tables, combinations, busyTableIds, areaSlug } = params;
  const byId = new Map(tables.map((t) => [t.id, t]));
  const candidates: Assignment[] = [];

  for (const table of tables) {
    if (areaSlug && table.areaSlug !== areaSlug) continue;
    if (busyTableIds.has(table.id)) continue;
    const capacity = table.maxSeats ?? table.seats;
    const min = table.minSeats ?? 1;
    if (partySize > capacity || partySize < min) continue;
    candidates.push({
      tableIds: [table.id],
      areaId: table.areaId,
      areaSlug: table.areaSlug,
      capacity,
      waste: capacity - partySize,
      combinationId: null,
    });
  }

  for (const combo of combinations) {
    if (partySize < combo.minParty || partySize > combo.maxParty) continue;
    // A combination listing one table twice must not double-count its
    // seats (or write two blocking rows for the same table).
    if (new Set(combo.memberTableIds).size !== combo.memberTableIds.length) continue;
    const members = combo.memberTableIds
      .map((id) => byId.get(id))
      .filter((t): t is TableCandidate => Boolean(t));
    if (members.length !== combo.memberTableIds.length || members.length < 2) continue;
    if (members.some((t) => busyTableIds.has(t.id) || !t.isCombinable)) continue;
    if (areaSlug && members.some((t) => t.areaSlug !== areaSlug)) continue;
    // A combination must live in one area, and its configured areaId must
    // match its tables — otherwise capacity/deposit would be charged to
    // the wrong area.
    if (members.some((t) => t.areaId !== members[0]!.areaId)) continue;
    if (combo.areaId && combo.areaId !== members[0]!.areaId) continue;
    const capacity = members.reduce((sum, t) => sum + (t.maxSeats ?? t.seats), 0);
    if (capacity < partySize) continue;
    const first = members[0]!;
    candidates.push({
      tableIds: members.map((t) => t.id),
      areaId: combo.areaId ?? first.areaId,
      areaSlug: first.areaSlug,
      capacity,
      waste: capacity - partySize,
      combinationId: combo.id,
    });
  }

  candidates.sort((a, b) => {
    if (a.waste !== b.waste) return a.waste - b.waste;
    // Single table beats a combination at equal waste (keeps the other
    // table sellable); then fewer tables; then area order; then label.
    const aCombo = a.combinationId ? 1 : 0;
    const bCombo = b.combinationId ? 1 : 0;
    if (aCombo !== bCombo) return aCombo - bCombo;
    if (a.tableIds.length !== b.tableIds.length) return a.tableIds.length - b.tableIds.length;
    const aArea = byId.get(a.tableIds[0]!)?.areaSortOrder ?? 0;
    const bArea = byId.get(b.tableIds[0]!)?.areaSortOrder ?? 0;
    if (aArea !== bArea) return aArea - bArea;
    return (byId.get(a.tableIds[0]!)?.label ?? '').localeCompare(
      byId.get(b.tableIds[0]!)?.label ?? '',
    );
  });
  return candidates[0] ?? null;
}

/** Half-open [start, end) overlap, matching the DB exclusion constraint. */
export function windowsOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

// ------------------------------------------------------------- contacts

/** Digits-only phone, US country code stripped, for identity matching. */
export function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

export function isPlausiblePhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15;
}

export function phonesMatch(a: string, b: string): boolean {
  return normalizePhone(a) === normalizePhone(b) && normalizePhone(a).length >= 10;
}

// ------------------------------------------------- audit-fix pure helpers

/** Buffer before period/venue end when no explicit last seating is set. */
export const LAST_SEATING_BUFFER_MINUTES = 30;

/** Clamp an untrusted policy number (DB row or JSON setting) to a sane range. */
export function clampPolicyNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export const POLICY_LIMITS: Record<
  Exclude<keyof ReservationPolicyValues, 'depositAreaSlugs'>,
  { min: number; max: number }
> = {
  bookingWindowDays: { min: 1, max: 365 },
  minAdvanceMinutes: { min: 0, max: 10_080 },
  maxOnlinePartySize: { min: 1, max: 100 },
  minPartySize: { min: 1, max: 100 },
  depositPerGuestCents: { min: 0, max: 1_000_000 },
  depositPartyThreshold: { min: 1, max: 200 },
  graceMinutes: { min: 0, max: 240 },
  slotIntervalMinutes: { min: 5, max: 120 },
  defaultDurationMinutes: { min: 15, max: 600 },
  waitlistHoldMinutes: { min: 1, max: 240 },
  waitlistExtensionMinutes: { min: 0, max: 120 },
};

/** Validate/clamp a policy object from JSON settings; unknown keys dropped. */
export function sanitizePolicyJson(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, limits] of Object.entries(POLICY_LIMITS)) {
    if (key in input) {
      out[key] = clampPolicyNumber(
        input[key],
        DEFAULT_POLICY[key as keyof typeof POLICY_LIMITS],
        limits.min,
        limits.max,
      );
    }
  }
  for (const key of ['freeCancelHours'] as const) {
    if (key in input) out[key] = clampPolicyNumber(input[key], 24, 0, 720);
  }
  const areas = input.depositAreas ?? input.depositAreaSlugs;
  if (Array.isArray(areas)) {
    out.depositAreas = areas.filter((a): a is string => typeof a === 'string').slice(0, 50);
  }
  for (const key of ['dressCode', 'childrenPolicy'] as const) {
    if (typeof input[key] === 'string') out[key] = (input[key] as string).slice(0, 500);
  }
  return out;
}

/**
 * Location-specific policy wins over the global (locationId=null) row.
 * (ORDER BY locationId DESC is NULLS FIRST in Postgres, which inverted
 * this; callers should fetch both scopes and pick here, or query in two
 * steps.)
 */
export function pickLocationPolicy<T extends { locationId: string | null }>(
  rows: readonly T[],
  locationId: string,
): T | null {
  return rows.find((r) => r.locationId === locationId) ?? rows.find((r) => r.locationId === null) ?? null;
}

export interface DayHoursInput {
  isClosed: boolean;
  venueOpen: string | null;
  venueClose: string | null;
  kitchenOpen: string | null;
  kitchenClose: string | null;
}
export interface SpecialDayInput {
  isClosed: boolean;
  label?: string | null;
  venueOpen: string | null;
  venueClose: string | null;
  kitchenClose: string | null;
}
export interface ServicePeriodInput {
  name: string;
  startTime: string;
  endTime: string;
  lastSeatingTime: string | null;
  slotIntervalMinutes: number;
  defaultDurationMinutes: number;
  maxCoversPerSlot: number | null;
}

/** Minutes for `time`, unwrapped to be near `anchor` (overnight-aware). */
function nearMinutes(time: string, anchor: number): number {
  let m = timeToMinutes(time);
  while (m < anchor - 720) m += 1440;
  while (m >= anchor + 720) m -= 1440;
  return m;
}

/**
 * Bookable windows for one service date: service periods INTERSECTED
 * with the effective day bounds (special date overrides opening hours
 * field-by-field). Closed means closed — a closed weekday/special date
 * yields no windows even if periods exist (a non-closed special date
 * reopens a closed weekday). Last seating is capped by kitchenClose
 * and venueClose; with no explicit last seating it defaults to period
 * end minus LAST_SEATING_BUFFER_MINUTES.
 */
export function computeServiceWindows(params: {
  special: SpecialDayInput | null;
  opening: DayHoursInput | null;
  periods: readonly ServicePeriodInput[];
  policy: Pick<ReservationPolicyValues, 'slotIntervalMinutes' | 'defaultDurationMinutes'>;
}): { windows: ServiceWindow[]; closedReason: string | null } {
  const { special, opening, periods, policy } = params;
  if (special?.isClosed) {
    return { windows: [], closedReason: special.label || 'Closed for a special date' };
  }
  if (!special && opening?.isClosed) {
    return { windows: [], closedReason: 'Closed on this day' };
  }
  if (special && opening?.isClosed && !special.venueOpen && !special.venueClose && !special.kitchenClose) {
    // A bare special-date label does not reopen a closed weekday.
    return { windows: [], closedReason: special.label || 'Closed on this day' };
  }
  const venueOpen = special?.venueOpen ?? opening?.venueOpen ?? null;
  const kitchenOpen = special?.venueOpen ?? opening?.kitchenOpen ?? venueOpen;
  const boundStartRaw = kitchenOpen ?? venueOpen;
  if (!boundStartRaw && periods.length === 0) {
    return { windows: [], closedReason: 'No opening hours configured for this day' };
  }
  const boundStart = boundStartRaw ? timeToMinutes(boundStartRaw) : null;
  // Effective closes: special overrides regular per field; cap is the
  // earlier of kitchen/venue close (overnight-unwrapped near start).
  const kitchenClose = special?.kitchenClose ?? opening?.kitchenClose ?? null;
  const venueClose = special?.venueClose ?? opening?.venueClose ?? null;
  const anchor = boundStart ?? (periods[0] ? timeToMinutes(periods[0].startTime) : 0);
  const caps = [kitchenClose, venueClose]
    .filter((t): t is string => Boolean(t))
    .map((t) => {
      const m = nearMinutes(t, anchor + 1);
      // A close at/before opening is next-day (round 15: seeded
      // Saturday 11:00-00:00 unwrapped to 0 and closed the whole day,
      // because nearMinutes only shifts by +-12h). The 18h span cap
      // below still rejects genuinely misconfigured hours.
      return m <= anchor ? m + 1440 : m;
    });
  const cap = caps.length ? Math.min(...caps) : null;
  if (cap !== null && boundStart !== null && cap - boundStart > 18 * 60) {
    return { windows: [], closedReason: 'Opening hours are misconfigured for this day' };
  }

  const toWindow = (
    name: string,
    start: number,
    last: number,
    interval: number,
    duration: number,
    maxCovers: number | null,
  ): ServiceWindow | null => {
    if (last < start) return null;
    return {
      name,
      startTime: minutesToTime(start),
      lastSeatingTime: minutesToTime(last),
      slotIntervalMinutes: interval,
      durationMinutes: duration,
      maxCoversPerSlot: maxCovers,
      ...(start >= 1440 ? { startDayOffset: Math.floor(start / 1440) } : {}),
    };
  };

  if (periods.length > 0) {
    const windows: ServiceWindow[] = [];
    for (const p of periods) {
      const pStart = nearMinutes(p.startTime, anchor);
      let pEnd = nearMinutes(p.endTime, pStart + 1);
      if (pEnd <= pStart) pEnd += 1440;
      let last = p.lastSeatingTime
        ? nearMinutes(p.lastSeatingTime, pStart)
        : pEnd - LAST_SEATING_BUFFER_MINUTES;
      if (last < pStart && p.lastSeatingTime) last += 1440;
      const start = boundStart !== null ? Math.max(pStart, boundStart) : pStart;
      if (cap !== null) last = Math.min(last, cap);
      const w = toWindow(
        p.name, start, last,
        p.slotIntervalMinutes || policy.slotIntervalMinutes,
        p.defaultDurationMinutes || policy.defaultDurationMinutes,
        p.maxCoversPerSlot,
      );
      if (w) windows.push(w);
    }
    return {
      windows,
      closedReason: windows.length === 0 ? 'No seatings are available on this day' : null,
    };
  }

  if (boundStart === null || cap === null) {
    return { windows: [], closedReason: 'No opening hours configured for this day' };
  }
  // Last seating derived only from venueClose gets the buffer; an
  // explicit kitchenClose is itself the last-seating bound.
  const last = kitchenClose ? cap : cap - LAST_SEATING_BUFFER_MINUTES;
  const w = toWindow(
    'Service', boundStart, last,
    policy.slotIntervalMinutes, policy.defaultDurationMinutes, null,
  );
  return w
    ? { windows: [w], closedReason: null }
    : { windows: [], closedReason: 'No seatings are available on this day' };
}

/**
 * Resolve a guest-supplied (date, time) to a slot. Availability for
 * service date D advertises past-midnight seatings (e.g. 00:30) whose
 * instant falls on D+1, so create/modify must look at D's windows
 * first, then D-1's (early-morning spill booked under yesterday's
 * service date). Returns the service date that owns the slot.
 */
export function resolveSlot(params: {
  date: string;
  time: string;
  windowsByServiceDate: ReadonlyMap<string, readonly ServiceWindow[]>;
  timeZone: string;
}): { serviceDate: string; slot: GeneratedSlot } | null {
  for (const serviceDate of [params.date, addDays(params.date, -1)]) {
    const windows = params.windowsByServiceDate.get(serviceDate) ?? [];
    const slot = generateSlots(serviceDate, [...windows], params.timeZone).find(
      // Requested date is a SERVICE date: its own windows may spill
      // past midnight (local date = date+1) and that is bookable as
      // advertised. Yesterday's windows, however, may only contribute
      // their past-midnight spill (local date = requested date) —
      // yesterday's EVENING seatings share HH:MM strings, and
      // matching those would book the guest a day early.
      (s) => s.time === params.time
        && (serviceDate === params.date
          || localDateOf(s.startsAt, params.timeZone) === params.date),
    );
    if (slot) return { serviceDate, slot };
  }
  return null;
}

export interface ModifyCancellationEvaluation {
  insideFreeCancelWindow: boolean;
  /** Deposit cents forfeited by this modification. */
  forfeitCents: number;
  /** Paid deposit still credited toward the modified booking. */
  creditCents: number;
}

/**
 * Anti-evasion: moving a booking (different start) inside the
 * free-cancel window is treated like a late cancellation of the
 * original — the paid deposit is forfeited and does not credit the new
 * seating. Reducing party size at the same time forfeits the
 * proportional share. Note-only / increase / outside-window changes
 * forfeit nothing.
 */
export function evaluateModifyCancellation(params: {
  now: Date;
  originalStartsAt: Date;
  newStartsAt: Date;
  originalPartySize: number;
  newPartySize: number;
  freeCancelHours: number;
  depositPaidCents: number;
}): ModifyCancellationEvaluation {
  const deadline =
    params.originalStartsAt.getTime() -
    Math.max(0, params.freeCancelHours || 0) * 3_600_000;
  const inside = params.now.getTime() > deadline;
  const paid = Math.max(0, Math.trunc(params.depositPaidCents) || 0);
  if (!inside || paid === 0) {
    return { insideFreeCancelWindow: inside, forfeitCents: 0, creditCents: paid };
  }
  if (params.newStartsAt.getTime() !== params.originalStartsAt.getTime()) {
    return { insideFreeCancelWindow: true, forfeitCents: paid, creditCents: 0 };
  }
  if (params.newPartySize < params.originalPartySize && params.originalPartySize > 0) {
    // Round-10: round the CREDIT, not the forfeit, so reducing in
    // steps forfeits exactly what one direct reduction forfeits
    // (credit = round(paid * new/old) at every step; rounding the
    // forfeit drifted by a cent against the guest).
    const credit = Math.round(
      (paid * Math.max(0, params.newPartySize)) / params.originalPartySize,
    );
    return {
      insideFreeCancelWindow: true,
      forfeitCents: paid - credit,
      creditCents: credit,
    };
  }
  return { insideFreeCancelWindow: true, forfeitCents: 0, creditCents: paid };
}

/** Deposit-hold deadline / expiry, keyed to holdExpiresAt (not createdAt). */
export function holdDeadline(from: Date, holdMinutes: number): Date {
  return new Date(from.getTime() + holdMinutes * 60_000);
}
export function isHoldExpired(
  r: { status: string; holdExpiresAt: Date | null; createdAt: Date },
  now: Date,
  holdMinutes: number,
): boolean {
  if (r.status !== 'PENDING') return false;
  const deadline = r.holdExpiresAt ?? holdDeadline(r.createdAt, holdMinutes);
  return deadline.getTime() <= now.getTime();
}

const CODE_SUFFIX_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Human reference + unguessable suffix: <PREFIX>-RES-1042-K7QX (EO by default). */
export function formatReservationCode(sequence: number, suffix: string): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 9_999_999) {
    throw new Error(`Reservation code sequence overflow: ${sequence}`);
  }
  const clean = suffix.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (clean.length < 4) throw new Error('Reservation code suffix too short');
  return `${codeRef('RES')}-${String(sequence).padStart(4, '0')}-${clean}`;
}
export function randomCodeSuffix(random: () => number = Math.random): string {
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += CODE_SUFFIX_ALPHABET[Math.floor(random() * CODE_SUFFIX_ALPHABET.length) % CODE_SUFFIX_ALPHABET.length];
  }
  return out;
}
