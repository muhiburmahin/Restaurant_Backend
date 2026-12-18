/**
 * Events admin service — admins create, change and delete events and ticket
 * tiers, and check guests in.
 */
import type { Logger } from '@nestjs/common';
import type { EventBooking } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { enqueueOutbox, validationError, writeAudit } from '../audit-logs/shared.util';
import type { PaymentsService } from '../payments/payments.service';
import type { UpsertEventDto, UpsertTierDto } from './events.dto';
import { bookedWhere } from './events-helpers';
import { EventsCapacityService } from './events-capacity.service';

/**
 * Admin event/tier management and booking check-in.
 * Composed by EventsService.
 */
export class EventsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly capacity: EventsCapacityService,
    private readonly payments?: PaymentsService,
    private readonly logger?: Logger,
  ) {}

  private slugify(title: string): string {
    return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100)
      || 'event';
  }

  async adminCreate(dto: UpsertEventDto, actorId: string) {
    const startsAt = new Date(dto.startsAt);
    if (Number.isNaN(startsAt.getTime())) throw validationError('startsAt must be a valid date/time.', 'startsAt');
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (endsAt && Number.isNaN(endsAt.getTime())) {
      throw validationError('endsAt must be a valid date/time.', 'endsAt');
    }
    if (endsAt && endsAt <= startsAt) throw validationError('endsAt must be after startsAt.', 'endsAt');
    if (dto.slug !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dto.slug)) {
      throw validationError('slug must be lowercase words separated by hyphens.', 'slug');
    }
    let slug = dto.slug ?? this.slugify(dto.title);
    if (await this.prisma.event.findUnique({ where: { slug } })) {
      slug = `${slug}-${Date.now().toString(36)}`;
    }
    const event = await this.prisma.$transaction(async (tx) => {
      const created = await tx.event.create({
        data: {
          slug, title: dto.title, description: dto.description ?? null,
          category: dto.category, status: dto.status ?? 'DRAFT',
          roomLabel: dto.roomLabel ?? null, startsAt, endsAt,
          capacity: dto.capacity, imageUrl: dto.imageUrl ?? null,
          imageAlt: dto.imageAlt ?? null, includes: dto.includes ?? [],
          dietaryNote: dto.dietaryNote ?? null,
          cancellationPolicy: dto.cancellationPolicy ?? null,
          isFree: dto.isFree ?? false,
        },
        include: { tiers: true },
      });
      await writeAudit(tx, {
        actorId, action: 'event.create', entityType: 'Event', entityId: created.id,
        after: { title: created.title, slug: created.slug, status: created.status },
      });
      return created;
    });
    return this.capacity.present(event);
  }

  async adminUpdate(id: string, dto: Partial<UpsertEventDto>, actorId: string) {
    const event = await this.prisma.event.findFirst({ where: { id, deletedAt: null } });
    if (!event) throw AppError.notFound('Event');
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : event.startsAt;
    if (Number.isNaN(startsAt.getTime())) {
      throw validationError('startsAt must be a valid date/time.', 'startsAt');
    }
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : event.endsAt;
    if (endsAt && Number.isNaN(endsAt.getTime())) {
      throw validationError('endsAt must be a valid date/time.', 'endsAt');
    }
    if (endsAt && endsAt <= startsAt) throw validationError('endsAt must be after startsAt.', 'endsAt');
    if (dto.slug !== undefined && dto.slug !== event.slug) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dto.slug)) {
        throw validationError('slug must be lowercase words separated by hyphens.', 'slug');
      }
      const clash = await this.prisma.event.findUnique({ where: { slug: dto.slug } });
      if (clash) throw AppError.conflict(`Slug "${dto.slug}" is already used by another event.`);
    }
    let promoted: EventBooking[] = [];
    let cascadeCancelled: EventBooking[] = [];
    const updated = await this.prisma.$transaction(async (tx) => {
      // Capacity check under the same event row lock book() takes
      // (round2-C12): checking outside the lock let a booking land
      // between the check and the update, leaving booked > capacity.
      await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${id} FOR UPDATE`;
      if (dto.capacity !== undefined) {
        const agg = await tx.eventBooking.aggregate({
          where: bookedWhere(id), _sum: { quantity: true },
        });
        const booked = agg._sum?.quantity ?? 0;
        if (dto.capacity < booked) {
          throw validationError(
            `capacity cannot be below the ${booked} seat(s) already booked.`,
            'capacity',
          );
        }
      }
      const u = await tx.event.update({
      where: { id },
      data: {
        ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.roomLabel !== undefined ? { roomLabel: dto.roomLabel } : {}),
        startsAt, endsAt,
        ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
        ...(dto.imageUrl !== undefined ? { imageUrl: dto.imageUrl } : {}),
        ...(dto.imageAlt !== undefined ? { imageAlt: dto.imageAlt } : {}),
        ...(dto.includes !== undefined ? { includes: dto.includes } : {}),
        ...(dto.dietaryNote !== undefined ? { dietaryNote: dto.dietaryNote } : {}),
        ...(dto.cancellationPolicy !== undefined ? { cancellationPolicy: dto.cancellationPolicy } : {}),
        ...(dto.isFree !== undefined ? { isFree: dto.isFree } : {}),
        version: { increment: 1 },
      },
      include: { tiers: { orderBy: { sortOrder: 'asc' } } },
      });
      await writeAudit(tx, {
        actorId, action: 'event.update', entityType: 'Event', entityId: id,
        before: { status: event.status, capacity: event.capacity, slug: event.slug },
        after: { status: u.status, capacity: u.capacity, slug: u.slug },
      });
      if (u.status === 'CANCELLED' && event.status !== 'CANCELLED') {
        // Cancelling the event cancels its bookings in the same
        // transaction (paid guests are refunded after commit below):
        // previously bookings stayed CONFIRMED/PAID, the waitlist
        // stayed live, and a later booking-cancel could even promote
        // waitlisted guests into the cancelled event.
        cascadeCancelled = await tx.eventBooking.findMany({
          where: {
            eventId: id,
            status: { in: ['CONFIRMED', 'PENDING_PAYMENT', 'WAITLISTED'] },
          },
        });
        if (cascadeCancelled.length > 0) {
          await tx.eventBooking.updateMany({
            where: {
              eventId: id,
              status: { in: ['CONFIRMED', 'PENDING_PAYMENT', 'WAITLISTED'] },
            },
            data: {
              status: 'CANCELLED', cancelledAt: new Date(),
              waitlistPosition: null, holdExpiresAt: null,
            },
          });
          for (const b of cascadeCancelled) {
            // Round 53C: ids/flags only; identity derives at drain.
            await enqueueOutbox(tx, 'EventBooking', b.id, 'event.booking.cancelled', {
              bookingId: b.id, eventId: id, eventCancelled: true,
            });
          }
        }
      } else {
        // Capacity growth / reopening frees seats: promote now instead
        // of waiting for an unrelated cancel or hold expiry. The
        // promotion guard no-ops for closed/past events.
        promoted = await this.capacity.promoteWaitlist(tx, u);
      }
      return u;
    });
    await this.capacity.notifyPromoted(promoted);
    const refundFailures: string[] = [];
    for (const b of cascadeCancelled) {
      if (!['PAID', 'PARTIALLY_REFUNDED'].includes(b.paymentStatus) || b.totalCents <= 0) continue;
      const payment = await this.prisma.payment.findFirst({
        where: { eventBookingId: b.id, status: { in: ['PAID', 'PARTIALLY_REFUNDED'] } },
        orderBy: { createdAt: 'desc' },
      });
      if (!payment || !this.payments) {
        if (payment) refundFailures.push(b.code);
        continue;
      }
      try {
        await this.payments.refund(payment.id, {
          reason: 'Event cancelled by restaurant',
          idempotencyKey: `event-cancel:${b.id}`,
        }, actorId);
        await this.prisma.eventBooking.updateMany({
          where: { id: b.id }, data: { paymentStatus: 'REFUNDED' },
        });
      } catch (err) {
        refundFailures.push(b.code);
        this.logger?.error(
          `Event ${id} cancelled but refund for booking ${b.code} failed: ${String(err)}`,
        );
      }
    }
    return {
      ...(await this.capacity.present(updated)),
      ...(cascadeCancelled.length
        ? {
            bookingsCancelled: cascadeCancelled.map((b) => b.code),
            ...(refundFailures.length ? { refundFailures } : {}),
          }
        : {}),
      ...(promoted.length
        ? { promotedFromWaitlist: promoted.map((b) => b.code) }
        : {}),
    };
  }

  async adminDelete(id: string, actorId: string) {
    const event = await this.prisma.event.findFirst({ where: { id, deletedAt: null } });
    if (!event) throw AppError.notFound('Event');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${id} FOR UPDATE`;
      const activeBookings = await tx.eventBooking.count({
        where: {
          eventId: id,
          status: { in: ['CONFIRMED', 'PENDING_PAYMENT', 'WAITLISTED'] },
        },
      });
      if (activeBookings > 0) {
        throw AppError.conflict(
          `This event still has ${activeBookings} active booking(s). Cancel the event first (bookings are cancelled and paid guests refunded), then delete it.`,
        );
      }
      await tx.event.update({ where: { id }, data: { deletedAt: new Date() } });
      await writeAudit(tx, {
        actorId, action: 'event.delete', entityType: 'Event', entityId: id,
        before: { title: event.title, status: event.status },
      });
    });
    return { id, deleted: true };
  }

  async adminCreateTier(eventId: string, dto: UpsertTierDto, actorId: string) {
    const event = await this.prisma.event.findFirst({ where: { id: eventId, deletedAt: null } });
    if (!event) throw AppError.notFound('Event');
    return this.prisma.$transaction(async (tx) => {
      const tier = await tx.eventTier.create({
        data: {
          eventId, name: dto.name, priceCents: dto.priceCents,
          capacity: dto.capacity ?? null, sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'event.tier_create', entityType: 'EventTier', entityId: tier.id,
        after: { eventId, name: tier.name, priceCents: tier.priceCents },
      });
      return tier;
    });
  }

  async adminUpdateTier(tierId: string, dto: Partial<UpsertTierDto>, actorId: string) {
    const tier = await this.prisma.eventTier.findUnique({ where: { id: tierId } });
    if (!tier) throw AppError.notFound('Event tier');
    let promoted: EventBooking[] = [];
    const updatedTier = await this.prisma.$transaction(async (tx) => {
      // Same event row lock book() takes (round2-C12): capacity is
      // checked against seats already booked (confirmed/attended +
      // unexpired payment holds) while no booking can slip in between,
      // so booked can never exceed the tier capacity being set.
      await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${tier.eventId} FOR UPDATE`;
      if (dto.capacity !== undefined && dto.capacity !== null) {
        const agg = await tx.eventBooking.aggregate({
          where: bookedWhere(tier.eventId, tierId),
          _sum: { quantity: true },
        });
        const booked = agg._sum?.quantity ?? 0;
        if (dto.capacity < booked) {
          throw validationError(
            `capacity cannot be below the ${booked} seat(s) already booked for this tier.`,
            'capacity',
          );
        }
      }
      const updated = await tx.eventTier.update({
        where: { id: tierId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.priceCents !== undefined ? { priceCents: dto.priceCents } : {}),
          ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
          ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await writeAudit(tx, {
        actorId, action: 'event.tier_update', entityType: 'EventTier', entityId: tierId,
        before: { priceCents: tier.priceCents }, after: { priceCents: updated.priceCents },
      });
      // Tier capacity growth / reactivation frees seats for this
      // tier's waitlist; promote under the same event lock.
      const grew =
        (dto.capacity !== undefined &&
          (dto.capacity === null || tier.capacity === null || dto.capacity > tier.capacity)) ||
        (dto.isActive === true && !tier.isActive);
      if (grew) {
        const event = await tx.event.findUnique({
          where: { id: tier.eventId }, include: { tiers: true },
        });
        if (event) promoted = await this.capacity.promoteWaitlist(tx, event);
      }
      return updated;
    });
    await this.capacity.notifyPromoted(promoted);
    return promoted.length
      ? { ...updatedTier, promotedFromWaitlist: promoted.map((b) => b.code) }
      : updatedTier;
  }

  async adminDeleteTier(tierId: string, actorId: string) {
    const tier = await this.prisma.eventTier.findUnique({ where: { id: tierId } });
    if (!tier) throw AppError.notFound('Event tier');
    // Count + delete/deactivate under the event row lock book() takes:
    // counting outside let a booking land between count and delete,
    // turning the delete into an FK failure (or orphaning the tier).
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${tier.eventId} FOR UPDATE`;
      const bookings = await tx.eventBooking.count({ where: { tierId } });
      if (bookings > 0) {
        const u = await tx.eventTier.update({
          where: { id: tierId }, data: { isActive: false },
        });
        await writeAudit(tx, {
          actorId, action: 'event.tier_deactivate',
          entityType: 'EventTier', entityId: tierId,
          before: { isActive: tier.isActive },
          after: { isActive: false, bookings },
        });
        return { ...u, note: 'Tier has bookings, so it was deactivated instead of deleted.' };
      }
      await tx.eventTier.delete({ where: { id: tierId } });
      await writeAudit(tx, {
        actorId, action: 'event.tier_delete', entityType: 'EventTier', entityId: tierId,
      });
      return { id: tierId, deleted: true };
    });
  }

  async adminCheckIn(bookingId: string, actorId: string) {
    const booking = await this.prisma.eventBooking.findUnique({ where: { id: bookingId } });
    if (!booking) throw AppError.notFound('Event booking');
    if (booking.status !== 'CONFIRMED') {
      throw AppError.conflict(
        `Only a CONFIRMED booking can be checked in (current: ${booking.status}).`,
      );
    }
    if (booking.totalCents > 0 && booking.paymentStatus !== 'PAID') {
      throw AppError.conflict(
        'This booking has not been paid yet; collect payment before check-in.',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.eventBooking.updateMany({
        where: { id: bookingId, status: 'CONFIRMED' },
        data: { status: 'ATTENDED', holdExpiresAt: null },
      });
      if (claimed.count === 0) throw AppError.conflict('Booking was already checked in or cancelled.');
      await writeAudit(tx, {
        actorId, action: 'event.booking_check_in',
        entityType: 'EventBooking', entityId: bookingId,
      });
      return tx.eventBooking.findUniqueOrThrow({ where: { id: bookingId } });
    });
    return { reference: updated.code, status: updated.status };
  }
}
