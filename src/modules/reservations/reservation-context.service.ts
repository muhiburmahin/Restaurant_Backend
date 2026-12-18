/**
 * Reservation context service — loads the restaurant settings, hours and
 * tables needed before a booking decision, and locks rows so two guests
 * cannot take the same table.
 */
import { HttpStatus } from '@nestjs/common';
import type { Prisma, Reservation } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import {
  DEFAULT_POLICY,
  POLICY_LIMITS,
  addDays,
  assignBestFit,
  clampPolicyNumber,
  computeServiceWindows,
  dayOfWeekOf,
  generateSlots,
  isValidDateString,
  localDateOf,
  phonesMatch,
  pickLocationPolicy,
  resolveSlot,
  sanitizePolicyJson,
  windowsOverlap,
  type Assignment,
  type ReservationPolicyValues,
  type ServiceWindow,
  type TableCandidate,
} from './reservation-engine';
import { CodeAttemptLimiter } from './code-attempt-limiter';
import { restaurantTimezone } from '../../config/brand';
import { reservationNotificationPayload } from './reservation-presenter';
import {
  ACTIVE_STATUSES,
  MAX_ACTIVE_PER_PHONE_PER_SLOT,
  type LocationContext,
} from './reservations.types';

/**
 * Shared booking context for reservations: location/policy loading,
 * service windows + slot resolution, occupancy / table assignment,
 * advisory + row locks, reminder scheduling and guest code+phone
 * verification. Internal collaborator of ReservationsService (the
 * facade constructs it); methods that take a client must be called
 * with the caller's transaction client so lock ordering and
 * in-transaction config reads are preserved exactly.
 */
export class ReservationContextService {
  private readonly codeLimiter: CodeAttemptLimiter;

  constructor(private readonly prisma: PrismaService) {
    this.codeLimiter = new CodeAttemptLimiter(prisma);
  }

  /** Minimal location resolution (id only) so callers can take date
   * locks BEFORE loading full config inside the lock. */
  async resolveLocationId(
    client: PrismaService | Prisma.TransactionClient,
    locationSlug?: string,
  ): Promise<string> {
    const location = await client.location.findFirst({
      where: {
        isActive: true,
        deletedAt: null,
        ...(locationSlug ? { slug: locationSlug } : {}),
      },
      orderBy: [{ isFlagship: 'desc' }, { sortOrder: 'asc' }],
      select: { id: true },
    });
    if (!location) {
      throw new AppError(
        ErrorCodes.NOT_FOUND,
        locationSlug
          ? `Location "${locationSlug}" was not found.`
          : 'No active location is configured.',
        HttpStatus.NOT_FOUND,
        { field: 'locationSlug' },
      );
    }
    return location.id;
  }

  async loadContext(
    client: PrismaService | Prisma.TransactionClient,
    locationSlug?: string,
    locationId?: string,
  ): Promise<LocationContext> {
    const location = await client.location.findFirst({
      where: {
        deletedAt: null,
        ...(locationId ? { id: locationId } : { isActive: true }),
        ...(locationSlug ? { slug: locationSlug } : {}),
      },
      orderBy: [{ isFlagship: 'desc' }, { sortOrder: 'asc' }],
    });
    if (!location) {
      throw new AppError(
        ErrorCodes.NOT_FOUND,
        locationSlug
          ? `Location "${locationSlug}" was not found.`
          : 'No active location is configured.',
        HttpStatus.NOT_FOUND,
        { field: 'locationSlug' },
      );
    }
    const [policyRows, setting, cancellationRows, areas, combos, locSettings] = await Promise.all([
      // Two scopes fetched, location row wins in pickLocationPolicy.
      // (ORDER BY locationId DESC is NULLS FIRST in Postgres and would
      // silently prefer the global row.)
      client.reservationPolicy.findMany({
        where: { isActive: true, OR: [{ locationId: location.id }, { locationId: null }] },
        orderBy: { updatedAt: 'desc' },
      }),
      client.siteSetting.findUnique({ where: { key: 'reservations.policy' } }),
      client.cancellationPolicy.findMany({
        where: { isActive: true, OR: [{ locationId: location.id }, { locationId: null }] },
        orderBy: { updatedAt: 'desc' },
      }),
      client.diningArea.findMany({
        where: { locationId: location.id, isActive: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        include: { tables: { where: { isActive: true } } },
      }),
      client.tableCombination.findMany({
        where: { locationId: location.id, isActive: true },
        include: { members: true },
      }),
      client.locationSettings.findUnique({ where: { locationId: location.id } }),
    ]);
    const policyRow = pickLocationPolicy(policyRows, location.id);
    const cancellation = pickLocationPolicy(cancellationRows, location.id);

    const fromSetting = sanitizePolicyJson(setting?.value ?? {});
    const num = (
      row: number | undefined,
      key: keyof typeof POLICY_LIMITS,
    ): number => {
      const limits = POLICY_LIMITS[key];
      const raw = row ?? (typeof fromSetting[key] === 'number' ? (fromSetting[key] as number) : undefined);
      return clampPolicyNumber(raw, DEFAULT_POLICY[key], limits.min, limits.max);
    };
    const policy: ReservationPolicyValues = {
      bookingWindowDays: num(policyRow?.bookingWindowDays, 'bookingWindowDays'),
      minAdvanceMinutes: num(policyRow?.minAdvanceMinutes, 'minAdvanceMinutes'),
      maxOnlinePartySize: num(policyRow?.maxOnlinePartySize, 'maxOnlinePartySize'),
      minPartySize: num(policyRow?.minPartySize, 'minPartySize'),
      depositPerGuestCents: num(policyRow?.depositPerGuestCents, 'depositPerGuestCents'),
      depositPartyThreshold: num(policyRow?.depositPartyThreshold, 'depositPartyThreshold'),
      depositAreaSlugs:
        policyRow?.depositAreaSlugs ??
        (Array.isArray(fromSetting.depositAreas)
          ? (fromSetting.depositAreas as string[])
          : DEFAULT_POLICY.depositAreaSlugs),
      graceMinutes: num(policyRow?.graceMinutes, 'graceMinutes'),
      slotIntervalMinutes: num(policyRow?.slotIntervalMinutes, 'slotIntervalMinutes'),
      defaultDurationMinutes: num(policyRow?.defaultDurationMinutes, 'defaultDurationMinutes'),
      waitlistHoldMinutes: num(policyRow?.waitlistHoldMinutes, 'waitlistHoldMinutes'),
      waitlistExtensionMinutes: num(policyRow?.waitlistExtensionMinutes, 'waitlistExtensionMinutes'),
    };
    if (policy.minPartySize > policy.maxOnlinePartySize) {
      policy.minPartySize = policy.maxOnlinePartySize;
    }

    const tables: TableCandidate[] = areas.flatMap((area) =>
      area.tables.map((t) => ({
        id: t.id,
        label: t.label,
        seats: t.seats,
        minSeats: t.minSeats,
        maxSeats: t.maxSeats,
        isCombinable: t.isCombinable,
        areaId: area.id,
        areaSlug: area.slug,
        areaSortOrder: area.sortOrder,
      })),
    );
    const areaIds = new Set(areas.map((a) => a.id));
    return {
      location: {
        id: location.id,
        slug: location.slug,
        name: location.name,
        timezone: location.timezone || restaurantTimezone(),
        isComingSoon: location.isComingSoon,
      },
      reservationsEnabled: locSettings?.reservationsEnabled ?? true,
      policy,
      freeCancelHours: clampPolicyNumber(
        cancellation?.freeCancelHours ??
          (typeof fromSetting.freeCancelHours === 'number' ? fromSetting.freeCancelHours : undefined),
        24, 0, 720,
      ),
      lateCancelFeeCents: clampPolicyNumber(cancellation?.lateCancelFeeCents, 0, 0, 1_000_000),
      noShowFeeCents: clampPolicyNumber(cancellation?.noShowFeeCents, 0, 0, 1_000_000),
      noShowForfeitsDeposit: cancellation?.noShowForfeitsDeposit ?? true,
      areas: areas.map((a) => ({
        id: a.id, slug: a.slug, name: a.name, capacity: a.capacity,
        requiresDeposit: a.requiresDeposit, sortOrder: a.sortOrder,
      })),
      tables,
      // Combinations pointing at another location's area are unusable.
      combinations: combos
        .filter((c) => c.areaId === null || areaIds.has(c.areaId))
        .map((c) => ({
          id: c.id, name: c.name, areaId: c.areaId,
          minParty: c.minParty, maxParty: c.maxParty,
          memberTableIds: c.members.map((m) => m.tableId),
        })),
    };
  }

  /** Guest booking gate: coming-soon / reservations-disabled locations. */
  assertGuestBookingOpen(ctx: LocationContext): void {
    if (ctx.location.isComingSoon) {
      throw new AppError(
        ErrorCodes.CONFLICT,
        `${ctx.location.name} is coming soon and is not taking reservations yet.`,
        HttpStatus.CONFLICT,
        { field: 'locationSlug' },
      );
    }
    if (!ctx.reservationsEnabled) {
      throw new AppError(
        ErrorCodes.CONFLICT,
        'Online reservations are currently paused for this location. Please call the restaurant.',
        HttpStatus.CONFLICT,
        { field: 'locationSlug' },
      );
    }
  }

  /** Context for an existing reservation: ITS location, not the flagship. */
  async contextForReservation(
    client: PrismaService | Prisma.TransactionClient,
    reservation: { locationId: string | null },
  ): Promise<LocationContext> {
    return this.loadContext(client, undefined, reservation.locationId ?? undefined);
  }

  /** Advisory locks for every local date a window can touch, sorted. */
  async lockDates(
    tx: Prisma.TransactionClient,
    locationId: string,
    dates: readonly string[],
  ): Promise<void> {
    const keys = [...new Set(dates)].sort().map((d) => `reservation:${locationId}:${d}`);
    for (const key of keys) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    }
  }

  /** Row lock; returns false when the reservation does not exist. */
  async lockReservationRow(tx: Prisma.TransactionClient, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Reservation" WHERE id = ${id} FOR UPDATE`;
    return rows.length > 0;
  }

  /** Service windows for one local date (special dates + hours + periods). */
  async windowsForDate(
    client: PrismaService | Prisma.TransactionClient,
    ctx: LocationContext,
    date: string,
  ): Promise<{ windows: ServiceWindow[]; closedReason: string | null }> {
    const dow = dayOfWeekOf(date);
    const [special, opening, periods] = await Promise.all([
      client.specialDate.findFirst({
        where: { locationId: ctx.location.id, date: new Date(`${date}T00:00:00.000Z`) },
      }),
      client.openingHour.findUnique({
        where: { locationId_dayOfWeek: { locationId: ctx.location.id, dayOfWeek: dow } },
      }),
      client.servicePeriod.findMany({
        where: { locationId: ctx.location.id, dayOfWeek: dow, isActive: true },
        orderBy: { sortOrder: 'asc' },
      }),
    ]);
    return computeServiceWindows({
      special: special
        ? {
            isClosed: special.isClosed, label: special.label,
            venueOpen: special.venueOpen, venueClose: special.venueClose,
            kitchenClose: special.kitchenClose,
          }
        : null,
      opening: opening
        ? {
            isClosed: opening.isClosed, venueOpen: opening.venueOpen,
            venueClose: opening.venueClose, kitchenOpen: opening.kitchenOpen,
            kitchenClose: opening.kitchenClose,
          }
        : null,
      periods: periods.map((p) => ({
        name: p.name, startTime: p.startTime, endTime: p.endTime,
        lastSeatingTime: p.lastSeatingTime,
        slotIntervalMinutes: p.slotIntervalMinutes,
        defaultDurationMinutes: p.defaultDurationMinutes,
        maxCoversPerSlot: p.maxCoversPerSlot,
      })),
      policy: ctx.policy,
    });
  }

  /** Resolve (date,time) against service-date and previous-day windows. */
  async resolveRequestedSlot(
    client: PrismaService | Prisma.TransactionClient,
    ctx: LocationContext,
    date: string,
    time: string,
  ): Promise<{ serviceDate: string; slot: ReturnType<typeof generateSlots>[number]; closedReason: string | null }> {
    const [today, yesterday] = await Promise.all([
      this.windowsForDate(client, ctx, date),
      this.windowsForDate(client, ctx, addDays(date, -1)),
    ]);
    const resolved = resolveSlot({
      date,
      time,
      windowsByServiceDate: new Map([
        [date, today.windows],
        [addDays(date, -1), yesterday.windows],
      ]),
      timeZone: ctx.location.timezone,
    });
    if (!resolved) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        today.windows.length === 0 && yesterday.windows.length === 0
          ? `We are closed on ${date}${today.closedReason ? ` (${today.closedReason})` : ''}. Please choose another date.`
          : `time ${time} is not a bookable seating on ${date}. Please pick one of the available slots.`,
        HttpStatus.BAD_REQUEST,
        { field: 'time' },
      );
    }
    return { ...resolved, closedReason: today.closedReason };
  }

  assertBookableDate(
    ctx: LocationContext,
    date: string,
    partySize: number,
    opts: { admin: boolean; startsAt?: Date },
  ): void {
    if (!isValidDateString(date)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'date must be a real calendar date in YYYY-MM-DD format.',
        HttpStatus.BAD_REQUEST,
        { field: 'date' },
      );
    }
    if (partySize < ctx.policy.minPartySize) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `partySize must be at least ${ctx.policy.minPartySize}.`,
        HttpStatus.BAD_REQUEST,
        { field: 'partySize' },
      );
    }
    if (!opts.admin && partySize > ctx.policy.maxOnlinePartySize) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `Online reservations are for parties up to ${ctx.policy.maxOnlinePartySize}. For a party of ${partySize}, please use Private Dining / enquiries so we can plan the room.`,
        HttpStatus.BAD_REQUEST,
        { field: 'partySize', maxOnlinePartySize: ctx.policy.maxOnlinePartySize },
      );
    }
    const today = localDateOf(new Date(), ctx.location.timezone);
    // A past-midnight seating belongs to yesterday's service date but
    // starts in the future; judge past/window by the actual start.
    const effectiveDate = opts.startsAt
      ? localDateOf(opts.startsAt, ctx.location.timezone)
      : date;
    if (effectiveDate < today || (opts.startsAt && opts.startsAt.getTime() <= Date.now() && !opts.admin)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'date is in the past; please choose today or a future date.',
        HttpStatus.BAD_REQUEST,
        { field: 'date' },
      );
    }
    if (!opts.admin && effectiveDate > addDays(today, ctx.policy.bookingWindowDays)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `Bookings open ${ctx.policy.bookingWindowDays} days ahead; ${date} is beyond the booking window.`,
        HttpStatus.BAD_REQUEST,
        { field: 'date', bookingWindowDays: ctx.policy.bookingWindowDays },
      );
    }
  }

  /** Blocking assignments + active covers overlapping a window,
   * scoped to one location and time-bounded on both sides. */
  async occupancy(
    client: PrismaService | Prisma.TransactionClient,
    locationId: string,
    start: Date,
    end: Date,
    excludeReservationId?: string,
  ): Promise<{
    busyTableIds: Set<string>;
    coversByArea: Map<string, number>;
    totalCovers: number;
  }> {
    const lookbackStart = new Date(start.getTime() - 12 * 3_600_000);
    const [assignments, reservations] = await Promise.all([
      client.reservationTable.findMany({
        where: {
          blocking: true,
          startAt: { lt: end },
          endAt: { gt: start },
          table: { area: { locationId } },
          ...(excludeReservationId
            ? { reservationId: { not: excludeReservationId } }
            : {}),
        },
        select: { tableId: true },
      }),
      client.reservation.findMany({
        where: {
          locationId,
          status: { in: ACTIVE_STATUSES },
          startsAt: { lt: end, gte: lookbackStart },
          ...(excludeReservationId ? { id: { not: excludeReservationId } } : {}),
        },
        select: { areaId: true, partySize: true, startsAt: true, endsAt: true, durationMinutes: true },
      }),
    ]);
    const coversByArea = new Map<string, number>();
    let totalCovers = 0;
    for (const r of reservations) {
      const rEnd = r.endsAt ?? new Date(r.startsAt.getTime() + r.durationMinutes * 60_000);
      if (!windowsOverlap(start, end, r.startsAt, rEnd)) continue;
      coversByArea.set(r.areaId, (coversByArea.get(r.areaId) ?? 0) + r.partySize);
      totalCovers += r.partySize;
    }
    return {
      busyTableIds: new Set(assignments.map((a) => a.tableId)),
      coversByArea,
      totalCovers,
    };
  }

  /** Per-phone cap: one phone may not stack active bookings on a seating. */
  async assertPhoneSlotCap(
    tx: Prisma.TransactionClient,
    ctx: LocationContext,
    phone: string,
    start: Date,
    end: Date,
    excludeReservationId?: string,
  ): Promise<void> {
    const overlapping = await tx.reservation.findMany({
      where: {
        locationId: ctx.location.id,
        status: { in: ACTIVE_STATUSES },
        startsAt: { lt: end, gte: new Date(start.getTime() - 12 * 3_600_000) },
        ...(excludeReservationId ? { id: { not: excludeReservationId } } : {}),
      },
      select: { guestPhone: true, startsAt: true, endsAt: true, durationMinutes: true },
    });
    const mine = overlapping.filter((r) => {
      const rEnd = r.endsAt ?? new Date(r.startsAt.getTime() + r.durationMinutes * 60_000);
      return windowsOverlap(start, end, r.startsAt, rEnd) && phonesMatch(r.guestPhone, phone);
    });
    if (mine.length >= MAX_ACTIVE_PER_PHONE_PER_SLOT) {
      throw AppError.conflict(
        'This phone number already has bookings at that seating. Please call the restaurant for a larger group.',
        { field: 'guestPhone' },
      );
    }
  }

  assignmentFor(
    ctx: LocationContext,
    partySize: number,
    areaSlug: string | undefined,
    busyTableIds: ReadonlySet<string>,
    coversByArea: ReadonlyMap<string, number>,
  ): Assignment | null {
    // Area capacity is a hard ceiling on top of physical tables.
    const usableTables = ctx.tables.filter((t) => {
      const area = ctx.areas.find((a) => a.id === t.areaId);
      if (!area || area.capacity <= 0) return true;
      return (coversByArea.get(area.id) ?? 0) + partySize <= area.capacity;
    });
    return assignBestFit({
      partySize,
      tables: usableTables,
      combinations: ctx.combinations,
      busyTableIds,
      areaSlug: areaSlug ?? null,
    });
  }

  freeCancelHoursOf(ctx: LocationContext): number {
    return ctx.freeCancelHours;
  }

  async scheduleReminder(
    tx: Prisma.TransactionClient,
    r: Reservation,
    ctx: LocationContext,
  ): Promise<void> {
    const dayBefore = r.startsAt.getTime() - 24 * 3_600_000;
    const twoHoursBefore = r.startsAt.getTime() - 2 * 3_600_000;
    const availableAt =
      dayBefore > Date.now() + 60_000
        ? new Date(dayBefore)
        : twoHoursBefore > Date.now() + 60_000
          ? new Date(twoHoursBefore)
          : null;
    if (!availableAt) return;
    await tx.outboxEvent.create({
      data: {
        aggregateType: 'Reservation',
        aggregateId: r.id,
        eventType: 'reservation.reminder',
        payload: reservationNotificationPayload(r, ctx) as Prisma.InputJsonValue,
        availableAt,
      },
    });
  }

  // ------------------------------------------------------- guest access

  async findByCodeVerified(code: string, phone: string) {
    const normalized = code.trim().toUpperCase();
    await this.codeLimiter.assertNotLimited(normalized, phone);
    const reservation = await this.prisma.reservation.findUnique({
      where: { code: normalized },
      include: { area: true, reservationTables: { include: { table: true } } },
    });
    // Same error for unknown code and wrong phone: no enumeration oracle.
    if (!reservation || !phonesMatch(reservation.guestPhone, phone)) {
      await this.codeLimiter.recordFailure(normalized, phone);
      throw new AppError(
        ErrorCodes.NOT_FOUND,
        'No reservation matches that code and phone number. Check both and try again.',
        HttpStatus.NOT_FOUND,
        { field: 'code' },
      );
    }
    await this.codeLimiter.clear(normalized, phone);
    return reservation;
  }
}
