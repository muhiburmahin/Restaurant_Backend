/**
 * Reservations queries service — read-only answers: table availability,
 * booking lookup by code, and admin booking lists and notes.
 */
import { HttpStatus } from '@nestjs/common';
import type { Prisma, ReservationStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import {
  paginate, statusCountFacet, type PaginatedResult,
} from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import {
  addDays,
  depositForParty,
  evaluateCancellation,
  generateSlots,
  isValidDateString,
  localDateOf,
  windowsOverlap,
  zonedTimeToUtc,
  type ServiceWindow,
} from './reservation-engine';
import {
  serializeReservation,
  serializeReservationNote,
} from './reservation-presenter';
import type { ReservationContextService } from './reservation-context.service';
import type { ReservationDepositService } from './reservation-deposit.service';
import { ACTIVE_STATUSES, RESERVATION_STATUSES } from './reservations.types';
import { presentPayment } from '../payments/payments-shared';
import type { PaginationDto } from '../../common/dto/pagination.dto';
import type {
  AvailabilityDto,
  ReservationListQueryDto,
} from './reservations.dto';

/**
 * Read side of reservations: public availability, guest code lookup,
 * admin list/detail and admin note listing. Internal collaborator
 * of ReservationsService; no writes except the code-attempt limiter
 * bookkeeping inside guest verification.
 */
export class ReservationsQueriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: ReservationContextService,
    private readonly deposit: ReservationDepositService,
  ) {}

  async availability(dto: AvailabilityDto) {
    const ctx = await this.context.loadContext(this.prisma, dto.locationSlug);
    const todayLocal = localDateOf(new Date(), ctx.location.timezone);
    this.context.assertBookableDate(ctx, dto.date, dto.partySize, {
      admin: false,
      // Yesterday's service date may still hold future past-midnight slots.
      ...(dto.date === addDays(todayLocal, -1)
        ? { startsAt: new Date(Date.now() + 3_600_000) }
        : {}),
    });
    if (dto.areaSlug && !ctx.areas.some((a) => a.slug === dto.areaSlug)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `areaSlug "${dto.areaSlug}" is not a dining area. Choose one of: ${ctx.areas.map((a) => a.slug).join(', ')}.`,
        HttpStatus.BAD_REQUEST,
        { field: 'areaSlug' },
      );
    }
    const bookingClosed = ctx.location.isComingSoon
      ? `${ctx.location.name} is coming soon and is not taking reservations yet`
      : !ctx.reservationsEnabled
        ? 'Online reservations are currently paused for this location'
        : null;
    const dayWindows = bookingClosed
      ? { windows: [] as ServiceWindow[], closedReason: bookingClosed }
      : await this.context.windowsForDate(this.prisma, ctx, dto.date);
    const { windows, closedReason } = dayWindows;
    const slots = generateSlots(dto.date, windows, ctx.location.timezone);
    const now = new Date();
    const earliest = new Date(now.getTime() + ctx.policy.minAdvanceMinutes * 60_000);

    // One location-scoped, time-bounded occupancy query for the slot
    // range (same 12h lookback as the booking path), per slot in memory.
    const rangeStart = slots.length
      ? new Date(Math.min(...slots.map((x) => x.startsAt.getTime())) - 12 * 3_600_000)
      : zonedTimeToUtc(dto.date, '00:00', ctx.location.timezone).utc;
    const rangeEnd = slots.length
      ? new Date(Math.max(...slots.map((x) => x.endsAt.getTime())))
      : rangeStart;
    const [assignments, reservations] = slots.length
      ? await Promise.all([
          this.prisma.reservationTable.findMany({
            where: {
              blocking: true,
              startAt: { lt: rangeEnd },
              endAt: { gt: rangeStart },
              table: { area: { locationId: ctx.location.id } },
            },
            select: { tableId: true, startAt: true, endAt: true },
          }),
          this.prisma.reservation.findMany({
            where: {
              locationId: ctx.location.id,
              status: { in: ACTIVE_STATUSES },
              startsAt: { lt: rangeEnd, gte: rangeStart },
            },
            select: { areaId: true, partySize: true, startsAt: true, endsAt: true, durationMinutes: true },
          }),
        ])
      : [[], []];

    const result = slots.map((slot) => {
      const busy = new Set(
        assignments
          .filter((a) => windowsOverlap(slot.startsAt, slot.endsAt, a.startAt, a.endAt))
          .map((a) => a.tableId),
      );
      const coversByArea = new Map<string, number>();
      let covers = 0;
      for (const r of reservations) {
        const rEnd = r.endsAt ?? new Date(r.startsAt.getTime() + r.durationMinutes * 60_000);
        if (!windowsOverlap(slot.startsAt, slot.endsAt, r.startsAt, rEnd)) continue;
        coversByArea.set(r.areaId, (coversByArea.get(r.areaId) ?? 0) + r.partySize);
        covers += r.partySize;
      }
      const tooSoon = slot.startsAt.getTime() < earliest.getTime();
      const coversFull =
        slot.maxCoversPerSlot !== null && covers + dto.partySize > slot.maxCoversPerSlot;
      const assignment =
        tooSoon || coversFull
          ? null
          : this.context.assignmentFor(ctx, dto.partySize, dto.areaSlug, busy, coversByArea);
      const availableAreas = ctx.areas
        .filter((area) => !dto.areaSlug || area.slug === dto.areaSlug)
        .filter(
          (area) =>
            !tooSoon &&
            !coversFull &&
            this.context.assignmentFor(ctx, dto.partySize, area.slug, busy, coversByArea) !== null,
        )
        .map((area) => ({
          slug: area.slug,
          name: area.name,
          depositRequiredCents: depositForParty(
            dto.partySize, area.slug, area.requiresDeposit, ctx.policy,
          ),
        }));
      return {
        time: slot.time,
        startsAt: slot.startsAt.toISOString(),
        service: slot.serviceName,
        durationMinutes: slot.durationMinutes,
        available: assignment !== null,
        reason: assignment
          ? null
          : tooSoon
            ? `Bookings need at least ${ctx.policy.minAdvanceMinutes} minutes' notice`
            : coversFull
              ? 'This seating is full'
              : 'No table fits this party at this time',
        availableAreas,
        depositRequiredCents: assignment
          ? depositForParty(
              dto.partySize,
              assignment.areaSlug,
              ctx.areas.find((a) => a.id === assignment.areaId)?.requiresDeposit ?? false,
              ctx.policy,
            )
          : null,
      };
    });

    return {
      date: dto.date,
      partySize: dto.partySize,
      timezone: ctx.location.timezone,
      location: { slug: ctx.location.slug, name: ctx.location.name },
      closed: windows.length === 0,
      closedReason,
      policy: {
        bookingWindowDays: ctx.policy.bookingWindowDays,
        maxOnlinePartySize: ctx.policy.maxOnlinePartySize,
        depositPerGuestCents: ctx.policy.depositPerGuestCents,
        depositPartyThreshold: ctx.policy.depositPartyThreshold,
        freeCancelHours: this.context.freeCancelHoursOf(ctx),
        graceMinutes: ctx.policy.graceMinutes,
      },
      areas: ctx.areas.map((a) => ({ slug: a.slug, name: a.name, requiresDeposit: a.requiresDeposit })),
      slots: result,
      anyAvailable: result.some((s) => s.available),
      waitlistOffered: windows.length > 0 && !result.some((s) => s.available),
    };
  }

  async getByCode(code: string, phone: string) {
    const reservation = await this.context.findByCodeVerified(code, phone);
    const ctx = await this.context.contextForReservation(this.prisma, reservation);
    const credit = await this.deposit.depositCreditCents(this.prisma, reservation.id);
    const evaluation = evaluateCancellation({
      now: new Date(),
      startsAt: reservation.startsAt,
      freeCancelHours: ctx.freeCancelHours,
      depositPaidCents: credit,
    });
    const kept = evaluation.freeCancellation
      ? 0
      : Math.min(credit, ctx.lateCancelFeeCents > 0 ? ctx.lateCancelFeeCents : credit);
    return {
      ...serializeReservation(reservation, ctx),
      cancellation: {
        freeCancellationUntil: evaluation.freeCancelDeadline.toISOString(),
        freeCancellationNow: evaluation.freeCancellation,
        depositRefundableCents: credit - kept,
        depositForfeitCents: kept,
        lateCancelFeeCents: ctx.lateCancelFeeCents,
      },
    };
  }

  // ---------------------------------------------------------------- admin

  async list(
    query: ReservationListQueryDto,
  ): Promise<
    PaginatedResult<unknown> & {
      statusCounts: Record<ReservationStatus, number>;
      coversByStatus: Record<ReservationStatus, number>;
    }
  > {
    if (query.date && !isValidDateString(query.date)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'date must be a real calendar date in YYYY-MM-DD format.',
        HttpStatus.BAD_REQUEST,
        { field: 'date' },
      );
    }
    const ctx = await this.context.loadContext(this.prisma, query.locationSlug, query.locationId);
    const area = query.areaSlug
      ? ctx.areas.find((a) => a.slug === query.areaSlug)
      : undefined;
    if (query.areaSlug && !area) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `areaSlug "${query.areaSlug}" is not a dining area.`,
        HttpStatus.BAD_REQUEST,
        { field: 'areaSlug' },
      );
    }
    // Facet scope: location/date/area/search, but NOT the status
    // filter, so each status chip (and its covers) shows its count
    // under the current selection.
    const facetWhere: Prisma.ReservationWhereInput = {
      // Location filter: explicit slug/id is exact; otherwise the
      // resolved (flagship) location plus legacy null-location rows.
      ...(query.locationSlug || query.locationId
        ? { locationId: ctx.location.id }
        : { OR: [{ locationId: ctx.location.id }, { locationId: null }] }),
      ...(query.date ? { date: new Date(`${query.date}T00:00:00.000Z`) } : {}),
      ...(area ? { areaId: area.id } : {}),
      ...(query.search
        ? {
            AND: [
              {
                OR: [
                  { guestName: { contains: query.search, mode: 'insensitive' as const } },
                  { guestPhone: { contains: query.search } },
                  { code: { contains: query.search, mode: 'insensitive' as const } },
                ],
              },
            ],
          }
        : {}),
    };
    const where: Prisma.ReservationWhereInput = {
      ...facetWhere,
      ...(query.status ? { status: query.status as ReservationStatus } : {}),
    };
    const [[items, total], grouped] = await Promise.all([
      this.prisma.$transaction([
        this.prisma.reservation.findMany({
          where,
          orderBy: parseSort(query.sort, ['startsAt', 'createdAt', 'partySize', 'guestName'], {
            startsAt: 'asc',
          }) as never,
          skip: query.skip,
          take: query.take,
          // Round-31C: serializeReservation reads only area
          // slug/name and table label/seats (was full rows).
          include: {
            area: { select: { slug: true, name: true } },
            reservationTables: {
              select: {
                tableId: true, blocking: true, status: true,
                table: { select: { label: true, seats: true } },
              },
            },
          },
        }),
        this.prisma.reservation.count({ where }),
      ]),
      this.prisma.reservation.groupBy({
        by: ['status'], where: facetWhere,
        _count: { _all: true }, _sum: { partySize: true },
      }),
    ]);
    return {
      ...paginate(items.map((r) => serializeReservation(r, ctx)), total, query.page, query.limit),
      statusCounts: statusCountFacet(RESERVATION_STATUSES, grouped),
      coversByStatus: Object.fromEntries(
        RESERVATION_STATUSES.map((status) => [
          status,
          grouped.find((g) => g.status === status)?._sum?.partySize ?? 0,
        ]),
      ) as Record<ReservationStatus, number>,
    };
  }

  async getAdmin(id: string) {
    const r = await this.prisma.reservation.findUnique({
      where: { id },
      include: {
        area: true,
        reservationTables: { include: { table: true } },
        statusHistory: { orderBy: { createdAt: 'asc' } },
        payments: { include: { refunds: true } },
        notes: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!r) throw AppError.notFound('Reservation');
    const ctx = await this.context.contextForReservation(this.prisma, r);
    const notes = r.notes.map((n) => serializeReservationNote(n));
    return {
      ...serializeReservation(r, ctx),
      statusHistory: r.statusHistory,
      payments: r.payments.map(presentPayment),
      // Internal staff notes (admin detail only — serialize() and the
      // account/guest views never carry them).
      notes,
      notesCount: notes.length,
      latestNote: notes[0] ?? null,
    };
  }

  async listNotes(reservationId: string, q: PaginationDto) {
    const reservation = await this.prisma.reservation.findUnique({
      where: { id: reservationId },
      select: { id: true },
    });
    if (!reservation) throw AppError.notFound('Reservation');
    const [rows, notesCount, latest] = await Promise.all([
      this.prisma.reservationNote.findMany({
        where: { reservationId },
        orderBy: { createdAt: 'desc' },
        skip: q.skip, take: q.take,
      }),
      this.prisma.reservationNote.count({ where: { reservationId } }),
      this.prisma.reservationNote.findFirst({
        where: { reservationId },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const notes = rows.map((n) => serializeReservationNote(n));
    return {
      reservationId,
      // Standard list shape; notes/notesCount/latestNote kept for
      // existing admin clients (round 15).
      ...paginate(notes, notesCount, q.page, q.limit),
      notes,
      notesCount,
      latestNote: latest ? serializeReservationNote(latest) : null,
    };
  }
}
