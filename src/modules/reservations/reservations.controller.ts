import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Headers,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { Throttle } from '@nestjs/throttler';
import { ReservationsService } from './reservations.service';
import {
  AdminCreateReservationDto,
  AdminReservationDetailResponseDto,
  AdminReservationListResponseDto,
  AdminReservationStatusResponseDto,
  AvailabilityDto,
  CancelReservationDto,
  CancelReservationResponseDto,
  CreateReservationDto,
  CreateReservationNoteDto,
  CreateReservationResponseDto,
  DeleteReservationNoteResponseDto,
  ModifyReservationDto,
  ModifyReservationResponseDto,
  ReservationListQueryDto,
  ReservationLookupResponseDto,
  ReservationNoteListResponseDto,
  ReservationAvailabilityResponseDto,
  ReservationNoteResponseDto,
  ReservationResponseDto,
  ResumeReservationPaymentResponseDto,
  ReservationStatusDto,
  ResumePaymentDto,
  UpdateReservationDto,
  VerifyReservationDto,
} from './reservations.dto';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { Idempotent } from '../../common/idempotency/idempotency';
import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { validateGuestPhoneHeader } from '../../common/validation/header-validation';
import { paginationQuerySchema } from '../../common/validation/zod-helpers';
import { PaginationDto } from '../../common/dto/pagination.dto';
import {
  adminCreateReservationSchema,
  availabilitySchema,
  cancelReservationSchema,
  createReservationSchema,
  modifyReservationSchema,
  reservationCodeParamSchema,
  reservationIdParamSchema,
  reservationListQuerySchema,
  reservationStatusSchema,
  resumePaymentSchema,
  updateReservationSchema,
  verifyReservationQuerySchema,
} from './reservations.validation';
import {
  createReservationNoteSchema,
  reservationNoteIdParamSchema,
} from './reservation-notes.validation';

const GUEST_THROTTLE = { default: { limit: 30, ttl: 60_000 } };

@ApiTags('reservations')
@ApiErrorEnvelopeResponses()
@Controller()
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ReservationAvailabilityResponseDto)
  @Post('public/reservations/availability')
  @ApiOperation({ summary: 'Available seating slots for a date + party size (America/New_York)' })
  availability(@Body(new ZodValidationPipe(availabilitySchema)) dto: AvailabilityDto) {
    return this.reservations.availability(dto);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @Idempotent('reservations.create')
  @ApiCreatedTypedEnvelopeResponse(CreateReservationResponseDto)
  @Post('public/reservations')
  @ApiOperation({
    summary:
      'Book a table as a guest (name + phone required, email optional); send a Bearer token to link the booking to your account. Deposit bookings return a payment intent and hold the table while paying.',
  })
  // Round 21A: optional in code (guest booking); exact name match
  // merges with the @Headers('authorization') parameter declaration.
  @ApiHeader({
    name: 'authorization', required: false,
    example: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example.signature',
    description: 'Optional Bearer access token: when present and valid the booking links to that account; omit it to book as a guest. An invalid token is ignored, not rejected.',
  })
  create(
    @Body(new ZodValidationPipe(createReservationSchema)) dto: CreateReservationDto,
    @Headers('authorization') authorization?: string,
  ) {
    // Optional Bearer auth: a signed-in guest's booking links to their
    // account (My Account); no/invalid token books as a guest.
    return this.reservations.create(dto, { admin: false, authorization });
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @ApiOkTypedEnvelopeResponse(ReservationLookupResponseDto)
  @Get('public/reservations/:code')
  @ApiOperation({
    summary:
      'Look up a reservation by code + booking phone (send phone in x-reservation-phone header; query phone is deprecated)',
  })
  // Round 22C: optional in code (deprecated ?phone= fallback), but
  // @Headers alone made Swagger declare it required. Exact name
  // match merges into the parameter declaration (round 21A pattern).
  @ApiHeader({
    name: 'x-reservation-phone', required: false,
    description: 'Booking phone for the lookup (7-15 digits, optional leading + and spaces/parentheses/hyphens; a malformed value is a 400). Preferred over the deprecated ?phone= query parameter: supply one of the two, header wins when both are sent.',
    schema: { type: 'string', maxLength: 25, example: '+1 (212) 555-0100' },
  })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiParam({ name: 'code', example: 'EO-RES-1001-X7K2' })
  getByCode(
    @Param('code', new ZodValidationPipe(reservationCodeParamSchema)) code: string,
    @Query(new ZodValidationPipe(verifyReservationQuerySchema)) query: VerifyReservationDto,
    @Headers('x-reservation-phone') phoneHeader?: string,
  ) {
    return this.reservations.getByCode(
      code,
      validateGuestPhoneHeader(phoneHeader, 'x-reservation-phone') ??
        query.phone ??
        '',
    );
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ReservationLookupResponseDto)
  @Post('public/reservations/:code/lookup')
  @ApiOperation({ summary: 'Look up a reservation by code + booking phone in the body' })
  @ApiParam({ name: 'code', example: 'EO-RES-1001-X7K2' })
  lookup(@Param('code', new ZodValidationPipe(reservationCodeParamSchema)) code: string, @Body(new ZodValidationPipe(resumePaymentSchema)) dto: ResumePaymentDto) {
    return this.reservations.getByCode(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ResumeReservationPaymentResponseDto)
  @Post('public/reservations/:code/resume-payment')
  @ApiOperation({
    summary: 'Resume deposit payment for a pending hold (phone in body)',
  })
  @ApiParam({ name: 'code', example: 'EO-RES-1001-X7K2' })
  resumePayment(@Param('code', new ZodValidationPipe(reservationCodeParamSchema)) code: string, @Body(new ZodValidationPipe(resumePaymentSchema)) dto: ResumePaymentDto) {
    return this.reservations.resumePayment(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(CancelReservationResponseDto)
  @Post('public/reservations/:code/cancel')
  @ApiOperation({ summary: 'Cancel a reservation (free inside the policy window; deposit rules applied)' })
  @ApiParam({ name: 'code', example: 'EO-RES-1001-X7K2' })
  cancel(@Param('code', new ZodValidationPipe(reservationCodeParamSchema)) code: string, @Body(new ZodValidationPipe(cancelReservationSchema)) dto: CancelReservationDto) {
    return this.reservations.cancelByCode(code, dto);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ModifyReservationResponseDto)
  @Post('public/reservations/:code/modify')
  @ApiOperation({ summary: 'Modify date/time/party/area; deposit difference charged or refunded' })
  @ApiParam({ name: 'code', example: 'EO-RES-1001-X7K2' })
  modify(@Param('code', new ZodValidationPipe(reservationCodeParamSchema)) code: string, @Body(new ZodValidationPipe(modifyReservationSchema)) dto: ModifyReservationDto) {
    return this.reservations.modifyByCode(code, dto);
  }

  // -------------------------------------------------------------- admin

  @ApiBearerAuth()
  @RequirePermissions('reservations.read')
  @ApiOkTypedEnvelopeResponse(AdminReservationListResponseDto)
  @Get('admin/reservations')
  @ApiOperation({ summary: 'Admin reservations list (date/status/area/search filters)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'EO-RES-1001' })
  @ApiQuery({ name: 'status', required: false, example: 'CONFIRMED' })
  @ApiQuery({ name: 'areaSlug', required: false, example: 'chefs-counter' })
  @ApiQuery({ name: 'locationSlug', required: false, example: 'flagship' })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  list(@Query(new ZodValidationPipe(reservationListQuerySchema)) query: ReservationListQueryDto) {
    return this.reservations.list(query);
  }

  @ApiBearerAuth()
  @RequirePermissions('reservations.read')
  @ApiOkTypedEnvelopeResponse(AdminReservationDetailResponseDto)
  @Get('admin/reservations/:id')
  @ApiOperation({ summary: 'Admin reservation detail (history, payments, notes)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getAdmin(@Param('id', new ZodValidationPipe(reservationIdParamSchema)) id: string) {
    return this.reservations.getAdmin(id);
  }

  @ApiBearerAuth()
  @RequirePermissions('reservations.create')
  @ApiCreatedTypedEnvelopeResponse(CreateReservationResponseDto)
  @Post('admin/reservations')
  @ApiOperation({ summary: 'Admin/phone/walk-in booking (bypasses online window + party cap)' })
  adminCreate(
    @Body(new ZodValidationPipe(adminCreateReservationSchema)) dto: AdminCreateReservationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // Round 13: waiving the deposit is a manager money decision
    // (reservations.override), not part of reservations.create — HOST
    // holds create but must not waive deposits.
    if (
      dto.waiveDeposit === true &&
      !user?.permissions?.includes('reservations.override')
    ) {
      throw AppError.forbidden(
        'Missing required permission(s): reservations.override.',
      );
    }
    return this.reservations.create(dto, { admin: true, actorId: user?.id });
  }

  @ApiBearerAuth()
  @RequirePermissions('reservations.update')
  @ApiOkTypedEnvelopeResponse(ReservationResponseDto)
  @Patch('admin/reservations/:id')
  @ApiOperation({ summary: 'Update guest details/notes (optimistic-concurrency version supported)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @Param('id', new ZodValidationPipe(reservationIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateReservationSchema)) dto: UpdateReservationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.reservations.update(id, dto, user?.id);
  }

  @ApiBearerAuth()
  @RequirePermissions('reservations.update')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminReservationStatusResponseDto)
  @Post('admin/reservations/:id/status')
  @ApiOperation({
    summary: 'Status transition: confirm / seat / complete / no-show / cancel (state-machine guarded)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  changeStatus(
    @Param('id', new ZodValidationPipe(reservationIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(reservationStatusSchema)) dto: ReservationStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // Round 13: embedded privileged actions inside the status write.
    // CANCELLED runs the deposit-refund cancel path and must require
    // reservations.cancel (previously no route required it at all);
    // waiveDeposit / waiveDepositForfeit / managerOverride are manager
    // money/policy decisions and require reservations.override. HOST
    // holds reservations.update + cancel but not override.
    const granted = user?.permissions ?? [];
    if (dto.status === 'CANCELLED' && !granted.includes('reservations.cancel')) {
      throw AppError.forbidden(
        'Missing required permission(s): reservations.cancel.',
      );
    }
    if (
      (dto.waiveDeposit === true ||
        dto.waiveDepositForfeit === true ||
        dto.managerOverride === true) &&
      !granted.includes('reservations.override')
    ) {
      throw AppError.forbidden(
        'Missing required permission(s): reservations.override.',
      );
    }
    return this.reservations.changeStatus(id, dto, user?.id);
  }

  // Internal staff notes: admin-only, never exposed on public or
  // account reservation views.
  @ApiBearerAuth()
  @RequirePermissions('reservations.read')
  @ApiOkTypedEnvelopeResponse(ReservationNoteListResponseDto)
  @Get('admin/reservations/:id/notes')
  @ApiOperation({ summary: 'List internal staff notes for a reservation (admin only)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  listNotes(
    @Param('id', new ZodValidationPipe(reservationIdParamSchema)) id: string,
    @Query(new ZodValidationPipe(paginationQuerySchema)) q: PaginationDto,
  ) {
    return this.reservations.listNotes(id, q);
  }

  @ApiBearerAuth()
  @RequirePermissions('reservations.update')
  @ApiCreatedTypedEnvelopeResponse(ReservationNoteResponseDto)
  @Post('admin/reservations/:id/notes')
  @ApiOperation({ summary: 'Add an internal staff note (never shown to the guest)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  addNote(
    @Param('id', new ZodValidationPipe(reservationIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(createReservationNoteSchema)) dto: CreateReservationNoteDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.reservations.addNote(id, dto, user?.id);
  }

  @ApiBearerAuth()
  @RequirePermissions('reservations.update')
  @ApiOkTypedEnvelopeResponse(DeleteReservationNoteResponseDto)
  @Delete('admin/reservations/:id/notes/:noteId')
  @ApiOperation({ summary: 'Delete an internal staff note' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiParam({ name: 'noteId', example: 'clx1a2b3c0006abcd1234efgh' })
  deleteNote(
    @Param('id', new ZodValidationPipe(reservationIdParamSchema)) id: string,
    @Param('noteId', new ZodValidationPipe(reservationNoteIdParamSchema)) noteId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.reservations.deleteNote(id, noteId, user?.id);
  }
}
