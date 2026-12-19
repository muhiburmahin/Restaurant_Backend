import {
  Injectable, Logger, OnModuleInit, Optional,
} from '@nestjs/common';
import { JobsService } from '../../common/jobs/jobs.service';
import { PrismaService } from '../../database/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import type {
  BookEventDto, BookingQueryDto, EventQueryDto, UpsertEventDto,
  UpsertTierDto,
} from './events.dto';
import { EventsAdminService } from './events-admin.service';
import { EventsBookingService } from './events-booking.service';
import { EventsCapacityService } from './events-capacity.service';
import { EventsQueriesService } from './events-queries.service';

@Injectable()
export class EventsService implements OnModuleInit {
  private readonly logger = new Logger(EventsService.name);
  private readonly capacity: EventsCapacityService;
  private readonly queries: EventsQueriesService;
  private readonly booking: EventsBookingService;
  private readonly admin: EventsAdminService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    @Optional() private readonly jobs?: JobsService,
  ) {
    this.capacity = new EventsCapacityService(prisma, payments, this.logger);
    this.queries = new EventsQueriesService(prisma, this.capacity);
    this.booking = new EventsBookingService(
      prisma, payments, this.capacity, this.logger,
    );
    this.admin = new EventsAdminService(prisma, this.capacity, payments, this.logger);
  }

  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    this.jobs?.register('events.expire-payment-holds', async (now) => {
      const expired = await this.expireStaleHolds(undefined, now);
      if (expired > 0) this.logger.log(`Expired ${expired} unpaid event hold(s).`);
    });
  }

  expireStaleHolds(eventId?: string, now?: Date): Promise<number> {
    return this.capacity.expireStaleHolds(eventId, now);
  }

  publicList(q: EventQueryDto) {
    return this.queries.publicList(q);
  }

  publicPastList(q: EventQueryDto) {
    return this.queries.publicPastList(q);
  }

  publicDetail(idOrSlug: string) {
    return this.queries.publicDetail(idOrSlug);
  }

  book(eventId: string, dto: BookEventDto, userId?: string) {
    return this.booking.book(eventId, dto, userId);
  }

  /** Guest re-issues a payment intent for a pending/promoted booking. */
  guestPaymentIntent(bookingId: string, guestEmail: string) {
    return this.booking.guestPaymentIntent(bookingId, guestEmail);
  }

  confirmStubBooking(bookingId: string) {
    return this.booking.confirmStubBooking(bookingId);
  }

  adminList(q: EventQueryDto) {
    return this.queries.adminList(q);
  }

  adminCreate(dto: UpsertEventDto, actorId: string) {
    return this.admin.adminCreate(dto, actorId);
  }

  adminUpdate(id: string, dto: Partial<UpsertEventDto>, actorId: string) {
    return this.admin.adminUpdate(id, dto, actorId);
  }

  adminDelete(id: string, actorId: string) {
    return this.admin.adminDelete(id, actorId);
  }

  adminCreateTier(eventId: string, dto: UpsertTierDto, actorId: string) {
    return this.admin.adminCreateTier(eventId, dto, actorId);
  }

  adminUpdateTier(tierId: string, dto: Partial<UpsertTierDto>, actorId: string) {
    return this.admin.adminUpdateTier(tierId, dto, actorId);
  }

  adminDeleteTier(tierId: string, actorId: string) {
    return this.admin.adminDeleteTier(tierId, actorId);
  }

  adminBookings(q: BookingQueryDto) {
    return this.queries.adminBookings(q);
  }

  adminCancelBooking(bookingId: string, actorId: string) {
    return this.booking.adminCancelBooking(bookingId, actorId);
  }

  /** Guest cancel: booking id + matching guest email. Refunds if paid. */
  guestCancelBooking(bookingId: string, guestEmail: string) {
    return this.booking.guestCancelBooking(bookingId, guestEmail);
  }

  adminCheckIn(bookingId: string, actorId: string) {
    return this.admin.adminCheckIn(bookingId, actorId);
  }
}
