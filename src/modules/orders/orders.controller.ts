import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Headers,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { Throttle } from '@nestjs/throttler';
import { OrdersService } from './orders.service';
import {
  AdminCancelOrderResponseDto,
  AdminOrderDetailResponseDto,
  AdminOrderListResponseDto,
  AdminOrderStatusResponseDto,
  CancelOrderDto,
  CreateOrderDto,
  CreateOrderResponseDto,
  GuestCancelOrderResponseDto,
  OrderListQueryDto,
  OrderPaymentIntentResponseDto,
  OrderResponseDto,
  OrderStatusDto,
  QuoteOrderDto,
  QuoteOrderResponseDto,
  ReorderOrderResponseDto,
  VerifyOrderDto,
} from './orders.dto';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { Idempotent } from '../../common/idempotency/idempotency';
import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  cancelOrderSchema,
  createOrderSchema,
  orderCodeParamSchema,
  orderIdParamSchema,
  orderListQuerySchema,
  orderStatusSchema,
  quoteOrderSchema,
  verifyOrderSchema,
} from './orders.validation';

const GUEST_THROTTLE = { default: { limit: 30, ttl: 60_000 } };

@ApiTags('orders')
@ApiErrorEnvelopeResponses()
@Controller()
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(QuoteOrderResponseDto)
  @Post('public/orders/quote')
  @ApiOperation({
    summary:
      'Server-priced quote: items/variants/modifiers, promo -> gift card -> points stacking, tax, fees, tip (none pre-selected)',
  })
  // Round 21A: @Headers('authorization') alone made Swagger declare
  // this required; it is optional in code (guest quote). Exact name
  // match merges into the parameter declaration instead of doubling.
  @ApiHeader({
    name: 'authorization', required: false,
    example: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example.signature',
    description: 'Optional Bearer access token: when present and valid the quote is priced for that account (e.g. loyalty points); omit it for a guest quote. An invalid token is ignored, not rejected.',
  })
  quote(@Body(new ZodValidationPipe(quoteOrderSchema)) dto: QuoteOrderDto, @Headers('authorization') authorization?: string) {
    return this.orders.quote(dto, authorization);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @Idempotent('orders.create')
  @ApiCreatedTypedEnvelopeResponse(CreateOrderResponseDto)
  @Post('public/orders')
  @ApiOperation({
    summary:
      'Place a guest order (name + phone required, email optional). Card returns a Stripe intent; pay-at-pickup supported.',
  })
  @ApiHeader({
    name: 'authorization', required: false,
    example: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example.signature',
    description: 'Optional Bearer access token: when present and valid the order links to that account; omit it to order as a guest. An invalid token is ignored, not rejected.',
  })
  create(@Body(new ZodValidationPipe(createOrderSchema)) dto: CreateOrderDto, @Headers('authorization') authorization?: string) {
    return this.orders.create(dto, authorization);
  }

  // Phone travels in the POST body, never the query string (which
  // lands in access logs / browser history).
  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(OrderResponseDto)
  @Post('public/orders/:code/track')
  @ApiOperation({ summary: 'Order tracking by code + phone (phone in body)' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiParam({ name: 'code', example: 'EO-ORD-1001-X7K2' })
  getByCode(@Param('code', new ZodValidationPipe(orderCodeParamSchema)) code: string, @Body(new ZodValidationPipe(verifyOrderSchema)) dto: VerifyOrderDto) {
    return this.orders.getByCode(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ReorderOrderResponseDto)
  @Post('public/orders/:code/reorder')
  @ApiOperation({ summary: 'Reorder cart data with current availability and prices' })
  @ApiParam({ name: 'code', example: 'EO-ORD-1001-X7K2' })
  reorder(@Param('code', new ZodValidationPipe(orderCodeParamSchema)) code: string, @Body(new ZodValidationPipe(verifyOrderSchema)) dto: VerifyOrderDto) {
    return this.orders.reorder(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(OrderPaymentIntentResponseDto)
  @Post('public/orders/:code/payment-intent')
  @ApiOperation({ summary: 'Retry card payment for an unpaid order' })
  @ApiParam({ name: 'code', example: 'EO-ORD-1001-X7K2' })
  retryPayment(@Param('code', new ZodValidationPipe(orderCodeParamSchema)) code: string, @Body(new ZodValidationPipe(verifyOrderSchema)) dto: VerifyOrderDto) {
    return this.orders.retryPayment(code, dto.phone);
  }

  @Public()
  @Throttle(GUEST_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(GuestCancelOrderResponseDto)
  @Post('public/orders/:code/cancel')
  @ApiOperation({ summary: 'Guest-cancel a NEW order (balances restored, card refunded)' })
  @ApiParam({ name: 'code', example: 'EO-ORD-1001-X7K2' })
  cancel(@Param('code', new ZodValidationPipe(orderCodeParamSchema)) code: string, @Body(new ZodValidationPipe(cancelOrderSchema)) dto: CancelOrderDto) {
    return this.orders.cancelByCode(code, dto.phone, dto.reason);
  }

  // -------------------------------------------------------------- admin

  @ApiBearerAuth()
  @RequirePermissions('orders.read')
  @ApiOkTypedEnvelopeResponse(AdminOrderListResponseDto)
  @Get('admin/orders')
  @ApiOperation({ summary: 'Admin orders pipeline (status/type/search filters)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'placedAt:desc' })
  @ApiQuery({ name: 'search', required: false, example: 'EO-ORD-1001' })
  @ApiQuery({ name: 'status', required: false, example: 'NEW' })
  @ApiQuery({ name: 'type', required: false, example: 'DELIVERY' })
  list(@Query(new ZodValidationPipe(orderListQuerySchema)) query: OrderListQueryDto) {
    return this.orders.list(query);
  }

  @ApiBearerAuth()
  @RequirePermissions('orders.read')
  @ApiOkTypedEnvelopeResponse(AdminOrderDetailResponseDto)
  @Get('admin/orders/:id')
  @ApiOperation({ summary: 'Admin order detail with payments' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getAdmin(@Param('id', new ZodValidationPipe(orderIdParamSchema)) id: string) {
    return this.orders.getAdmin(id);
  }

  @ApiBearerAuth()
  @RequirePermissions('orders.update')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminOrderStatusResponseDto)
  @Post('admin/orders/:id/status')
  @ApiOperation({
    summary:
      'Pipeline transition (accept/preparing/ready/out-for-delivery/collected/delivered/cancel; kitchen role holds orders.update)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  changeStatus(
    @Param('id', new ZodValidationPipe(orderIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(orderStatusSchema)) dto: OrderStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // Round 13: CANCELLED is not a pipeline step, it is the refund-
    // triggering cancel. HOST/KITCHEN hold orders.update (pipeline)
    // but not orders.cancel — without this check they could cancel +
    // refund any order through the status route, bypassing the
    // dedicated orders.cancel route below.
    if (
      dto.status === 'CANCELLED' &&
      !user?.permissions?.includes('orders.cancel')
    ) {
      throw AppError.forbidden(
        'Missing required permission(s): orders.cancel.',
      );
    }
    return this.orders.changeStatus(id, dto, user?.id);
  }

  @ApiBearerAuth()
  @RequirePermissions('orders.cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminCancelOrderResponseDto)
  @Post('admin/orders/:id/cancel')
  @ApiOperation({ summary: 'Admin cancel with refund trigger (reason required)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  adminCancel(
    @Param('id', new ZodValidationPipe(orderIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(orderStatusSchema)) dto: OrderStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orders.changeStatus(
      id,
      { ...dto, status: 'CANCELLED' },
      user?.id,
    );
  }
}
