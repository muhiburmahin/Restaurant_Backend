import { HttpStatus } from '@nestjs/common';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';

export function bad(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST);
}

export function assertTimezone(timezone: string | undefined): void {
  if (!timezone) return;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    throw bad(`timezone "${timezone}" is not a valid IANA timezone (for example "America/New_York").`);
  }
}

export function parseDateOnly(value: string, field = 'date'): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw bad(`${field} must be a real calendar date in YYYY-MM-DD format.`);
  }
  return date;
}

export function parseOptionalDateTime(value: string | null | undefined, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw bad(`${field} must be a valid ISO date-time.`);
  }
  return date;
}

export function validateDayHours(day: {
  isClosed?: boolean;
  venueOpen?: string | null;
  venueClose?: string | null;
  kitchenOpen?: string | null;
  kitchenClose?: string | null;
}): void {
  if (day.isClosed) return;
  if (!day.venueOpen || !day.venueClose) {
    throw bad('venueOpen and venueClose are required unless the day is closed (isClosed=true).');
  }
  if (day.venueOpen === day.venueClose) {
    throw bad('venueOpen and venueClose must be different times.');
  }
  if (day.kitchenOpen && day.kitchenClose && day.kitchenOpen === day.kitchenClose) {
    throw bad('kitchenOpen and kitchenClose must be different times.');
  }
  // Round-18C: the kitchen window (defaults: opens/closes with the
  // venue) must sit inside the venue window. A kitchenOpen after
  // venueClose previously read as an overnight kitchen in the live
  // open-status, so guests saw "kitchen open" in the small hours.
  const venueOpen = parseMinutes(day.venueOpen);
  const venueClose = parseMinutes(day.venueClose);
  const kitchenOpen = parseMinutes(day.kitchenOpen) ?? venueOpen;
  const kitchenClose = parseMinutes(day.kitchenClose) ?? venueClose;
  if (venueOpen !== null && venueClose !== null
    && kitchenOpen !== null && kitchenClose !== null) {
    const offset = (t: number) => (t - venueOpen + 1440) % 1440;
    const venueSpan = offset(venueClose);
    const kitchenStart = offset(kitchenOpen);
    const kitchenEnd = offset(kitchenClose);
    if (kitchenStart >= venueSpan || kitchenEnd > venueSpan || kitchenEnd <= kitchenStart) {
      throw bad('kitchenOpen/kitchenClose must fall within the venue hours (venueOpen to venueClose).');
    }
  }
}

function parseMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * Base for the restaurant-config collaborators (settings / hours /
 * policies / tables). Holds the shared Prisma handle and location
 * resolution; method bodies were moved verbatim from
 * RestaurantConfigService (round-10 split).
 */
export abstract class RestaurantConfigCollaborator {
  constructor(protected readonly prisma: PrismaService) {}

  // ------------------------------------------------------------- resolution
  async resolveLocation(locationId?: string) {
    const location = locationId
      ? await this.prisma.location.findFirst({ where: { id: locationId, deletedAt: null } })
      : ((await this.prisma.location.findFirst({
          where: { isFlagship: true, isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
        })) ??
        (await this.prisma.location.findFirst({
          where: { isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
        })));
    if (!location) throw AppError.notFound('Restaurant location');
    return location;
  }

}

/**
 * Round-18C: profile URL fields are served verbatim in the public
 * restaurant payload but had no scheme check (javascript:/data: could
 * be stored). https/http or site-relative only, like CMS content.
 */
export function assertSafePublicUrl(value: unknown, field: string): void {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string') throw bad(`${field} must be a URL string.`);
  const trimmed = value.trim();
  // eslint-disable-next-line no-control-regex -- intentional control-char rejection
  if (/[\u0000-\u0020]/.test(trimmed)) throw bad(`${field} contains invalid characters.`);
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw bad(`${field} must be an https URL or a site-relative path.`);
  }
  if (!['https:', 'http:'].includes(url.protocol)) {
    throw bad(`${field} must use https (or http) — other schemes are not allowed.`);
  }
}
