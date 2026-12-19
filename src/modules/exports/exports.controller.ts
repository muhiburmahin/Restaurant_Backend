import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiFileDownloadResponse,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { CreateExportResponseDto, ExportJobDto, ExportListResponseDto } from './exports.dto';
import { CreateExportDto, ExportQueryDto, ExportsService } from './exports.service';
import { createExportSchema, exportQuerySchema } from './exports.validation';

@ApiTags('admin-exports')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/exports')
export class ExportsController {
  constructor(private readonly service: ExportsService) {}

  @ApiCreatedTypedEnvelopeResponse(CreateExportResponseDto)
  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('reports.export')
  @ApiOperation({ summary: 'Create a bounded CSV/PDF export (audited, expires in 7 days)' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createExportSchema)) dto: CreateExportDto,
  ) {
    return this.service.create(dto, user);
  }

  @ApiOkTypedEnvelopeResponse(ExportListResponseDto)
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'List my export jobs' })
  @RequirePermissions('reports.export')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'orders' })
  @ApiQuery({ name: 'type', required: false, example: 'orders' })
  @ApiQuery({ name: 'status', required: false, example: 'COMPLETED' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodValidationPipe(exportQuerySchema)) q: ExportQueryDto,
  ) {
    return this.service.list(q, user);
  }

  @ApiOkTypedEnvelopeResponse(ExportJobDto)
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Export job detail' })
  @RequirePermissions('reports.export')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.detail(id, user);
  }

  @ApiFileDownloadResponse()
  @Get(':id/download')
  @ApiOperation({ summary: 'Download a finished export file (no-store)' })
  @RequirePermissions('reports.export')
  @Header('Cache-Control', 'private, no-store')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  download(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.download(id, user);
  }
}
