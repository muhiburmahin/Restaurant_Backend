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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  PromoCodeDeletedResponseDto, PromoCodeListResponseDto,
  PromoCodeResponseDto, ValidatePromoResponseDto,
} from './promotions-response.dto';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { PromotionsService } from './promotions.service';
import { CreatePromoDto, UpdatePromoDto, ValidatePromoDto } from './promotions.dto';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  createPromoSchema,
  promotionIdParamSchema,
  promotionListQuerySchema,
  updatePromoSchema,
  validatePromoSchema,
} from './promotions.validation';

@ApiTags('public-promotions')
@ApiErrorEnvelopeResponses()
@Controller('public/promotions')
export class PublicPromotionsController {
  constructor(private readonly service: PromotionsService) {}

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ValidatePromoResponseDto)
  @Post('validate')
  @ApiOperation({
    summary:
      'Validate a promo code against a subtotal (window, minimum spend, usage limit). Does not consume usage.',
  })
  validate(@Body(new ZodValidationPipe(validatePromoSchema)) dto: ValidatePromoDto) {
    return this.service.validatePromo(dto);
  }
}

/**
 * Admin promo codes. The permission catalogue has no dedicated
 * promotions key, so these sit under settings.read/settings.manage
 * (OWNER/ADMIN) until the coordinator adds one.
 */
@ApiTags('admin-promotions')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/promotions')
export class AdminPromotionsController {
  constructor(private readonly service: PromotionsService) {}

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(PromoCodeListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List promo codes' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'WELCOME' })
  list(@Query(new ZodValidationPipe(promotionListQuerySchema)) query: ListQueryDto) {
    return this.service.listPromos(query);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(PromoCodeResponseDto)
  @Get(':id')
  @ApiOperation({ summary: 'One promo code' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  get(@Param('id', new ZodValidationPipe(promotionIdParamSchema)) id: string) {
    return this.service.getPromo(id);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(PromoCodeResponseDto)
  @Post()
  @ApiOperation({ summary: 'Create a promo code' })
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createPromoSchema)) dto: CreatePromoDto) {
    return this.service.createPromo(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(PromoCodeResponseDto)
  @Patch(':id')
  @ApiOperation({ summary: 'Update a promo code' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(promotionIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updatePromoSchema)) dto: UpdatePromoDto,
  ) {
    return this.service.updatePromo(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(PromoCodeDeletedResponseDto)
  @Delete(':id')
  @ApiOperation({ summary: 'Soft-delete a promo code' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(promotionIdParamSchema)) id: string) {
    return this.service.deletePromo(id, user.id);
  }
}
