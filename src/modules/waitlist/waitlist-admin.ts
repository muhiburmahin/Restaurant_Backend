/** Admin waitlist operations + stale-entry expiry sweep
 * (round-11 split from WaitlistService). */
import { Logger } from '@nestjs/common';
import type { Prisma, WaitlistEntry, WaitlistStatus } from '@prisma/client';
import { randomInt } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { AppError } from '../../common/errors/app-error';
import { WAITLIST_TRANSITIONS, assertTransition } from '../../common/utils/state-machine.util';
import { paginate, type PaginatedResult } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import { formatReservationCode, localDateOf, localTimeOf, randomCodeSuffix } from '../reservations/reservation-engine';
import type { WaitlistListQueryDto } from './waitlist.dto';
import { writeAudit } from '../audit-logs/shared.util';
import { codeRef, restaurantTimezone } from '../../config/brand';
import { ACTIVE, type WaitlistContext } from './waitlist-context';

export class WaitlistAdmin {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly context: WaitlistContext,
    private readonly logger: Logger,
  ) {}

  // ---------------------------------------------------------------- admin

  async list(query: WaitlistListQueryDto): Promise<PaginatedResult<unknown>> {
    let locationId: string | undefined;
    if (query.locationSlug || query.locationId) {
      locationId = (await this.context.location(this.prisma, query.locationSlug, query.locationId)).id;
    }
    const where: Prisma.WaitlistEntryWhereInput = {
      ...(locationId ? { locationId } : {}),
      ...(query.status
        ? { status: query.status as WaitlistStatus }
        : { status: { in: ACTIVE } }),
      ...(query.search
        ? {
            OR: [
              { guestName: { contains: query.search, mode: 'insensitive' } },
              { guestPhone: { contains: query.search } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.waitlistEntry.findMany({
        where,
        orderBy: parseSort(query.sort, ['joinedAt', 'partySize'], { joinedAt: 'asc' }) as never,
        skip: query.skip,
        take: query.take,
        include: { area: true },
      }),
      this.prisma.waitlistEntry.count({ where }),
    ]);
    // Round-31C: batched serialization (was 2-3 sequential queries
    // per row: position count + location + bound table).
    const serialized = await this.context.serializeMany(items);
    return paginate(serialized, total, query.page, query.limit);
  }

  /**
   * Fitting, currently-free tables for an entry: right location/area,
   * seats fit, no overlapping blocking reservation, and not already
   * bound to another live NOTIFIED/CLAIMED hold.
   */
  private async fittingFreeTables(
    tx: Prisma.TransactionClient,
    entry: WaitlistEntry,
    now: Date,
    windowMinutes: number,
  ) {
    if (!entry.locationId) return [];
    const tables = await tx.restaurantTable.findMany({
      where: {
        isActive: true,
        area: {
          locationId: entry.locationId,
          isActive: true,
          deletedAt: null,
          ...(entry.areaId ? { id: entry.areaId } : {}),
        },
      },
      include: { area: { select: { id: true, slug: true } } },
      orderBy: [{ seats: 'asc' }, { label: 'asc' }],
    });
    const fitting = tables.filter((t) => {
      const capacity = t.maxSeats ?? t.seats;
      const min = t.minSeats ?? 1;
      return entry.partySize <= capacity && entry.partySize >= min;
    });
    if (fitting.length === 0) return [];
    const windowEnd = new Date(now.getTime() + windowMinutes * 60_000);
    const [busy, heldEntries] = await Promise.all([
      tx.reservationTable.findMany({
        where: {
          blocking: true,
          tableId: { in: fitting.map((t) => t.id) },
          startAt: { lt: windowEnd },
          endAt: { gt: now },
        },
        select: { tableId: true },
      }),
      tx.waitlistEntry.findMany({
        where: {
          locationId: entry.locationId,
          id: { not: entry.id },
          status: { in: ['NOTIFIED', 'CLAIMED'] },
          OR: [{ holdExpiresAt: { gt: now } }, { status: 'CLAIMED' }],
        },
        select: { id: true },
      }),
    ]);
    const busyIds = new Set(busy.map((b) => b.tableId));
    if (heldEntries.length > 0) {
      const events = await tx.outboxEvent.findMany({
        where: {
          aggregateId: { in: heldEntries.map((e) => e.id) },
          eventType: 'waitlist.notified',
        },
        orderBy: { createdAt: 'desc' },
        select: { aggregateId: true, payload: true },
      });
      const seen = new Set<string>();
      for (const event of events) {
        if (seen.has(event.aggregateId)) continue;
        seen.add(event.aggregateId);
        const tableId = (event.payload as { tableId?: unknown } | null)?.tableId;
        if (typeof tableId === 'string') busyIds.add(tableId);
      }
    }
    return fitting.filter((t) => !busyIds.has(t.id));
  }

  /**
   * Round-10 promotion fairness: a WAITING party may only be promoted
   * (notify / direct seat) when no earlier, non-stale WAITING party at
   * the same location also fits the chosen table (party size + area
   * preference). An earlier party that cannot fit this table (too
   * large/small, or waiting for another area) does not block — that
   * is utilisation, not queue-jumping. Stale entries (positionOf
   * already treats them as holding no queue place) cannot be promoted
   * ahead of the fresh queue at all.
   */
  private async assertQueueFair(
    tx: Prisma.TransactionClient,
    entry: WaitlistEntry,
    table: { seats: number; maxSeats: number | null; minSeats: number | null; area: { id: string } },
    now: Date,
  ): Promise<void> {
    if (entry.status !== 'WAITING') return;
    if (entry.joinedAt < this.context.staleCutoff(now)) {
      throw AppError.conflict(
        'This waitlist entry is stale (joined over 6 hours ago) and no longer holds a queue place. Ask the guest to rejoin the waitlist.',
        { field: 'status', status: entry.status },
      );
    }
    if (!entry.locationId) return;
    const capacity = table.maxSeats ?? table.seats;
    const min = table.minSeats ?? 1;
    // Fit predicate in the DB, not a take:100 scan filtered in memory:
    // with >100 earlier non-fitting parties, a fitting party at
    // position 101 was invisible and the queue was jumped.
    const blockedBy = await tx.waitlistEntry.findFirst({
      where: {
        locationId: entry.locationId,
        status: 'WAITING',
        joinedAt: { gte: this.context.staleCutoff(now) },
        id: { not: entry.id },
        partySize: { gte: min, lte: capacity },
        AND: [
          {
            OR: [
              { joinedAt: { lt: entry.joinedAt } },
              { joinedAt: entry.joinedAt, id: { lt: entry.id } },
            ],
          },
          { OR: [{ areaId: null }, { areaId: table.area.id }] },
        ],
      },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (blockedBy) {
      throw AppError.conflict(
        'An earlier party in the queue is ahead of this one and also fits this table. Notify the earlier party first.',
        { field: 'status', aheadEntryId: blockedBy.id },
      );
    }
  }

  /** Admin: table ready — bind a fitting free table, notify, start hold. */
  async notify(id: string, tableId?: string, actorId?: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockEntry(tx, id))) throw AppError.notFound('Waitlist entry');
      const entry = await tx.waitlistEntry.findUniqueOrThrow({
        where: { id },
        include: { area: true },
      });
      assertTransition('WaitlistEntry', WAITLIST_TRANSITIONS, entry.status, 'NOTIFIED');
      if (entry.locationId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`waitlist-notify:${entry.locationId}`}))`;
      }
      const { holdMinutes, durationMinutes } = entry.locationId
        ? await this.context.policy(tx, entry.locationId)
        : { holdMinutes: 10, durationMinutes: 105 };
      const now = new Date();
      const free = await this.fittingFreeTables(tx, entry, now, holdMinutes + durationMinutes);
      const table = tableId ? free.find((t) => t.id === tableId) : free[0];
      if (!table) {
        throw AppError.conflict(
          tableId
            ? 'That table does not fit this party or is not currently free to hold.'
            : 'No fitting table is currently free to hold for this party. Seat or complete a party first, then notify.',
          { field: 'tableId' },
        );
      }
      await this.assertQueueFair(tx, entry, table, now);
      const holdExpiresAt = new Date(now.getTime() + holdMinutes * 60_000);
      let row = await this.context.transitionTx(tx, entry, 'NOTIFIED', {
        notifiedAt: now,
        holdExpiresAt,
      });
      if (!entry.areaId) {
        row = await tx.waitlistEntry.update({
          where: { id },
          data: { areaId: table.area.id },
          include: { area: true },
        });
      }
      // Round 53C: ids/numbers only — phone/name and current
      // SMS consent derive from the WaitlistEntry row at drain.
      // tableId/tableLabel stay: boundTable() reads them back.
      await this.outbox.enqueue(tx, {
        aggregateType: 'WaitlistEntry',
        aggregateId: id,
        eventType: 'waitlist.notified',
        payload: {
          waitlistEntryId: id,
          partySize: row.partySize,
          holdMinutes,
          holdExpiresAt: holdExpiresAt.toISOString(),
          tableId: table.id,
          tableLabel: table.label,
          areaId: table.area.id,
        },
      });
      if (actorId) {
        await writeAudit(tx, {
          actorId, action: 'waitlist.notify', entityType: 'WaitlistEntry',
          entityId: id,
          before: { status: entry.status },
          after: { status: 'NOTIFIED', tableId: table.id, tableLabel: table.label },
        });
      }
      return row;
    });
    return this.context.serialize(updated);
  }

  /**
   * Admin: seat the party. Creates a blocking walk-in reservation
   * assignment for the bound (or best fitting free) table, so the
   * table cannot be double-sold to a reservation. With no fitting
   * free table the party is NOT marked SEATED unassigned (same rule
   * as notify); the host seats them once a table frees up.
   */
  async seat(id: string, tableId?: string, actorId?: string) {
    const result = await this.prisma
      .$transaction(async (tx) => {
        if (!(await this.context.lockEntry(tx, id))) throw AppError.notFound('Waitlist entry');
        // Row lock above proves existence; plain findUnique for the
        // pre-transition read (findUniqueOrThrow is the post-write read).
        const entry = await tx.waitlistEntry.findUnique({
          where: { id },
          include: { area: true },
        });
        if (!entry) throw AppError.notFound('Waitlist entry');
        if (entry.status === 'SEATED') {
          return { entry, reservation: null as { id: string; code: string } | null, table: null };
        }
        if (!ACTIVE.includes(entry.status)) {
          assertTransition('WaitlistEntry', WAITLIST_TRANSITIONS, entry.status, 'SEATED');
        }
        if (entry.locationId) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`waitlist-notify:${entry.locationId}`}))`;
        }
        const now = new Date();
        const { durationMinutes } = entry.locationId
          ? await this.context.policy(tx, entry.locationId)
          : { durationMinutes: 105 };
        const bound = tableId ? null : await this.context.boundTable(tx, id);
        const free = await this.fittingFreeTables(tx, entry, now, durationMinutes);
        const wantedId = tableId ?? bound?.id;
        let table = wantedId ? free.find((t) => t.id === wantedId) : free[0];
        if (tableId && !table) {
          throw AppError.conflict(
            'That table does not fit this party or is not currently free.',
            { field: 'tableId' },
          );
        }
        // Bound table may have been taken since notify; fall back to
        // any fitting free table rather than seating unassigned.
        if (!table && bound) table = free[0];
        if (!table) {
          throw AppError.conflict(
            'No fitting table is currently free to seat this party. Seat or complete a party first, then seat them.',
            { field: 'tableId' },
          );
        }
        // Direct WAITING -> SEATED obeys the same fairness gate as
        // notify; NOTIFIED/CLAIMED parties were already promoted.
        await this.assertQueueFair(tx, entry, table, now);

        let reservation: { id: string; code: string } | null = null;
        if (entry.locationId) {
          const location = await tx.location.findUniqueOrThrow({
            where: { id: entry.locationId },
            select: { timezone: true },
          });
          const timezone = location.timezone || restaurantTimezone();
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('code:reservation'))`;
          const codeRows = await tx.$queryRaw<Array<{ next: number }>>`
            SELECT COALESCE(MAX(substring(code from ${`^${codeRef('RES')}-([0-9]+)`})::int), 999) + 1 AS next
            FROM "Reservation" WHERE code LIKE ${`${codeRef('RES')}-%`}`;
          const code = formatReservationCode(
            codeRows[0]?.next ?? 1000,
            randomCodeSuffix(() => randomInt(0, 1_000_000) / 1_000_000),
          );
          const endsAt = new Date(now.getTime() + durationMinutes * 60_000);
          const created = await tx.reservation.create({
            data: {
              code,
              locationId: entry.locationId,
              areaId: table.area.id,
              tableId: table.id,
              guestName: entry.guestName,
              guestPhone: entry.guestPhone,
              partySize: entry.partySize,
              date: new Date(`${localDateOf(now, timezone)}T00:00:00.000Z`),
              time: localTimeOf(now, timezone),
              startsAt: now,
              endsAt,
              durationMinutes,
              occasion: entry.occasion,
              allergyNote: entry.allergyNote,
              status: 'SEATED',
              source: 'WALK_IN',
              seatedAt: now,
              reservationTables: {
                create: {
                  tableId: table.id, startAt: now, endAt: endsAt,
                  blocking: true, status: 'ACTIVE' as const,
                },
              },
              statusHistory: {
                create: {
                  fromStatus: null, toStatus: 'SEATED',
                  reason: 'Seated from waitlist',
                },
              },
            },
            select: { id: true, code: true },
          });
          reservation = created;
        }
        // Record the seated table binding for serialize/audit, and
        // notify the guest (round 16: this only fired when the entry
        // had a locationId; round 53C: phone/consent derive from
        // the entry row at drain, honouring the current opt-in).
        await this.outbox.enqueue(tx, {
          aggregateType: 'WaitlistEntry',
          aggregateId: id,
          eventType: 'waitlist.seated',
          payload: {
            waitlistEntryId: id,
            reservationId: reservation?.id ?? null,
            tableId: table.id,
            tableLabel: table.label,
          },
        });
        const claimed = await tx.waitlistEntry.updateMany({
          where: { id, status: entry.status },
          data: {
            status: 'SEATED',
            seatedAt: now,
            notifiedAt: entry.notifiedAt ?? now,
            claimedAt: entry.claimedAt ?? now,
            holdExpiresAt: null,
          },
        });
        if (claimed.count === 0) {
          throw AppError.conflict('This waitlist entry changed just now. Please reload and try again.');
        }
        if (table && !entry.areaId) {
          await tx.waitlistEntry.update({
            where: { id },
            data: { areaId: table.area.id },
          });
        }
        const updated = await tx.waitlistEntry.findUniqueOrThrow({
          where: { id },
          include: { area: true },
        });
        if (actorId) {
          await writeAudit(tx, {
            actorId, action: 'waitlist.seat', entityType: 'WaitlistEntry',
            entityId: id,
            before: { status: entry.status },
            after: {
              status: 'SEATED', tableId: table.id, tableLabel: table.label,
              reservationId: reservation?.id ?? null,
            },
          });
        }
        return {
          entry: updated,
          reservation,
          table: table ? { id: table.id, label: table.label } : null,
        };
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('exclusion constraint') || message.includes('ReservationTable_no_overlapping')) {
          throw AppError.conflict('That table was just taken. Please choose another table.');
        }
        throw err;
      });
    return {
      ...(await this.context.serialize(result.entry)),
      reservationId: result.reservation?.id ?? null,
      reservationCode: result.reservation?.code ?? null,
      tableAssignment: result.table,
    };
  }

  async remove(id: string, reason?: string, actorId?: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockEntry(tx, id))) throw AppError.notFound('Waitlist entry');
      const entry = await tx.waitlistEntry.findUniqueOrThrow({
        where: { id },
        include: { area: true },
      });
      // CLAIMED -> REMOVED is not in the guest transition map, but the
      // host must be able to remove a claimed party that never came to
      // the stand (same admin bypass as direct WAITING -> SEATED).
      const row = entry.status === 'CLAIMED'
        ? await (async () => {
            const claimed = await tx.waitlistEntry.updateMany({
              where: { id, status: 'CLAIMED' },
              data: { status: 'REMOVED', holdExpiresAt: null },
            });
            if (claimed.count === 0) {
              throw AppError.conflict('This waitlist entry changed just now. Please reload and try again.');
            }
            return tx.waitlistEntry.findUniqueOrThrow({ where: { id }, include: { area: true } });
          })()
        : await this.context.transitionTx(tx, entry, 'REMOVED', { holdExpiresAt: null });
      if (actorId) {
        await writeAudit(tx, {
          actorId, action: 'waitlist.remove', entityType: 'WaitlistEntry',
          entityId: id,
          before: { status: entry.status },
          after: { status: 'REMOVED', reason: reason ?? null },
        });
      }
      return row;
    });
    return this.context.serialize(updated);
  }

  async expire(id: string, actorId?: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockEntry(tx, id))) throw AppError.notFound('Waitlist entry');
      const entry = await tx.waitlistEntry.findUniqueOrThrow({
        where: { id },
        include: { area: true },
      });
      const row = await this.context.transitionTx(tx, entry, 'EXPIRED', { holdExpiresAt: null });
      if (actorId) {
        await writeAudit(tx, {
          actorId, action: 'waitlist.expire', entityType: 'WaitlistEntry',
          entityId: id,
          before: { status: entry.status },
          after: { status: 'EXPIRED' },
        });
      }
      return row;
    });
    return this.context.serialize(updated);
  }

  // ----------------------------------------------------------------- jobs

  /**
   * Expire unclaimed holds and stale waiting entries. The CAS update
   * repeats the full staleness predicate, so an entry claimed/extended
   * after the candidate scan is never expired by this sweep.
   */
  async expireStale(now = new Date()): Promise<{ expired: number }> {
    const staleWhere: Prisma.WaitlistEntryWhereInput = {
      OR: [
        {
          status: { in: ['NOTIFIED', 'CLAIMED'] },
          holdExpiresAt: { lte: now },
        },
        {
          status: 'WAITING',
          joinedAt: { lt: this.context.staleCutoff(now) },
        },
      ],
    };
    const stale = await this.prisma.waitlistEntry.findMany({
      where: staleWhere,
      select: { id: true },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
      take: 200,
    });
    let expired = 0;
    for (const candidate of stale) {
     try {
      const didExpire = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.waitlistEntry.updateMany({
          where: { id: candidate.id, ...staleWhere },
          data: { status: 'EXPIRED', holdExpiresAt: null },
        });
        if (claimed.count === 0) return false;
        await this.outbox.enqueue(tx, {
          aggregateType: 'WaitlistEntry',
          aggregateId: candidate.id,
          eventType: 'waitlist.expired',
          payload: { waitlistEntryId: candidate.id },
        });
        return true;
      });
      if (didExpire) expired++;
     } catch (err) {
      this.logger.error(
        `Expire waitlist entry ${candidate.id} failed: ${String(err)}`,
      );
     }
    }
    if (expired > 0) this.logger.log(`Expired ${expired} waitlist entr${expired === 1 ? 'y' : 'ies'}.`);
    return { expired };
  }
}
