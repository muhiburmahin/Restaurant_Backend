/**
 * Events service file — only re-exports the public names (service,
 * controllers, module, DTOs) so old imports keep working. The real logic is
 * in events.facade.ts and the events-*.service.ts files.
 */
// Public names that lived in this file before the round-10 split;
// re-exported so existing imports (app module, controllers, specs)
// are unchanged. The facade class itself is in events.facade.ts to
// keep the extracted controller/module free of import cycles.
export {
  BookEventDto, BookingQueryDto, EventCategoryDto, EventQueryDto,
  EventStatusDto, GuestBookingActionDto, UpdateEventDto, UpdateTierDto,
  UpsertEventDto, UpsertTierDto,
} from './events.dto';
export {
  BOOKING_STATUSES, EVENT_CATEGORIES, EVENT_HOLD_MINUTES, EVENT_STATUSES,
  bookedWhere, holdDeadline, presentBooking, seatsLeft,
} from './events-helpers';
export { EventsService } from './events.facade';
export {
  AdminEventsController, PublicEventsController,
} from './events.controller';
export { EventsModule } from './events.module';
