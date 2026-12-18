/**
 * Events queries service — read-only lists and details of events and
 * bookings for guests and admins.
 */
import type { Prisma } from '@prisma/client';
import { parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { assertEnumFilter } from '../audit-logs/shared.util';
import type { BookingQueryDto, EventQueryDto } from './events.dto';
import {
  BOOKING_STATUSES, EVENT_CATEGORIES, EVENT_STATUSES, presentBooking,
} from './events-helpers';
import { EventsCapacityService } from './events-capacity.service';

/** Public + admin event/booking reads. Composed by EventsService. */
export class EventsQueriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly capacity: EventsCapacityService,
  ) {}

  async publicList(q: EventQueryDto) {
    const category = assertEnumFilter(q.category, EVENT_CATEGORIES, 'category');
    assertEnumFilter(q.status, EVENT_STATUSES, 'status');
    await this.capacity.expireStaleHolds();
    const where: Prisma.EventWhereInput = {
      deletedAt: null,
      status: { in: ['PUBLISHED', 'SOLD_OUT'] },
      startsAt: { gte: new Date() },
      ...(category ? { category } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.event.findMany({
        where,
        orderBy: parseSort(q.sort, ['startsAt', 'title'], { startsAt: 'asc' }),
        skip: q.skip, take: q.take,
        include: { tiers: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } } },
      }),
      this.prisma.event.count({ where }),
    ]);
    return paginate(
      await this.capacity.presentMany(items),
      total, q.page, q.limit,
    );
  }

  async publicPastList(q: EventQueryDto) {
    const category = assertEnumFilter(q.category, EVENT_CATEGORIES, 'category');
    const where: Prisma.EventWhereInput = {
      deletedAt: null,
      OR: [
        { status: 'PAST' },
        { status: { in: ['PUBLISHED', 'SOLD_OUT'] }, startsAt: { lt: new Date() } },
      ],
      ...(category ? { category } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.event.findMany({
        where,
        orderBy: parseSort(q.sort, ['startsAt', 'title'], { startsAt: 'desc' }),
        skip: q.skip, take: q.take,
        include: { tiers: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } } },
      }),
      this.prisma.event.count({ where }),
    ]);
    return paginate(
      await this.capacity.presentMany(items),
      total, q.page, q.limit,
    );
  }

  async publicDetail(idOrSlug: string) {
    await this.capacity.expireStaleHolds();
    const event = await this.prisma.event.findFirst({
      where: {
        deletedAt: null,
        status: { in: ['PUBLISHED', 'SOLD_OUT'] },
        OR: [{ id: idOrSlug }, { slug: idOrSlug }],
      },
      include: { tiers: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } } },
    });
    if (!event) throw AppError.notFound('Event');
    return this.capacity.present(event);
  }

  // ------------------------------------------------------------------ admin
  async adminList(q: EventQueryDto) {
    const category = assertEnumFilter(q.category, EVENT_CATEGORIES, 'category');
    const status = assertEnumFilter(q.status, EVENT_STATUSES, 'status');
    await this.capacity.expireStaleHolds();
    const where: Prisma.EventWhereInput = {
      deletedAt: null,
      ...(category ? { category } : {}),
      ...(status ? { status } : {}),
      ...(q.search ? { title: { contains: q.search, mode: 'insensitive' } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.event.findMany({
        where,
        orderBy: parseSort(q.sort, ['startsAt', 'title', 'createdAt'], { startsAt: 'desc' }),
        skip: q.skip, take: q.take,
        include: { tiers: { orderBy: { sortOrder: 'asc' } } },
      }),
      this.prisma.event.count({ where }),
    ]);
    return paginate(await this.capacity.presentMany(items), total, q.page, q.limit);
  }

  async adminBookings(q: BookingQueryDto) {
    const status = assertEnumFilter(q.status, BOOKING_STATUSES, 'status');
    await this.capacity.expireStaleHolds(q.eventId);
    const where: Prisma.EventBookingWhereInput = {
      ...(q.eventId ? { eventId: q.eventId } : {}),
      ...(status ? { status } : {}),
      ...(q.search
        ? {
            OR: [
              { code: { contains: q.search, mode: 'insensitive' } },
              { guestName: { contains: q.search, mode: 'insensitive' } },
              { guestEmail: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.eventBooking.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'quantity']),
        skip: q.skip, take: q.take,
        include: {
          event: { select: { id: true, title: true, startsAt: true } },
          tier: { select: { id: true, name: true } },
        },
      }),
      this.prisma.eventBooking.count({ where }),
    ]);
    return paginate(items.map(presentBooking), total, q.page, q.limit);
  }
}
