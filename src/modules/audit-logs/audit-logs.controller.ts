import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { AuditLogEntryDto, AuditLogListResponseDto } from './audit-logs-response.dto';
import { AuditLogQueryDto } from './audit-logs.dto';
import { AuditLogsService } from './audit-logs.service';
import { auditLogQuerySchema } from './audit-logs.validation';

@ApiTags('admin-audit-logs')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/audit-logs')
export class AuditLogsController {
  constructor(private readonly service: AuditLogsService) {}

  @ApiOkTypedEnvelopeResponse(AuditLogListResponseDto)
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('audit_logs.read')
  @ApiOperation({ summary: 'List audit log entries (filterable, paginated)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'menu.update' })
  @ApiQuery({ name: 'entityType', required: false, example: 'MenuItem' })
  @ApiQuery({ name: 'entityId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'action', required: false, example: 'menu.update' })
  @ApiQuery({ name: 'actorId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'from', required: false, example: '2026-12-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-18' })
  list(@Query(new ZodValidationPipe(auditLogQuerySchema)) q: AuditLogQueryDto) {
    return this.service.list(q);
  }

  @ApiOkTypedEnvelopeResponse(AuditLogEntryDto)
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Audit log entry detail (values redacted)' })
  @RequirePermissions('audit_logs.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.detail(id);
  }
}
