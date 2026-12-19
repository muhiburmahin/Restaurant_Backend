import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  AdminReviewDto,
  AdminReviewListResponseDto,
  CreateReviewResponseDto,
  MarkHelpfulResponseDto,
  PublicReviewListResponseDto,
  ReviewStatsResponseDto,
} from './reviews-response.dto';
import {
  CreateReviewDto,
  ModerateDto,
  PinDto,
  RecoveryDto,
  ReplyDto,
  ReviewQueryDto,
  ReviewsService,
} from './reviews.service';
import {
  createReviewSchema,
  moderateSchema,
  pinSchema,
  recoverySchema,
  replySchema,
  reviewQuerySchema,
} from './reviews.validation';

@ApiTags('reviews')
@ApiErrorEnvelopeResponses()
@Controller('public/reviews')
export class PublicReviewsController {
  constructor(private readonly service: ReviewsService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicReviewListResponseDto)
  @Get()
  @ApiOperation({ summary: 'Published reviews + aggregate rating' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'status', required: false, example: 'PUBLISHED' })
  @ApiQuery({ name: 'source', required: false, example: 'GOOGLE' })
  @ApiQuery({ name: 'rating', required: false, example: '5' })
  @ApiQuery({ name: 'queue', required: false, example: 'published' })
  list(@Query(new ZodValidationPipe(reviewQuerySchema)) q: ReviewQueryDto) {
    return this.service.publicList(q);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiCreatedTypedEnvelopeResponse(CreateReviewResponseDto)
  @Post()
  @ApiOperation({ summary: 'Submit a review (pending moderation)' })
  create(@Body(new ZodValidationPipe(createReviewSchema)) dto: CreateReviewDto) {
    return this.service.create(dto);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(MarkHelpfulResponseDto)
  @Post(':id/helpful')
  @ApiOperation({
    summary:
      'Mark a published review helpful (once per signed-in account, or per guest IP; repeat votes are idempotent)',
  })
  @ApiHeader({
    name: 'authorization',
    required: false,
    example: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example.signature',
    description:
      'Optional Bearer <redacted> token: when present and valid the vote is deduped per account (and marking your own review helpful is refused); omit it to vote as a guest, deduped per IP. An invalid token is ignored, not rejected.',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  helpful(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Headers('authorization') authorization: string | undefined,
    @Req() req: Request,
  ) {
    return this.service.markHelpful(id, { authorization, ipAddress: req.ip });
  }
}

@ApiTags('admin-reviews')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(private readonly service: ReviewsService) {}

  @ApiOkTypedEnvelopeResponse(AdminReviewListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List reviews incl. pending/flagged (admin)' })
  @RequirePermissions('reviews.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'status', required: false, example: 'PENDING' })
  @ApiQuery({ name: 'source', required: false, example: 'DIRECT_BOOKING' })
  @ApiQuery({ name: 'rating', required: false, example: '5' })
  @ApiQuery({ name: 'queue', required: false, example: 'pending' })
  list(@Query(new ZodValidationPipe(reviewQuerySchema)) q: ReviewQueryDto) {
    return this.service.adminList(q);
  }

  @ApiOkTypedEnvelopeResponse(ReviewStatsResponseDto)
  @Get('stats')
  @ApiOperation({ summary: 'Review stats (counts, average rating)' })
  @RequirePermissions('reviews.read')
  stats() {
    return this.service.adminStats();
  }

  @ApiCreatedTypedEnvelopeResponse(AdminReviewDto)
  @Post(':id/moderate')
  @ApiOperation({ summary: 'Moderate a review (approve/reject/hide/flag/unhide)' })
  @RequirePermissions('reviews.moderate')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  moderate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(moderateSchema)) dto: ModerateDto,
  ) {
    return this.service.moderate(id, dto, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminReviewDto)
  @Post(':id/reply')
  @ApiOperation({ summary: 'Reply to a review publicly' })
  @RequirePermissions('reviews.reply')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  reply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(replySchema)) dto: ReplyDto,
  ) {
    return this.service.reply(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminReviewDto)
  @Patch(':id/pin')
  @ApiOperation({ summary: 'Pin or unpin a review' })
  @RequirePermissions('reviews.moderate')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  pin(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(pinSchema)) dto: PinDto,
  ) {
    return this.service.pin(id, dto.pinned, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminReviewDto)
  @Patch(':id/recovery')
  @ApiOperation({ summary: 'Update review service-recovery state' })
  @RequirePermissions('reviews.moderate')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  recovery(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(recoverySchema)) dto: RecoveryDto,
  ) {
    return this.service.recovery(id, dto, user.id);
  }
}
