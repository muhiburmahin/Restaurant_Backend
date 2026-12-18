import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Headers,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { Throttle } from '@nestjs/throttler';
import { WaitlistService } from './waitlist.service';
import {
  AdminWaitlistEntryResponseDto,
  AdminWaitlistListResponseDto,
  JoinWaitlistDto,
  JoinWaitlistResponseDto,
  SeatWaitlistResponseDto,
  WaitlistEntryResponseDto,
  WaitlistActionDto,
  WaitlistGuestActionDto,
  WaitlistListQueryDto,
} from './waitlist.dto';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { validateGuestPhoneHeader } from '../../common/validation/header-validation';
import {
  joinWaitlistSchema,
  waitlistActionSchema,
  waitlistCodeParamSchema,
  waitlistGuestActionSchema,
  waitlistIdParamSchema,
  waitlistListQuerySchema,
  waitlistLookupQuerySchema,
} from './waitlist.validation';

const GUEST_THROTTLE = { default: { limit: 30, ttl: 60_000 } };

@ApiTags('waitlist')
@ApiErrorEnvelopeResponses()
@Controller()
export class WaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Public()
  @Throttle(GUEST_THROTTLE)
  @ApiCreatedTypedEnvelopeResponse(JoinWaitlistResponseDto)
  @Post('public/waitlist')
  @ApiOperation({ summary: 'Join the waitlist; returns live position + quoted wait range' })
  join(@Body(new ZodValidationPipe(joinWaitlistSchema)) dto: JoinWaitlistDto) {
    return this.waitlist.join(dto);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @ApiOkTypedEnvelopeResponse(WaitlistEntryResponseDto)
  @Get('public/waitlist/:code')
  @ApiOperation({
    summary: 'Live waitlist position by entry code + joining phone (x-waitlist-phone header)',
  })
  // Round 22C: optional in code (deprecated ?phone= fallback), but
  // @Headers alone made Swagger declare it required. Exact name
  // match merges into the parameter declaration (round 21A pattern).
  @ApiHeader({
    name: 'x-waitlist-phone', required: false,
    description: 'Joining phone for the lookup (7-15 digits, optional leading + and spaces/parentheses/hyphens; a malformed value is a 400). Preferred over the deprecated ?phone= query parameter: supply one of the two, header wins when both are sent.',
    schema: { type: 'string', maxLength: 25, example: '+1 (212) 555-0100' },
  })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiParam({ name: 'code', example: 'clx1a2b3c0000abcd1234efgh' })
  getByCode(
    @Param('code', new ZodValidationPipe(waitlistCodeParamSchema)) code: string,
    @Headers('x-waitlist-phone') phoneHeader?: string,
    @Query(new ZodValidationPipe(waitlistLookupQuerySchema))
    query?: { phone?: string },
  ) {
    return this.waitlist.getByCode(
      code,
      validateGuestPhoneHeader(phoneHeader, 'x-waitlist-phone') ??
        query?.phone ??
        '',
    );
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(WaitlistEntryResponseDto)
  @Post('public/waitlist/:code/lookup')
  @ApiOperation({ summary: 'Live waitlist position by entry code + phone in body' })
  @ApiParam({ name: 'code', example: 'clx1a2b3c0000abcd1234efgh' })
  lookup(@Param('code', new ZodValidationPipe(waitlistCodeParamSchema)) code: string, @Body(new ZodValidationPipe(waitlistGuestActionSchema)) dto: WaitlistGuestActionDto) {
    return this.waitlist.getByCode(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(WaitlistEntryResponseDto)
  @Post('public/waitlist/:code/claim')
  @ApiOperation({ summary: 'Claim the held table inside the hold window' })
  @ApiParam({ name: 'code', example: 'clx1a2b3c0000abcd1234efgh' })
  claim(@Param('code', new ZodValidationPipe(waitlistCodeParamSchema)) code: string, @Body(new ZodValidationPipe(waitlistGuestActionSchema)) dto: WaitlistGuestActionDto) {
    return this.waitlist.claim(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(WaitlistEntryResponseDto)
  @Post('public/waitlist/:code/extend')
  @ApiOperation({ summary: 'Extend the table hold once (+5 minutes by policy)' })
  @ApiParam({ name: 'code', example: 'clx1a2b3c0000abcd1234efgh' })
  extend(@Param('code', new ZodValidationPipe(waitlistCodeParamSchema)) code: string, @Body(new ZodValidationPipe(waitlistGuestActionSchema)) dto: WaitlistGuestActionDto) {
    return this.waitlist.extend(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(WaitlistEntryResponseDto)
  @Post('public/waitlist/:code/leave')
  @ApiOperation({ summary: 'Leave the waitlist' })
  @ApiParam({ name: 'code', example: 'clx1a2b3c0000abcd1234efgh' })
  leave(@Param('code', new ZodValidationPipe(waitlistCodeParamSchema)) code: string, @Body(new ZodValidationPipe(waitlistGuestActionSchema)) dto: WaitlistGuestActionDto) {
    return this.waitlist.leave(code, dto.phone);
  }

  // -------------------------------------------------------------- admin

  @ApiBearerAuth()
  @RequirePermissions('waitlist.read')
  @ApiOkTypedEnvelopeResponse(AdminWaitlistListResponseDto)
  @Get('admin/waitlist')
  @ApiOperation({ summary: 'Admin waitlist queue (active entries by default)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'joinedAt:asc' })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'locationSlug', required: false, example: 'flagship' })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  @ApiQuery({ name: 'status', required: false, example: 'WAITING' })
  list(@Query(new ZodValidationPipe(waitlistListQuerySchema)) query: WaitlistListQueryDto) {
    return this.waitlist.list(query);
  }

  @ApiBearerAuth()
  @RequirePermissions('waitlist.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminWaitlistEntryResponseDto)
  @Post('admin/waitlist/:id/notify')
  @ApiOperation({ summary: 'Table ready: notify guest and start the hold clock' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  notify(
    @Param('id', new ZodValidationPipe(waitlistIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(waitlistActionSchema)) dto: WaitlistActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.waitlist.notify(id, dto.tableId, user?.id);
  }

  @ApiBearerAuth()
  @RequirePermissions('waitlist.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(SeatWaitlistResponseDto)
  @Post('admin/waitlist/:id/seat')
  @ApiOperation({ summary: 'Seat the party' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  seat(
    @Param('id', new ZodValidationPipe(waitlistIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(waitlistActionSchema)) dto: WaitlistActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.waitlist.seat(id, dto.tableId, user?.id);
  }

  @ApiBearerAuth()
  @RequirePermissions('waitlist.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminWaitlistEntryResponseDto)
  @Post('admin/waitlist/:id/remove')
  @ApiOperation({ summary: 'Remove an entry from the queue' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  remove(
    @Param('id', new ZodValidationPipe(waitlistIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(waitlistActionSchema)) dto: WaitlistActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.waitlist.remove(id, dto.reason, user?.id);
  }

  @ApiBearerAuth()
  @RequirePermissions('waitlist.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminWaitlistEntryResponseDto)
  @Post('admin/waitlist/:id/expire')
  @ApiOperation({ summary: 'Expire an entry (hold lapsed / no response)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  expire(@Param('id', new ZodValidationPipe(waitlistIdParamSchema)) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.waitlist.expire(id, user?.id);
  }
}
