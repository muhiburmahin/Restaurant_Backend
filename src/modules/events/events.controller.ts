import {
  Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch,
  Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import {
  AdminEventBookingListResponseDto, AdminUpdateEventResponseDto,
  AdminUpdateEventTierResponseDto, CancelEventBookingResponseDto,
  CheckInEventBookingResponseDto, ConfirmStubEventBookingResponseDto,
  EventDeletedResponseDto, EventListResponseDto, EventResponseDto,
  EventTierDeletedResponseDto, EventTierResponseDto,
} from './events-response.dto';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Idempotent } from '../../common/idempotency/idempotency';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  bookEventSchema, bookingQuerySchema, eventQuerySchema,
  guestBookingActionSchema, updateEventSchema, updateTierSchema,
  upsertEventSchema, upsertTierSchema,
} from './events.validation';
import {
  BookEventDto, BookingQueryDto, CreateEventBookingResponseDto,
  EventBookingPaymentIntentResponseDto, EventQueryDto,
  GuestBookingActionDto, UpdateEventDto, UpdateTierDto, UpsertEventDto,
  UpsertTierDto,
} from './events.dto';
import { EventsService } from './events.facade';

@ApiTags('events')
@ApiErrorEnvelopeResponses()
@Controller('public/events')
export class PublicEventsController {
  constructor(private readonly service: EventsService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(EventListResponseDto)
  @Get()
  @ApiOperation({ summary: 'Upcoming events with honest seats-left' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'startsAt:asc' })
  @ApiQuery({ name: 'search', required: false, example: 'tasting' })
  @ApiQuery({ name: 'category', required: false, example: 'TASTING' })
  @ApiQuery({ name: 'status', required: false, example: 'PUBLISHED' })
  list(@Query(new ZodValidationPipe(eventQuerySchema)) q: EventQueryDto) {
    return this.service.publicList(q);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(EventListResponseDto)
  @Get('past')
  @ApiOperation({ summary: 'Past events' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'startsAt:desc' })
  @ApiQuery({ name: 'search', required: false, example: 'tasting' })
  @ApiQuery({ name: 'category', required: false, example: 'TASTING' })
  @ApiQuery({ name: 'status', required: false, example: 'PAST' })
  past(@Query(new ZodValidationPipe(eventQuerySchema)) q: EventQueryDto) {
    return this.service.publicPastList(q);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(EventResponseDto)
  @Get(':id')
  @ApiOperation({ summary: 'Upcoming event detail by id or slug' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.publicDetail(id);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Idempotent('events.book')
  @ApiCreatedTypedEnvelopeResponse(CreateEventBookingResponseDto)
  @Post(':id/bookings')
  @ApiOperation({ summary: 'Book tickets / free RSVP / join waitlist' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  book(@Param('id', new ZodValidationPipe(idParamSchema)) id: string, @Body(new ZodValidationPipe(bookEventSchema)) dto: BookEventDto) {
    return this.service.book(id, dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ConfirmStubEventBookingResponseDto)
  @Post('bookings/:bookingId/confirm-stub')
  @ApiOperation({ summary: 'Demo only: confirm a stub event payment when Stripe is not configured' })
  @ApiParam({ name: 'bookingId', example: 'clx1a2b3c0005abcd1234efgh' })
  confirmStub(@Param('bookingId', new ZodValidationPipe(idParamSchema)) bookingId: string) {
    return this.service.confirmStubBooking(bookingId);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(CancelEventBookingResponseDto)
  @Post('bookings/:bookingId/cancel')
  @ApiOperation({ summary: 'Guest-cancel a booking (id + guest email; refunds if paid)' })
  @ApiParam({ name: 'bookingId', example: 'clx1a2b3c0005abcd1234efgh' })
  guestCancel(
    @Param('bookingId', new ZodValidationPipe(idParamSchema)) bookingId: string,
    @Body(new ZodValidationPipe(guestBookingActionSchema)) dto: GuestBookingActionDto,
  ) {
    return this.service.guestCancelBooking(bookingId, dto.guestEmail);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(EventBookingPaymentIntentResponseDto)
  @Post('bookings/:bookingId/payment-intent')
  @ApiOperation({ summary: 'Re-issue payment intent for a pending/promoted booking' })
  @ApiParam({ name: 'bookingId', example: 'clx1a2b3c0005abcd1234efgh' })
  guestPaymentIntent(
    @Param('bookingId', new ZodValidationPipe(idParamSchema)) bookingId: string,
    @Body(new ZodValidationPipe(guestBookingActionSchema)) dto: GuestBookingActionDto,
  ) {
    return this.service.guestPaymentIntent(bookingId, dto.guestEmail);
  }
}

@ApiTags('admin-events')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/events')
export class AdminEventsController {
  constructor(private readonly service: EventsService) {}

  @ApiOkTypedEnvelopeResponse(EventListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List events incl. drafts/past (admin)' })
  @RequirePermissions('events.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'tasting' })
  @ApiQuery({ name: 'category', required: false, example: 'TASTING' })
  @ApiQuery({ name: 'status', required: false, example: 'PUBLISHED' })
  list(@Query(new ZodValidationPipe(eventQuerySchema)) q: EventQueryDto) {
    return this.service.adminList(q);
  }

  @ApiCreatedTypedEnvelopeResponse(EventResponseDto)
  @Post()
  @ApiOperation({ summary: 'Create an event' })
  @RequirePermissions('events.manage')
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(upsertEventSchema)) dto: UpsertEventDto) {
    return this.service.adminCreate(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminEventBookingListResponseDto)
  @Get('bookings')
  @ApiOperation({ summary: 'List event bookings (admin)' })
  @RequirePermissions('events.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'EO-EVT-1001' })
  @ApiQuery({ name: 'status', required: false, example: 'CONFIRMED' })
  @ApiQuery({ name: 'eventId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  bookings(@Query(new ZodValidationPipe(bookingQuerySchema)) q: BookingQueryDto) {
    return this.service.adminBookings(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminUpdateEventResponseDto)
  @Patch(':id')
  @ApiOperation({ summary: 'Update an event' })
  @RequirePermissions('events.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateEventSchema)) dto: UpdateEventDto,
  ) {
    return this.service.adminUpdate(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(EventDeletedResponseDto)
  @Delete(':id')
  @ApiOperation({ summary: 'Delete an event' })
  @RequirePermissions('events.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDelete(id, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(EventTierResponseDto)
  @Post(':id/tiers')
  @ApiOperation({ summary: 'Create a ticket tier for an event' })
  @RequirePermissions('events.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  createTier(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(upsertTierSchema)) dto: UpsertTierDto,
  ) {
    return this.service.adminCreateTier(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminUpdateEventTierResponseDto)
  @Patch('tiers/:tierId')
  @ApiOperation({ summary: 'Update a ticket tier' })
  @RequirePermissions('events.manage')
  @ApiParam({ name: 'tierId', example: 'clx1a2b3c0008abcd1234efgh' })
  updateTier(
    @CurrentUser() user: AuthenticatedUser,
    @Param('tierId', new ZodValidationPipe(idParamSchema)) tierId: string,
    @Body(new ZodValidationPipe(updateTierSchema)) dto: UpdateTierDto,
  ) {
    return this.service.adminUpdateTier(tierId, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(EventTierDeletedResponseDto)
  @Delete('tiers/:tierId')
  @ApiOperation({ summary: 'Delete a ticket tier' })
  @RequirePermissions('events.manage')
  @ApiParam({ name: 'tierId', example: 'clx1a2b3c0008abcd1234efgh' })
  deleteTier(@CurrentUser() user: AuthenticatedUser, @Param('tierId', new ZodValidationPipe(idParamSchema)) tierId: string) {
    return this.service.adminDeleteTier(tierId, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(CancelEventBookingResponseDto)
  @Post('bookings/:bookingId/cancel')
  @ApiOperation({ summary: 'Cancel an event booking (admin)' })
  @RequirePermissions('events.manage')
  @ApiParam({ name: 'bookingId', example: 'clx1a2b3c0005abcd1234efgh' })
  cancelBooking(@CurrentUser() user: AuthenticatedUser, @Param('bookingId', new ZodValidationPipe(idParamSchema)) bookingId: string) {
    return this.service.adminCancelBooking(bookingId, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(CheckInEventBookingResponseDto)
  @Post('bookings/:bookingId/check-in')
  @ApiOperation({ summary: 'Check in an event booking' })
  @RequirePermissions('events.manage')
  @ApiParam({ name: 'bookingId', example: 'clx1a2b3c0005abcd1234efgh' })
  checkIn(@CurrentUser() user: AuthenticatedUser, @Param('bookingId', new ZodValidationPipe(idParamSchema)) bookingId: string) {
    return this.service.adminCheckIn(bookingId, user.id);
  }
}
