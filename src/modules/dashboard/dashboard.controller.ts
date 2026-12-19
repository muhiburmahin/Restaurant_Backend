import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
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
import { calculateRoi } from '../reports/roi';
import {
  ChecklistItemDto,
  ChecklistItemToggleResponseDto,
  DashboardChecklistResponseDto,
  DashboardSummaryResponseDto,
  RoiResultResponseDto,
} from './dashboard.dto';
import {
  ChecklistToggleDto,
  CreateChecklistItemDto,
  DashboardService,
  RangeQueryDto,
  RoiDto,
} from './dashboard.service';
import {
  checklistToggleSchema,
  createChecklistItemSchema,
  phaseQuerySchema,
  rangeQuerySchema,
  roiSchema,
} from './dashboard.validation';

@ApiTags('admin-dashboard')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/dashboard')
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @ApiOkTypedEnvelopeResponse(DashboardSummaryResponseDto)
  @Get('summary')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('dashboard.read')
  @ApiOperation({
    summary:
      'Dashboard summary (today/yesterday/7d/30d/90d/month/custom, America/New_York; daily time-series + large-party/allergy alerts; financials need reports.read)',
  })
  @ApiQuery({ name: 'range', required: false, example: 'custom' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  summary(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(rangeQuerySchema)) q: RangeQueryDto,
  ) {
    return this.service.summary(q, user);
  }

  @ApiOkTypedEnvelopeResponse(DashboardChecklistResponseDto)
  @Get('checklist')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('dashboard.read')
  @ApiOperation({ summary: 'Opening/closing checklist with done-today state' })
  @ApiQuery({ name: 'phase', required: false, example: 'OPENING' })
  checklist(@Query('phase', new ZodValidationPipe(phaseQuerySchema)) phase?: string) {
    return this.service.checklist(phase);
  }

  @ApiOkTypedEnvelopeResponse(ChecklistItemToggleResponseDto)
  @Patch('checklist/:id')
  @ApiOperation({ summary: 'Toggle a checklist item done state for today' })
  @RequirePermissions('checklist.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  toggleChecklist(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(checklistToggleSchema)) dto: ChecklistToggleDto,
  ) {
    return this.service.toggleChecklistItem(id, dto.done !== false, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(ChecklistItemDto)
  @Post('checklist')
  @ApiOperation({ summary: 'Create a checklist item' })
  @RequirePermissions('checklist.manage')
  createChecklist(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createChecklistItemSchema)) dto: CreateChecklistItemDto,
  ) {
    return this.service.createChecklistItem(dto, user.id);
  }
}

@ApiTags('roi')
@ApiErrorEnvelopeResponses()
@Controller()
export class RoiController {
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(RoiResultResponseDto)
  @Post('public/roi/calculate')
  @ApiOperation({ summary: 'Owner ROI calculator (sample-labelled assumptions)' })
  publicCalculate(@Body(new ZodValidationPipe(roiSchema)) dto: RoiDto) {
    return calculateRoi(dto);
  }

  @ApiBearerAuth()
  @RequirePermissions('dashboard.read')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(RoiResultResponseDto)
  @Post('admin/roi/calculate')
  @ApiOperation({ summary: 'Owner ROI calculator (admin, sample-labelled assumptions)' })
  adminCalculate(@Body(new ZodValidationPipe(roiSchema)) dto: RoiDto) {
    return calculateRoi(dto);
  }
}
