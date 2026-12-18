import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  AdminPaymentListResponseDto, AdminPaymentResponseDto,
  AdminRefundListResponseDto, RefundResultResponseDto,
  StripeWebhookResponseDto,
} from './payments-response.dto';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { PaymentsService } from './payments.service';
import {
  ConfirmPaymentStatusResponseDto,
  PaymentIntentResponseDto,
  PaymentListQueryDto,
  PaymentStatusResponseDto,
  RefundDto,
  RefundListQueryDto,
} from './payments.dto';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { Idempotent } from '../../common/idempotency/idempotency';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  paymentIdParamSchema,
  paymentListQuerySchema,
  refundListQuerySchema,
  refundSchema,
} from './payments.validation';

type RawBodyRequest = Request & { rawBody?: Buffer };


@ApiTags('payments')
@ApiExtraModels(PaymentIntentResponseDto)
@ApiErrorEnvelopeResponses()
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /**
   * Stripe webhook. Public by necessity (Stripe cannot log in) but
   * signature-verified against the raw body whenever a webhook secret
   * is configured; labelled stub mode otherwise. The raw body is
   * deliberately NOT Zod/class-validator parsed before signature
   * verification — no @Body() pipe on this route, ever.
   */
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(StripeWebhookResponseDto)
  @Post('payments/stripe/webhook')
  @ApiOperation({ summary: 'Stripe webhook (raw body, signature verified, idempotent)' })
  webhook(@Req() req: RawBodyRequest) {
    const signature = req.headers['stripe-signature'];
    return this.payments.handleWebhook(
      req.rawBody,
      typeof signature === 'string' ? signature : undefined,
    );
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkTypedEnvelopeResponse(PaymentStatusResponseDto)
  @Get('payments/:id/status')
  @ApiOperation({ summary: 'Guest-safe payment status by payment id' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  status(@Param('id', new ZodValidationPipe(paymentIdParamSchema)) id: string) {
    return this.payments.getStatus(id);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ConfirmPaymentStatusResponseDto)
  @Post('payments/:id/confirm-status')
  @ApiOperation({
    summary:
      'Confirm payment status server-side (Stripe retrieve, or labelled stub demo confirm). Never trusts the browser redirect.',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  confirmStatus(@Param('id', new ZodValidationPipe(paymentIdParamSchema)) id: string) {
    return this.payments.confirmStatus(id);
  }

  @ApiBearerAuth()
  @RequirePermissions('payments.read')
  @ApiOkTypedEnvelopeResponse(AdminPaymentListResponseDto)
  @Get('admin/payments')
  @ApiOperation({ summary: 'Admin payment history (filter by purpose/status/order/reservation/gift card)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'EO-ORD-1001' })
  @ApiQuery({ name: 'purpose', required: false, example: 'ORDER' })
  @ApiQuery({ name: 'status', required: false, example: 'PAID' })
  @ApiQuery({ name: 'orderId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'reservationId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'giftCardId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  listPayments(@Query(new ZodValidationPipe(paymentListQuerySchema)) query: PaymentListQueryDto) {
    return this.payments.listPayments(query);
  }

  @ApiBearerAuth()
  @RequirePermissions('payments.read')
  @ApiOkTypedEnvelopeResponse(AdminPaymentResponseDto)
  @Get('admin/payments/:id')
  @ApiOperation({ summary: 'Admin payment detail with attempts and refunds' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getPayment(@Param('id', new ZodValidationPipe(paymentIdParamSchema)) id: string) {
    return this.payments.getPayment(id);
  }

  @ApiBearerAuth()
  @RequirePermissions('payments.refund')
  @Idempotent('payments.refund')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(RefundResultResponseDto)
  @Post('admin/payments/:id/refund')
  @ApiOperation({ summary: 'Refund a captured payment (full or partial)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  refund(
    @Param('id', new ZodValidationPipe(paymentIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(refundSchema)) dto: RefundDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payments.refund(id, dto, user?.id);
  }

  @ApiBearerAuth()
  @RequirePermissions('payments.read')
  @ApiOkTypedEnvelopeResponse(AdminRefundListResponseDto)
  @Get('admin/refunds')
  @ApiOperation({ summary: 'Admin refund history' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'EO-ORD-1001' })
  @ApiQuery({ name: 'status', required: false, example: 'SUCCEEDED' })
  @ApiQuery({ name: 'paymentId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'minAmountCents', required: false, example: 1000 })
  listRefunds(@Query(new ZodValidationPipe(refundListQuerySchema)) query: RefundListQueryDto) {
    return this.payments.listRefunds(query);
  }
}
