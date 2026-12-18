import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { ModifyReservationResponseDto } from '../reservations/reservations.dto';
import {
  AccountCancelOrderResponseDto,
  AccountCancelReservationResponseDto,
  AccountOrderListResponseDto,
  AccountOrderResponseDto,
  AccountReorderResponseDto,
  AccountReservationListResponseDto,
  AccountReservationResponseDto,
} from './account-response.dto';
import { AccountService } from './account.service';
import {
  AccountCancelDto,
  AccountModifyReservationDto,
  AccountOrdersQueryDto,
  AccountReservationsQueryDto,
} from './account.dto';
import { AuthenticatedOnly } from '../../common/decorators/authenticated-only.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  accountCancelSchema,
  accountModifyReservationSchema,
  accountOrdersQuerySchema,
  accountReservationsQuerySchema,
} from './account.validation';

/**
 * My Account bookings/orders (design screen 20). Every route is
 * own-account only: the service matches rows by the caller's userId,
 * so another account's id reads as 404.
 */
@ApiTags('account')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('account')
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(AccountReservationListResponseDto)
  @Get('reservations')
  @ApiOperation({
    summary:
      'Own reservations, paginated (?scope=upcoming|past|all, default upcoming; ?status=, ?page=&limit=)',
  })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'EO-RES-1001' })
  @ApiQuery({ name: 'scope', required: false, example: 'upcoming' })
  @ApiQuery({ name: 'status', required: false, example: 'CONFIRMED' })
  listReservations(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(accountReservationsQuerySchema)) query: AccountReservationsQueryDto,
  ) {
    return this.account.listReservations(user.id, query);
  }

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(AccountReservationResponseDto)
  @Get('reservations/:id')
  @ApiOperation({ summary: 'Own reservation detail' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getReservation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.account.getReservation(user.id, id);
  }

  @AuthenticatedOnly()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ModifyReservationResponseDto)
  @Post('reservations/:id/modify')
  @ApiOperation({
    summary:
      'Modify own reservation (date/time/party/area/notes; deposit difference charged or refunded)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  modifyReservation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(accountModifyReservationSchema)) dto: AccountModifyReservationDto,
  ) {
    return this.account.modifyReservation(user.id, id, dto);
  }

  @AuthenticatedOnly()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AccountCancelReservationResponseDto)
  @Post('reservations/:id/cancel')
  @ApiOperation({
    summary:
      'Cancel own reservation (free inside the policy window; deposit rules applied)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  cancelReservation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(accountCancelSchema)) dto: AccountCancelDto,
  ) {
    return this.account.cancelReservation(user.id, id, dto);
  }

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(AccountOrderListResponseDto)
  @Get('orders')
  @ApiOperation({
    summary:
      'Own orders, paginated, with items + reorder data (?scope=active|past|all, default all; ?status=, ?page=&limit=)',
  })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'placedAt:desc' })
  @ApiQuery({ name: 'search', required: false, example: 'EO-ORD-1001' })
  @ApiQuery({ name: 'scope', required: false, example: 'active' })
  @ApiQuery({ name: 'status', required: false, example: 'NEW' })
  listOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(accountOrdersQuerySchema)) query: AccountOrdersQueryDto,
  ) {
    return this.account.listOrders(user.id, query);
  }

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(AccountOrderResponseDto)
  @Get('orders/:id')
  @ApiOperation({ summary: 'Own order detail with reorder data' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getOrder(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.account.getOrder(user.id, id);
  }

  @AuthenticatedOnly()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AccountReorderResponseDto)
  @Post('orders/:id/reorder')
  @ApiOperation({
    summary: 'Reorder cart data for an own order, at current prices/availability',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  reorderOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.account.reorderOrder(user.id, id);
  }

  @AuthenticatedOnly()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AccountCancelOrderResponseDto)
  @Post('orders/:id/cancel')
  @ApiOperation({
    summary: 'Cancel an own NEW order (balances restored, card refunded)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  cancelOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(accountCancelSchema)) dto: AccountCancelDto,
  ) {
    return this.account.cancelOrder(user.id, id, dto);
  }
}
