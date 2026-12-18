/**
 * Events capacity service — counts booked seats, frees expired holds and
 * promotes waitlisted guests when seats open.
 */
import type { Logger } from '@nestjs/common';
import type { Event, EventBooking, Prisma } from '@prisma/client';
import { restaurantName } from '../../config/brand';
import { PrismaService } from '../../database/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import {
  EVENT_HOLD_MINUTES, bookedWhere, bookedWhereForEvents, holdDeadline, seatsLeft,
} from './events-helpers';

type PresentableEvent = Event & {
  tiers: Array<{ id: string; capacity: number | null }>;
};

/**
 * Seat accounting for events: booked quantity, waitlist promotion,
 * promoted-guest notification, stale payment-hold expiry and the
 * seats-left presentation. Composed by EventsService (the facade);
 * not a Nest provider, so module wiring is unchanged.
 */
export class EventsCapacityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly logger: Logger,
  ) {}

  async bookedQuantity(eventId: string, tierId?: string): Promise<number> {
    const agg = await this.prisma.eventBooking.aggregate({
      where: bookedWhere(eventId, tierId),
      _sum: { quantity: true },
    });
    return agg._sum?.quantity ?? 0;
  }

  /**
   * Tier-aware waitlist promotion inside a transaction holding the event
   * row lock. Promoted paid bookings become PENDING_PAYMENT with a fresh
   * hold deadline; the caller creates payment intents after commit.
   */
  async promoteWaitlist(
    tx: Prisma.TransactionClient,
    event: Event & { tiers: Array<{ id: string; capacity: number | null }> },
    // Round 52C: decision clock of the caller. The expire-holds job
    // passes its advancing DB-anchored now so the startsAt check,
    // the booked-seats predicate and the fresh hold deadline all
    // agree with the anchored expiry that freed the seats (the old
    // nested new Date() reads let a skewed instance suppress
    // promotion, count DB-expired holds as booked — or, ahead of
    // the DB, count live holds as free and over-promote — and
    // stamp holdExpiresAt in the wrong domain for the next tick).
    // Request-path callers keep the instance-clock default.
    now = new Date(),
  ): Promise<EventBooking[]> {
    // Never promote into an event that is not open for booking: a
    // cancel/expire landing after the event was cancelled (or
    // unpublished) previously confirmed/charged waitlisted guests
    // for an event that will not happen.
    if (event.status !== 'PUBLISHED' && event.status !== 'SOLD_OUT') return [];
    if (event.startsAt <= now) return [];
    const promoted: EventBooking[] = [];
    const waiting = await tx.eventBooking.findMany({
      where: { eventId: event.id, status: 'WAITLISTED' },
      orderBy: [{ waitlistPosition: 'asc' }, { createdAt: 'asc' }],
    });
    if (waiting.length === 0) return [];
    // Round-31C: one groupBy for the event + tier booked totals, then
    // running totals in memory. The caller holds the event row lock,
    // so the only booked-seat changes during this loop are the
    // promotions below (previously 1-2 aggregates per candidate).
    const totals = await this.bookedTotals(tx, [event.id], now);
    let eventBooked = totals.event.get(event.id) ?? 0;
    const tierBooked = new Map(totals.tier);
    for (const candidate of waiting) {
      const eventLeft = seatsLeft(event.capacity, eventBooked);
      let tierLeft = eventLeft;
      const tier = event.tiers.find((t) => t.id === candidate.tierId);
      if (tier?.capacity != null) {
        tierLeft = Math.min(
          eventLeft,
          seatsLeft(tier.capacity, tierBooked.get(`${event.id}:${tier.id}`) ?? 0),
        );
      }
      if (candidate.quantity > tierLeft) continue;
      const claimed = await tx.eventBooking.updateMany({
        where: { id: candidate.id, status: 'WAITLISTED' },
        data: {
          status: candidate.totalCents > 0 ? 'PENDING_PAYMENT' : 'CONFIRMED',
          waitlistPosition: null,
          paymentStatus: candidate.totalCents > 0 ? 'PENDING' : 'UNPAID',
          holdExpiresAt: candidate.totalCents > 0 ? holdDeadline(now, event.startsAt) : null,
        },
      });
      if (claimed.count === 0) continue;
      eventBooked += candidate.quantity;
      if (candidate.tierId) {
        const key = `${event.id}:${candidate.tierId}`;
        tierBooked.set(key, (tierBooked.get(key) ?? 0) + candidate.quantity);
      }
      promoted.push(
        await tx.eventBooking.findUniqueOrThrow({ where: { id: candidate.id } }),
      );
    }
    return promoted;
  }

  /** Create intents + notify promoted guests (post-commit side effects). */
  async notifyPromoted(promoted: EventBooking[]): Promise<void> {
    for (const booking of promoted) {
      let paymentId: string | null = null;
      if (booking.totalCents > 0) {
        const intent = await this.payments.createIntent({
          purpose: 'EVENT_TICKET',
          amountCents: booking.totalCents,
          eventBookingId: booking.id,
          description: `${restaurantName()} event tickets ${booking.code}`,
        }).catch((err: unknown) => {
          this.logger.error(
            `Promoted booking ${booking.code}: intent creation failed`,
            err instanceof Error ? err.stack : String(err),
          );
          return null;
        });
        paymentId = intent?.paymentId ?? null;
      }
      // Round 53C: ids/numbers only; identity derives at drain.
      await this.prisma.outboxEvent.create({
        data: {
          aggregateType: 'EventBooking',
          aggregateId: booking.id,
          eventType: booking.totalCents > 0
            ? 'event.booking.promoted' : 'event.booking.confirmed',
          payload: {
            bookingId: booking.id, eventId: booking.eventId,
            promotedFromWaitlist: true,
            paymentId,
            holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
          } as Prisma.InputJsonValue,
        },
      }).catch((err: unknown) => {
        // Round 37C: was a silent swallow — promoted guest was
        // never notified and nothing recorded why.
        this.logger.error(
          `Promoted booking ${booking.code}: notification enqueue failed: ${String(err)}`,
        );
      });
    }
  }

  /**
   * Cancel unpaid holds past their deadline and promote the waitlist.
   * Runs as a job and lazily before reads/bookings so seats never stay
   * held forever even if the job is disabled.
   */
  async expireStaleHolds(
    eventId?: string,
    // Round 40C: the jobs tick passes its DB-anchored now so hold
    // expiry is decided on the DB clock; lazy callers keep the
    // instance clock default.
    now = new Date(),
  ): Promise<number> {
    // Round 52C: expiry selection/CAS stay on the snapshot (rows
    // expiring mid-sweep wait for the next run), but promotion is
    // a fresh decision — it reads the snapshot advanced by elapsed
    // instance time, in the same clock domain as the selection.
    const startedAtMs = Date.now();
    const nowAt = (): Date =>
      new Date(now.getTime() + (Date.now() - startedAtMs));
    // Defensive legacy arm: a PENDING_PAYMENT row with no deadline
    // (should not exist) expires EVENT_HOLD_MINUTES after its last update.
    const staleWhere: Prisma.EventBookingWhereInput = {
      status: 'PENDING_PAYMENT',
      OR: [
        { holdExpiresAt: { lte: now } },
        {
          holdExpiresAt: null,
          updatedAt: { lt: new Date(now.getTime() - EVENT_HOLD_MINUTES * 60_000) },
        },
      ],
    };
    const stale = await this.prisma.eventBooking.findMany({
      where: { ...staleWhere, ...(eventId ? { eventId } : {}) },
      select: { id: true, eventId: true },
      orderBy: [{ holdExpiresAt: 'asc' }, { createdAt: 'asc' }],
      take: 200,
    });
    if (stale.length === 0) return 0;
    let expired = 0;
    const eventIds = [...new Set(stale.map((b) => b.eventId))];
    for (const id of eventIds) {
     try {
      const promoted = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${id} FOR UPDATE`;
        // CAS on status + deadline under the event lock: a payment that
        // confirmed first (PENDING_PAYMENT -> CONFIRMED) is never
        // cancelled here, and vice versa.
        const cancelled = await tx.eventBooking.updateMany({
          where: { ...staleWhere, eventId: id },
          data: { status: 'CANCELLED', cancelledAt: now, holdExpiresAt: null },
        });
        expired += cancelled.count;
        if (cancelled.count === 0) return [];
        const event = await tx.event.findUnique({
          where: { id }, include: { tiers: true },
        });
        // Round 42C missed-window audit: deliberate drop. If
        // downtime spans the event start, the freed seats are NOT
        // promoted to the waitlist on the next run — promoting (and
        // emailing a payment hold) for an event that has already
        // started is worse than not promoting. The hold expiry
        // itself is state-based and still runs; only the promotion
        // is time-boxed by the event start.
        if (!event || event.startsAt <= nowAt()) return [];
        return this.promoteWaitlist(tx, event, nowAt());
      });
      await this.notifyPromoted(promoted);
     } catch (err) {
      // Round 37C: one poison event must not block expiry for
      // every other event in the batch.
      this.logger.error(
        `Expire stale holds for event ${id} failed: ${String(err)}`,
      );
     }
    }
    return expired;
  }

  /**
   * Booked seats for a set of events in ONE groupBy by
   * (eventId, tierId): event totals (all tiers + untiered) and
   * per-tier totals. Round-31C replacement for the per-event /
   * per-tier aggregate N+1 in list presentation.
   */
  private async bookedTotals(
    client: PrismaService | Prisma.TransactionClient,
    eventIds: string[],
    // Round 52C: promotion passes its anchored now; presentation
    // keeps the instance-clock default.
    now = new Date(),
  ): Promise<{ event: Map<string, number>; tier: Map<string, number> }> {
    const event = new Map<string, number>();
    const tier = new Map<string, number>();
    if (eventIds.length === 0) return { event, tier };
    const rows = await client.eventBooking.groupBy({
      by: ['eventId', 'tierId'],
      where: bookedWhereForEvents(eventIds, now),
      _sum: { quantity: true },
    });
    for (const row of rows) {
      const quantity = row._sum?.quantity ?? 0;
      event.set(row.eventId, (event.get(row.eventId) ?? 0) + quantity);
      if (row.tierId) tier.set(`${row.eventId}:${row.tierId}`, quantity);
    }
    return { event, tier };
  }

  async present<T extends PresentableEvent>(event: T) {
    const [presented] = await this.presentMany([event]);
    return presented!;
  }

  /** Present a page of events with a single booked-seats groupBy. */
  async presentMany<T extends PresentableEvent>(events: T[]) {
    const totals = await this.bookedTotals(
      this.prisma, events.map((e) => e.id),
    );
    return events.map((event) => {
      const booked = totals.event.get(event.id) ?? 0;
      const left = seatsLeft(event.capacity, booked);
      const tiers = event.tiers.map((tier) => ({
        ...tier,
        // Round-10: a tier can never show more seats than the event
        // itself has left (tier capacity may exceed event capacity).
        seatsLeft: tier.capacity === null
          ? left
          : Math.min(
              left,
              seatsLeft(
                tier.capacity,
                totals.tier.get(`${event.id}:${tier.id}`) ?? 0,
              ),
            ),
      }));
      return {
        ...event,
        tiers,
        bookedQuantity: booked,
        seatsLeft: left,
        isSoldOut: left === 0,
        displayStatus:
          event.status === 'PUBLISHED' && left === 0 ? 'SOLD_OUT' : event.status,
      };
    });
  }
}
