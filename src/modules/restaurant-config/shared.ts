import { HttpStatus, Logger } from '@nestjs/common';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { PrismaService } from '../../database/prisma.service';
import { writeAudit as writeAuditRedacted } from '../audit-logs/shared.util';

/**
 * Shared helpers for Worker D modules (restaurant-config, menu,
 * promotions, public-content, media). Kept inside restaurant-config
 * because common/ is owned by the foundation worker; sibling modules
 * import from here. Pure functions + best-effort audit writes only —
 * no Nest providers, so no cross-module DI coupling.
 */

const auditLogger = new Logger('AuditLog');

/**
 * Audit log on sensitive admin writes. Best-effort by design: the
 * business write has already committed when this runs, so an audit
 * failure is logged loudly instead of returning a 500 for a change
 * that actually applied. Delegates to the audit-logs writer so
 * before/after snapshots are redacted identically everywhere
 * (round-6: this copy previously stored snapshots unredacted).
 * (Transactional-outbox flows such as the contact form write their
 * outbox row inside the business transaction and do not rely on
 * this helper.)
 */
export async function writeAudit(
  prisma: PrismaService,
  params: {
    actorId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  try {
    await writeAuditRedacted(prisma, params);
  } catch (err) {
    auditLogger.error(
      `Audit write failed for ${params.action} ${params.entityType}/${params.entityId ?? '-'}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

/**
 * Round-18C: auto-slug for a create whose name has no Latin letters or
 * digits (symbols, non-Latin script) slugified to '' and was stored as
 * an empty slug — unaddressable publicly and colliding on the second
 * such row. Require an explicit slug instead of inventing one.
 */
export function slugFromName(name: string): string {
  const slug = slugify(name);
  if (!slug) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'slug is required when the name contains no letters or numbers a slug can be built from.',
      HttpStatus.BAD_REQUEST,
      { field: 'slug' },
    );
  }
  return slug;
}

export { SLUG_PATTERN } from '../../common/dto/validators';

/** "17:00" -> 1020. Returns null for anything that is not HH:MM 24h. */
export function parseTimeToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Is `minutes` (local wall-clock) inside [start, end)?
 * end <= start means the window crosses midnight (17:00-02:00).
 * start === end is treated as a full-day window only when explicitly
 * allowed by the caller; here it matches nothing except via overnight
 * logic, so callers validate start !== end for schedules.
 */
export function isWithinWindow(minutes: number, start: number, end: number): boolean {
  if (end > start) return minutes >= start && minutes < end;
  // Overnight window, e.g. 17:00 -> 02:00.
  return minutes >= start || minutes < end;
}

export interface ZonedParts {
  /** YYYY-MM-DD in the target timezone. */
  date: string;
  /** 0=Sunday ... 6=Saturday, in the target timezone. */
  dayOfWeek: number;
  /** Minutes since local midnight. */
  minutes: number;
  /** HH:MM local wall-clock. */
  time: string;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Wall-clock parts of an instant in an IANA timezone, via Intl (the
 * platform tz database handles DST transitions; no offset maths here,
 * which is exactly where DST bugs come from).
 */
export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    dayOfWeek: WEEKDAY_INDEX[get('weekday')] ?? 0,
    minutes: hour * 60 + minute,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/** YYYY-MM-DD of a @db.Date value (stored at UTC midnight). */
export function dateOnlyString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function versionConflict(entity: string): AppError {
  return new AppError(
    ErrorCodes.VERSION_CONFLICT,
    `${entity} was changed by someone else. Reload and try again.`,
    HttpStatus.CONFLICT,
  );
}

/** Strip undefined keys so PATCH DTOs never null out untouched fields. */
export type DefinedOnly<T> = { [K in keyof T]-?: Exclude<T[K], undefined> };

export function definedOnly<T extends object>(obj: T): DefinedOnly<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (value !== undefined) out[key] = value;
  }
  return out as DefinedOnly<T>;
}
