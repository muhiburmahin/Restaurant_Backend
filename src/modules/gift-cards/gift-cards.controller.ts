import {
  Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Module,
  Param, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  AdminAdjustGiftCardResponseDto, AdminCorporateGiftCardOrderResponseDto,
  AdminDisableGiftCardResponseDto, AdminGiftCardDesignListResponseDto,
  AdminGiftCardDesignResponseDto, AdminGiftCardDetailResponseDto,
  AdminGiftCardListResponseDto, AdminGiftCardTransactionListResponseDto,
  AdminIssueGiftCardResponseDto, AdminResendGiftCardDeliveryResponseDto,
  ConfirmStubGiftCardOrderResponseDto, CorporateGiftCardEnquiryResponseDto,
  GiftCardBalanceResponseDto, GiftCardCatalogResponseDto,
  GiftCardConfigResponseDto, GiftCardDesignDeletedResponseDto,
} from './gift-cards-response.dto';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { InvalidatePublicCache, PublicCache } from '../../common/cache/public-cache.decorator';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { Idempotent } from '../../common/idempotency/idempotency';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import {
  AdjustGiftCardDto, AdminCorporateOrderDto, AdminGiftCardQueryDto,
  AdminIssueGiftCardDto, CorporateEnquiryDto, CreateGiftCardDesignDto,
  CreateGiftCardOrderDto, CreateGiftCardOrderResponseDto,
  DisableGiftCardDto, GiftCardBalanceDto,
  GiftCardConfigDto, UpdateGiftCardDesignDto,
} from './gift-cards.dto';
import { GiftCardsService } from './gift-cards.service';
import { PaymentsModule } from '../payments/payments.module';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema, paginationQuerySchema } from '../../common/validation/zod-helpers';
import { PaginationDto } from '../../common/dto/pagination.dto';
import {
  adjustGiftCardSchema,
  adminCorporateOrderSchema,
  adminGiftCardQuerySchema,
  adminIssueGiftCardSchema,
  corporateEnquirySchema,
  createGiftCardDesignSchema,
  createGiftCardOrderSchema,
  disableGiftCardSchema,
  giftCardBalanceSchema,
  giftCardConfigSchema,
  plainListQuerySchema,
  updateGiftCardDesignSchema,
} from './gift-cards.validation';

@ApiTags('gift-cards')
@ApiErrorEnvelopeResponses()
@Controller('public')
export class PublicGiftCardsController {
  constructor(private readonly service: GiftCardsService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(GiftCardCatalogResponseDto)
  // Round-32C: anonymous-safe static catalogue (active designs +
  // amount options/policy from config — no card, balance or per-user
  // data; balance checks stay on the uncached POST). Cached 60s like
  // content/theme in the shared 'catalogue' namespace; design/config
  // admin writes bust it, and purchase re-validates amounts fresh.
  @PublicCache({ namespace: 'catalogue', maxTtlSeconds: 60 })
  @Get('gift-cards/catalog')
  @ApiOperation({ summary: 'Gift card designs, denominations and policy' })
  catalog() {
    return this.service.catalog();
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Idempotent('gift-cards.purchase')
  @ApiCreatedTypedEnvelopeResponse(CreateGiftCardOrderResponseDto)
  @Post('gift-card-orders')
  @ApiOperation({ summary: 'Start a gift-card purchase (issued only after payment)' })
  createOrder(@Body(new ZodValidationPipe(createGiftCardOrderSchema)) dto: CreateGiftCardOrderDto) {
    return this.service.createOrder(dto);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ConfirmStubGiftCardOrderResponseDto)
  @Post('gift-card-orders/:paymentId/confirm-stub')
  @ApiOperation({ summary: 'Demo only: confirm a stub payment when Stripe is not configured' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiParam({ name: 'paymentId', example: 'clx1a2b3c0007abcd1234efgh' })
  confirmStub(@Param('paymentId', new ZodValidationPipe(idParamSchema)) paymentId: string) {
    return this.service.confirmStubOrder(paymentId);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(GiftCardBalanceResponseDto)
  @Post('gift-cards/balance')
  @ApiOperation({ summary: 'Check a gift card balance by redemption code (rate-limited)' })
  balance(@Body(new ZodValidationPipe(giftCardBalanceSchema)) dto: GiftCardBalanceDto) {
    return this.service.balance(dto.code);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiCreatedTypedEnvelopeResponse(CorporateGiftCardEnquiryResponseDto)
  @Post('gift-cards/corporate-enquiries')
  @ApiOperation({ summary: 'Corporate / bulk gift-card enquiry (reference code)' })
  corporateEnquiry(@Body(new ZodValidationPipe(corporateEnquirySchema)) dto: CorporateEnquiryDto) {
    return this.service.corporateEnquiry(dto);
  }
}

@ApiTags('admin-gift-cards')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/gift-cards')
export class AdminGiftCardsController {
  constructor(private readonly service: GiftCardsService) {}

  @ApiOkTypedEnvelopeResponse(AdminGiftCardListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List gift cards (admin)' })
  @RequirePermissions('gift_cards.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'EO-GIFT-1001' })
  @ApiQuery({ name: 'status', required: false, example: 'ACTIVE' })
  @ApiQuery({ name: 'isCorporate', required: false, example: 'false' })
  list(@Query(new ZodValidationPipe(adminGiftCardQuerySchema)) q: AdminGiftCardQueryDto) {
    return this.service.adminList(q);
  }

  @ApiOkTypedEnvelopeResponse(GiftCardConfigResponseDto)
  @Get('config')
  @ApiOperation({ summary: 'Gift-card config (amounts, expiry)' })
  @RequirePermissions('gift_cards.read')
  getConfig() {
    return this.service.getConfig();
  }

  @ApiOkTypedEnvelopeResponse(GiftCardConfigResponseDto)
  @Patch('config')
  @ApiOperation({ summary: 'Update gift-card config' })
  @RequirePermissions('gift_cards.manage')
  // Round-32C: method-level (not class) — issue/adjust/disable writes
  // do not change the public catalogue, and busting on them would
  // needlessly drop the heavy restaurant payload. Config writes do:
  // amount options/policy feed public/gift-cards/catalog, and the
  // giftcards.config row is a public site setting, so it also rides
  // in the public/restaurant settings map — bust both namespaces.
  @InvalidatePublicCache('catalogue', 'restaurant')
  updateConfig(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(giftCardConfigSchema)) dto: GiftCardConfigDto) {
    return this.service.adminUpdateConfig(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminGiftCardDetailResponseDto)
  @Get(':id')
  @ApiOperation({ summary: 'Gift card detail (admin)' })
  @RequirePermissions('gift_cards.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDetail(id);
  }

  @ApiOkTypedEnvelopeResponse(AdminGiftCardTransactionListResponseDto)
  @Get(':id/transactions')
  @ApiOperation({ summary: 'Gift card transaction history (admin)' })
  @RequirePermissions('gift_cards.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'redeem' })
  transactions(@Param('id', new ZodValidationPipe(idParamSchema)) id: string, @Query(new ZodValidationPipe(plainListQuerySchema)) q: ListQueryDto) {
    return this.service.adminTransactions(id, q);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminIssueGiftCardResponseDto)
  @Post('issue')
  @RequirePermissions('gift_cards.manage')
  // Round 21A: name must match the @Headers('idempotency-key')
  // parameter exactly (lowercase) or Swagger emits BOTH a required
  // 'idempotency-key' (from the parameter) and this optional
  // 'Idempotency-Key' — header names are case-insensitive on the wire.
  @ApiHeader({
    name: 'idempotency-key', required: false,
    description: 'Idempotency-Key (optional). Retry-safe issuance: same key + same body replays the original card instead of issuing a second one (redemption code is shown once and never stored).',
    schema: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$', example: '550e8400-e29b-41d4-a716-446655440000' },
  })
  @ApiOperation({ summary: 'Issue a gift card manually (code shown once)' })
  issue(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(adminIssueGiftCardSchema)) dto: AdminIssueGiftCardDto, @Headers('idempotency-key') idempotencyKey?: string) {
    return this.service.adminIssue(dto, user.id, idempotencyKey);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminCorporateGiftCardOrderResponseDto)
  @Post('corporate-orders')
  @ApiOperation({ summary: 'Create a corporate gift-card order (admin)' })
  // Lowercase name: see the issue route above (exact-match merge).
  @ApiHeader({
    name: 'idempotency-key', required: false,
    description: 'Idempotency-Key (optional). Retry-safe batch issuance: same key + same body replays the original batch instead of issuing a second one (redemption codes are shown once and never stored).',
    schema: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$', example: '550e8400-e29b-41d4-a716-446655440000' },
  })
  @RequirePermissions('gift_cards.manage')
  corporateOrder(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(adminCorporateOrderSchema)) dto: AdminCorporateOrderDto, @Headers('idempotency-key') idempotencyKey?: string) {
    return this.service.adminCorporateOrder(dto, user.id, idempotencyKey);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminAdjustGiftCardResponseDto)
  @Post(':id/adjust')
  @ApiOperation({ summary: 'Adjust a gift card balance (audited, reason required)' })
  @RequirePermissions('gift_cards.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  adjust(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(adjustGiftCardSchema)) dto: AdjustGiftCardDto,
  ) {
    return this.service.adminAdjust(id, dto.deltaCents, dto.reason, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminResendGiftCardDeliveryResponseDto)
  @Post(':id/resend-delivery')
  @RequirePermissions('gift_cards.manage')
  @ApiOperation({ summary: 'Resend gift-card delivery with a regenerated secret' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  resendDelivery(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminResendDelivery(id, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminDisableGiftCardResponseDto)
  @Post(':id/disable')
  @ApiOperation({ summary: 'Disable a gift card (reason required)' })
  @RequirePermissions('gift_cards.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  disable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(disableGiftCardSchema)) dto: DisableGiftCardDto,
  ) {
    return this.service.adminDisable(id, dto.reason, user.id);
  }
}


@ApiTags('admin-gift-cards')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
// Round-32C: design writes change public/gift-cards/catalog.
@InvalidatePublicCache('catalogue')
@Controller('admin/gift-cards/designs')
export class AdminGiftCardDesignsController {
  constructor(private readonly service: GiftCardsService) {}

  @ApiOkTypedEnvelopeResponse(AdminGiftCardDesignListResponseDto)
  @Get()
  @RequirePermissions('gift_cards.read')
  @ApiOperation({ summary: 'List gift-card designs incl. inactive, with issued-card counts' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  list(@Query(new ZodValidationPipe(paginationQuerySchema)) q: PaginationDto) {
    return this.service.adminListDesigns(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminGiftCardDesignResponseDto)
  @Get(':id')
  @ApiOperation({ summary: 'Gift-card design detail (admin)' })
  @RequirePermissions('gift_cards.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDesignDetail(id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminGiftCardDesignResponseDto)
  @Post()
  @RequirePermissions('gift_cards.manage')
  @ApiOperation({ summary: 'Create a gift-card design' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createGiftCardDesignSchema)) dto: CreateGiftCardDesignDto,
  ) {
    return this.service.adminCreateDesign(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminGiftCardDesignResponseDto)
  @Patch(':id')
  @RequirePermissions('gift_cards.manage')
  @ApiOperation({ summary: 'Update a gift-card design' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateGiftCardDesignSchema)) dto: UpdateGiftCardDesignDto,
  ) {
    return this.service.adminUpdateDesign(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(GiftCardDesignDeletedResponseDto)
  @Delete(':id')
  @RequirePermissions('gift_cards.manage')
  @ApiOperation({
    summary: 'Delete a design, or deactivate it if issued cards use it',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDeleteDesign(id, user.id);
  }
}

@Module({
  imports: [PaymentsModule],
  controllers: [
    AdminGiftCardDesignsController,
    PublicGiftCardsController,
    AdminGiftCardsController,
  ],
  providers: [GiftCardsService],
  exports: [GiftCardsService],
})
export class GiftCardsModule {}
