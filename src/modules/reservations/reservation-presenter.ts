import type { Reservation } from '@prisma/client';
import type { LocationContext } from './reservations.types';

export function reservationNotificationPayload(
  r: Reservation & { area?: { slug: string; name: string } },
  ctx: LocationContext,
): Record<string, unknown> {
  return {
    reservationId: r.id,
    partySize: r.partySize,
    date: r.date.toISOString().slice(0, 10),
    time: r.time,
    startsAt: r.startsAt.toISOString(),
    timezone: ctx.location.timezone,
    areaSlug: r.area?.slug,
    areaName: r.area?.name,
    depositRequiredCents: r.depositRequiredCents,
    freeCancelHours: ctx.freeCancelHours,
  };
}

export function serializeReservationNote(n: {
  id: string;
  reservationId: string;
  authorId: string | null;
  body: string;
  isInternal: boolean;
  createdAt: Date;
}) {
  return {
    id: n.id,
    reservationId: n.reservationId,
    authorId: n.authorId,
    body: n.body,
    isInternal: n.isInternal,
    createdAt: n.createdAt.toISOString(),
  };
}

export function serializeReservation(
  r: Reservation & {
    area?: { slug: string; name: string } | null;
    reservationTables?: Array<{
      tableId: string; blocking: boolean; status: string;
      table?: { label: string; seats: number } | null;
    }>;
  },
  ctx: LocationContext,
) {
  return {
    id: r.id,
    code: r.code,
    status: r.status,
    source: r.source,
    guestName: r.guestName,
    guestPhone: r.guestPhone,
    guestEmail: r.guestEmail,
    partySize: r.partySize,
    date: r.date.toISOString().slice(0, 10),
    time: r.time,
    startsAt: r.startsAt.toISOString(),
    endsAt: r.endsAt?.toISOString() ?? null,
    timezone: ctx.location.timezone,
    durationMinutes: r.durationMinutes,
    area: r.area ? { slug: r.area.slug, name: r.area.name } : null,
    tables: (r.reservationTables ?? [])
      .filter((t) => t.blocking)
      .map((t) => ({ id: t.tableId, label: t.table?.label, seats: t.table?.seats })),
    occasion: r.occasion,
    allergyNote: r.allergyNote,
    guestNote: r.guestNote,
    depositRequiredCents: r.depositRequiredCents,
    depositStatus: r.depositStatus,
    holdExpiresAt: r.holdExpiresAt?.toISOString() ?? null,
    locationId: r.locationId,
    locationSlug: ctx.location.slug,
    freeCancelHours: ctx.freeCancelHours,
    seatedAt: r.seatedAt?.toISOString() ?? null,
    completedAt: r.completedAt?.toISOString() ?? null,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    cancelReason: r.cancelReason,
    noShowAt: r.noShowAt?.toISOString() ?? null,
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

