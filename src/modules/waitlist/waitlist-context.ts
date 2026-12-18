/**
 * Waitlist queue context (round-11 split): location/policy resolution,
 * position + serialization, guest verification and row-locked
 * transitions shared by the guest/admin collaborators.
 *
 * Waitlist queue. Position is computed from joinedAt order among active,
 * non-stale entries. Guest endpoints require the joining phone (the
 * entry id alone is not a credential) and return trimmed PII. Notify
 * binds a specific fitting, currently-free table under a per-location
 * lock — one NOTIFIED hold per table — and seating creates a blocking
 * walk-in reservation assignment for that table when one is available.
 * All transitions are row-locked + CAS-guarded.
 */
import { HttpStatus } from '@nestjs/common';
import { Prisma, type WaitlistEntry, type WaitlistStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { WAITLIST_TRANSITIONS, assertTransition } from '../../common/utils/state-machine.util';
import { clampPolicyNumber, phonesMatch, pickLocationPolicy } from '../reservations/reservation-engine';

export const ACTIVE: WaitlistStatus[] = ['WAITING', 'NOTIFIED', 'CLAIMED'];
/** A WAITING entry older than this is stale (service has moved on). */
export const WAITLIST_STALE_HOURS = 6;

/**
 * Quoted wait estimate: the location's live walk-in wait is the base for
 * the front of the queue, each party ahead adds ~5 minutes, quoted as a
 * ±5 minute range (never a fake-exact minute). Position 4 with a 25-min
 * base quotes 35–45, matching the design canon.
 */
export function quotedWait(
  position: number,
  walkInWaitMinutes: number,
): { minMinutes: number; maxMinutes: number } {
  const center = walkInWaitMinutes + Math.max(0, position - 1) * 5;
  return {
    minMinutes: Math.max(5, center - 5),
    maxMinutes: Math.max(10, center + 5),
  };
}

export type Client = PrismaService | Prisma.TransactionClient;
export type EntryWithArea = WaitlistEntry & { area?: { slug: string; name: string } | null };

export class WaitlistContext {
  constructor(private readonly prisma: PrismaService) {}

  async location(client: Client, locationSlug?: string, locationId?: string) {
    const location = await client.location.findFirst({
      where: {
        deletedAt: null,
        ...(locationId ? { id: locationId } : { isActive: true }),
        ...(locationSlug ? { slug: locationSlug } : {}),
      },
      orderBy: [{ isFlagship: 'desc' }, { sortOrder: 'asc' }],
    });
    if (!location) throw AppError.notFound('Location');
    return location;
  }

  async policy(
    client: Client,
    locationId: string,
  ): Promise<{ holdMinutes: number; extensionMinutes: number; durationMinutes: number }> {
    const rows = await client.reservationPolicy.findMany({
      where: { isActive: true, OR: [{ locationId }, { locationId: null }] },
      orderBy: { updatedAt: 'desc' },
    });
    const row = pickLocationPolicy(rows, locationId);
    return {
      holdMinutes: clampPolicyNumber(row?.waitlistHoldMinutes, 10, 1, 240),
      extensionMinutes: clampPolicyNumber(row?.waitlistExtensionMinutes, 5, 0, 120),
      durationMinutes: clampPolicyNumber(row?.defaultDurationMinutes, 105, 15, 600),
    };
  }

  staleCutoff(now = new Date()): Date {
    return new Date(now.getTime() - WAITLIST_STALE_HOURS * 3_600_000);
  }

  async positionOf(entry: WaitlistEntry, client: Client = this.prisma): Promise<number | null> {
    if (!ACTIVE.includes(entry.status)) return null;
    if (entry.status === 'WAITING' && entry.joinedAt < this.staleCutoff()) return null;
    const ahead = await client.waitlistEntry.count({
      where: {
        locationId: entry.locationId,
        // Stale WAITING entries no longer hold a queue position.
        OR: [
          { status: { in: ['NOTIFIED', 'CLAIMED'] } },
          { status: 'WAITING', joinedAt: { gte: this.staleCutoff() } },
        ],
        AND: [
          {
            OR: [
              { joinedAt: { lt: entry.joinedAt } },
              { joinedAt: entry.joinedAt, id: { lt: entry.id } },
            ],
          },
        ],
      },
    });
    return ahead + 1;
  }

  /**
   * Table bound at notify time (recorded on the outbox event).
   * Round 55B: the binding itself is payload linkage by design —
   * WaitlistEntry has no table column, the aggregate is the entry
   * and payload tableId names the bound resource — but the id is
   * validated against the RestaurantTable row and the label
   * derives from it. A poisoned payload previously displayed a
   * phantom/spoofed table to guest and admin, and seat() would
   * chase the phantom id (it revalidates fitting/free, so the
   * worst case was a wrong-but-valid table or a fallback).
   * Residual: a payload naming a different REAL fitting table
   * still reads as the binding (and fittingFreeTables treats it
   * as held); only a schema column on WaitlistEntry can close
   * that, which is outside this round's edit scope.
   */
  async boundTable(
    client: Client,
    entryId: string,
  ): Promise<{ id: string; label: string } | null> {
    const event = await client.outboxEvent.findFirst({
      where: { aggregateId: entryId, eventType: { in: ['waitlist.notified', 'waitlist.seated'] } },
      orderBy: { createdAt: 'desc' },
      select: { payload: true },
    });
    const payload = event?.payload as { tableId?: unknown } | null;
    if (typeof payload?.tableId !== 'string' || !payload.tableId) return null;
    const table = await client.restaurantTable.findUnique({
      where: { id: payload.tableId },
      select: { id: true, label: true },
    });
    return table ? { id: table.id, label: table.label } : null;
  }

  async serialize(
    entry: EntryWithArea,
    opts: { guest?: boolean; client?: Client } = {},
  ) {
    const client = opts.client ?? this.prisma;
    const position = await this.positionOf(entry, client);
    const location = entry.locationId
      ? await client.location.findUnique({
          where: { id: entry.locationId },
          select: { walkInWaitMinutes: true },
        })
      : null;
    const table =
      entry.status === 'NOTIFIED' || entry.status === 'CLAIMED' || entry.status === 'SEATED'
        ? await this.boundTable(client, entry.id)
        : null;
    return this.shape(entry, opts.guest ?? false, position,
      location?.walkInWaitMinutes ?? 25, table);
  }

  /**
   * Round-31C: serialize a page of entries in at most 3 queries
   * (positions, locations, bound tables) instead of 2-3 sequential
   * queries per entry in the admin list. Position semantics are
   * exactly positionOf's: active, non-stale entries ahead at the
   * same location (null location matches null), joinedAt then id.
   */
  async serializeMany(entries: EntryWithArea[]) {
    if (entries.length === 0) return [];
    const cutoff = this.staleCutoff();
    const positioned = entries.filter(
      (e) => ACTIVE.includes(e.status)
        && !(e.status === 'WAITING' && e.joinedAt < cutoff),
    );
    const locationIds = [...new Set(
      entries.map((e) => e.locationId).filter((id): id is string => Boolean(id)),
    )];
    const boundIds = entries
      .filter((e) => ['NOTIFIED', 'CLAIMED', 'SEATED'].includes(e.status))
      .map((e) => e.id);
    const [positionRows, locations, boundEvents] = await Promise.all([
      positioned.length
        ? this.prisma.$queryRaw<Array<{ id: string; ahead: number }>>`
            SELECT e.id AS id, COUNT(a.id)::int AS ahead
            FROM "WaitlistEntry" e
            LEFT JOIN "WaitlistEntry" a
              ON a."locationId" IS NOT DISTINCT FROM e."locationId"
              AND (
                a.status::text IN ('NOTIFIED', 'CLAIMED')
                OR (a.status::text = 'WAITING'
                    AND a."joinedAt" >= (${cutoff} AT TIME ZONE 'UTC'))
              )
              AND (
                a."joinedAt" < e."joinedAt"
                OR (a."joinedAt" = e."joinedAt" AND a.id < e.id)
              )
            WHERE e.id IN (${Prisma.join(positioned.map((e) => e.id))})
            GROUP BY e.id`
        : Promise.resolve([] as Array<{ id: string; ahead: number }>),
      locationIds.length
        ? this.prisma.location.findMany({
            where: { id: { in: locationIds } },
            select: { id: true, walkInWaitMinutes: true },
          })
        : Promise.resolve([] as Array<{ id: string; walkInWaitMinutes: number }>),
      boundIds.length
        ? this.prisma.outboxEvent.findMany({
            where: {
              aggregateId: { in: boundIds },
              eventType: { in: ['waitlist.notified', 'waitlist.seated'] },
            },
            orderBy: { createdAt: 'desc' },
            select: { aggregateId: true, payload: true },
          })
        : Promise.resolve([] as Array<{ aggregateId: string; payload: unknown }>),
    ]);
    const positionById = new Map(positionRows.map((r) => [r.id, r.ahead + 1]));
    const waitByLocation = new Map(locations.map((l) => [l.id, l.walkInWaitMinutes]));
    // Latest bound-table event per entry wins (boundTable semantics:
    // a latest event without a string tableId means no table, even
    // if an older event named one). Round 55B: ids are validated
    // against RestaurantTable rows and labels derive from them,
    // batched into one extra query (see boundTable).
    const boundTableIdByEntry = new Map<string, string | null>();
    for (const event of boundEvents) {
      if (boundTableIdByEntry.has(event.aggregateId)) continue;
      const payload = event.payload as { tableId?: unknown } | null;
      boundTableIdByEntry.set(
        event.aggregateId,
        typeof payload?.tableId === 'string' && payload.tableId
          ? payload.tableId
          : null,
      );
    }
    const boundTableIds = [...new Set(
      [...boundTableIdByEntry.values()].filter(
        (id): id is string => id !== null,
      ),
    )];
    const boundTables = boundTableIds.length
      ? await this.prisma.restaurantTable.findMany({
          where: { id: { in: boundTableIds } },
          select: { id: true, label: true },
        })
      : [];
    const tableRowById = new Map(boundTables.map((row) => [row.id, row]));
    const tableById = new Map<string, { id: string; label: string } | null>();
    for (const [entryId, tableId] of boundTableIdByEntry) {
      const row = tableId ? tableRowById.get(tableId) : undefined;
      tableById.set(entryId, row ? { id: row.id, label: row.label } : null);
    }
    return entries.map((entry) => this.shape(
      entry,
      false,
      positionById.get(entry.id) ?? null,
      (entry.locationId ? waitByLocation.get(entry.locationId) : undefined) ?? 25,
      tableById.get(entry.id) ?? null,
    ));
  }

  private shape(
    entry: EntryWithArea,
    guest: boolean,
    position: number | null,
    walkInWaitMinutes: number,
    table: { id: string; label: string } | null,
  ) {
    const quote = position !== null ? quotedWait(position, walkInWaitMinutes) : null;
    const base = {
      id: entry.id,
      code: entry.id,
      status: entry.status,
      guestName: entry.guestName,
      partySize: entry.partySize,
      area: entry.area ? { slug: entry.area.slug, name: entry.area.name } : null,
      preferredWindow: entry.preferredWindow,
      occasion: entry.occasion,
      position,
      estimatedWaitMinutes: quote ? { min: quote.minMinutes, max: quote.maxMinutes } : null,
      joinedAt: entry.joinedAt.toISOString(),
      notifiedAt: entry.notifiedAt?.toISOString() ?? null,
      holdExpiresAt: entry.holdExpiresAt?.toISOString() ?? null,
      claimedAt: entry.claimedAt?.toISOString() ?? null,
      seatedAt: entry.seatedAt?.toISOString() ?? null,
      table,
    };
    // Guest view: no phone / allergy / consent PII echoed back.
    return guest
      ? base
      : {
          ...base,
          guestPhone: entry.guestPhone,
          allergyNote: entry.allergyNote,
          smsConsent: entry.smsConsent,
          locationId: entry.locationId,
        };
  }

  async mustFindVerified(client: Client, code: string, phone: string) {
    const entry = await client.waitlistEntry.findUnique({
      where: { id: code },
      include: { area: true },
    });
    if (!entry || !phonesMatch(entry.guestPhone, phone)) {
      throw new AppError(
        ErrorCodes.NOT_FOUND,
        'No waitlist entry matches that code and phone number. Check both and try again.',
        HttpStatus.NOT_FOUND,
        { field: 'code' },
      );
    }
    return entry;
  }

  async getByCode(code: string, phone: string) {
    const entry = await this.mustFindVerified(this.prisma, code, phone);
    return this.serialize(entry, { guest: true });
  }

  async lockEntry(tx: Prisma.TransactionClient, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "WaitlistEntry" WHERE id = ${id} FOR UPDATE`;
    return rows.length > 0;
  }

  /** CAS transition inside a transaction; count check or conflict. */
  async transitionTx(
    tx: Prisma.TransactionClient,
    entry: WaitlistEntry,
    to: WaitlistStatus,
    data: Prisma.WaitlistEntryUpdateManyMutationInput = {},
    extraWhere: Prisma.WaitlistEntryWhereInput = {},
  ): Promise<EntryWithArea> {
    assertTransition('WaitlistEntry', WAITLIST_TRANSITIONS, entry.status, to);
    const claimed = await tx.waitlistEntry.updateMany({
      where: { id: entry.id, status: entry.status, ...extraWhere },
      data: { status: to, ...data },
    });
    if (claimed.count === 0) {
      throw AppError.conflict('This waitlist entry changed just now. Please reload and try again.', {
        field: 'status',
      });
    }
    return tx.waitlistEntry.findUniqueOrThrow({
      where: { id: entry.id },
      include: { area: true },
    });
  }
}
