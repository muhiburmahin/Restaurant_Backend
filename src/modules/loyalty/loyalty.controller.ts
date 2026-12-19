import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { AuthenticatedOnly } from '../../common/decorators/authenticated-only.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  AdjustLoyaltyResponseDto,
  LoyaltyMemberDetailResponseDto,
  LoyaltyMemberListResponseDto,
  LoyaltyRulesResponseDto,
  LoyaltyTransactionListResponseDto,
  MyLoyaltyResponseDto,
  RedeemQuoteResponseDto,
} from './loyalty-response.dto';
import {
  AdjustLoyaltyDto,
  LoyaltyConfigDto,
  LoyaltyService,
  MembersQueryDto,
  RedeemQuoteDto,
} from './loyalty.service';
import {
  adjustLoyaltySchema,
  loyaltyConfigSchema,
  membersQuerySchema,
  plainListQuerySchema,
  redeemQuoteSchema,
} from './loyalty.validation';

@ApiTags('loyalty')
@ApiErrorEnvelopeResponses()
@Controller('public/loyalty')
export class PublicLoyaltyController {
  constructor(private readonly service: LoyaltyService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(LoyaltyRulesResponseDto)
  @Get('rules')
  @ApiOperation({
    summary:
      'Loyalty rules for guests: earn/redeem/welcome/birthday values and tier ladder (no account needed)',
  })
  rules() {
    return this.service.publicRules();
  }
}

@ApiTags('loyalty')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('account/loyalty')
export class AccountLoyaltyController {
  constructor(private readonly service: LoyaltyService) {}

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(MyLoyaltyResponseDto)
  @Get()
  @ApiOperation({ summary: 'My loyalty balance, tier and rules' })
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.service.myAccount(user.id);
  }

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(LoyaltyTransactionListResponseDto)
  @Get('transactions')
  @ApiOperation({ summary: 'My loyalty point transactions' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'earned' })
  transactions(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(plainListQuerySchema)) q: ListQueryDto,
  ) {
    return this.service.myTransactions(user.id, q);
  }

  @AuthenticatedOnly()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(RedeemQuoteResponseDto)
  @Post('redeem-quote')
  @ApiOperation({ summary: 'Quote the value of redeeming points' })
  redeemQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(redeemQuoteSchema)) dto: RedeemQuoteDto,
  ) {
    return this.service.redeemQuote(user.id, dto.points);
  }
}

@ApiTags('admin-loyalty')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/loyalty')
export class AdminLoyaltyController {
  constructor(private readonly service: LoyaltyService) {}

  @ApiOkTypedEnvelopeResponse(LoyaltyRulesResponseDto)
  @Get('config')
  @ApiOperation({ summary: 'Loyalty config (earn/redeem rates, tiers)' })
  @RequirePermissions('loyalty.read')
  getConfig() {
    return this.service.getConfig();
  }

  @ApiOkTypedEnvelopeResponse(LoyaltyRulesResponseDto)
  @Patch('config')
  @ApiOperation({ summary: 'Update loyalty config' })
  @RequirePermissions('loyalty.adjust')
  updateConfig(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(loyaltyConfigSchema)) dto: LoyaltyConfigDto,
  ) {
    return this.service.adminUpdateConfig(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(LoyaltyMemberListResponseDto)
  @Get('members')
  @ApiOperation({ summary: 'List loyalty members (admin)' })
  @RequirePermissions('loyalty.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'tier', required: false, example: 'VIP' })
  members(@Query(new ZodValidationPipe(membersQuerySchema)) q: MembersQueryDto) {
    return this.service.adminMembers(q);
  }

  @ApiOkTypedEnvelopeResponse(LoyaltyMemberDetailResponseDto)
  @Get('members/:userId')
  @ApiOperation({ summary: 'Loyalty member detail (admin)' })
  @RequirePermissions('loyalty.read')
  @ApiParam({ name: 'userId', example: 'clx1a2b3c0009abcd1234efgh' })
  member(@Param('userId', new ZodValidationPipe(idParamSchema)) userId: string) {
    return this.service.adminMember(userId);
  }

  @ApiCreatedTypedEnvelopeResponse(AdjustLoyaltyResponseDto)
  @Post('members/:userId/adjust')
  @ApiOperation({ summary: 'Adjust a member point balance (audited, reason required)' })
  @RequirePermissions('loyalty.adjust')
  @ApiParam({ name: 'userId', example: 'clx1a2b3c0009abcd1234efgh' })
  adjust(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', new ZodValidationPipe(idParamSchema)) userId: string,
    @Body(new ZodValidationPipe(adjustLoyaltySchema)) dto: AdjustLoyaltyDto,
  ) {
    return this.service.adminAdjust(userId, dto, user.id);
  }
}
