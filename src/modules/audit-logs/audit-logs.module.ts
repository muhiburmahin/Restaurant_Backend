import {
  Controller, Get, Header, Injectable, Module, Param, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiPropertyOptional, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { AuditLogEntryDto, AuditLogListResponseDto } from './audit-logs-response.dto';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { ListQueryDto, parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { redactAuditValue, validationError } from './shared.util';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  auditLogQuerySchema,
} from './audit-logs.validation';

export class AuditLogQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional() @IsString() @MaxLength(100) entityType?: string;
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional() @IsString() @MaxLength(100) entityId?: string;
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional() @IsString() @MaxLength(100) action?: string;
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional() @IsString() @MaxLength(100) actorId?: string;
  @ApiPropertyOptional({ description: 'Start date/time filter (YYYY-MM-DD or ISO timestamp)' })
  @IsOptional() @IsString() @MaxLength(64) from?: string;
  @ApiPropertyOptional({ description: 'End date/time filter; a date-only value includes that whole UTC day' })
  @IsOptional() @IsString() @MaxLength(64) to?: string;
}

/**
 * Parse from/to filters: invalid dates are a 400 (never a Prisma 500 from
 * an Invalid Date). A date-only `to` is inclusive of that whole UTC day,
 * implemented as an exclusive next-midnight bound.
 */
export function parseAuditRange(
  fromRaw?: string,
  toRaw?: string,
): { from?: Date; toExclusive?: Date } {
  const parse = (raw: string | undefined, field: string): Date | undefined => {
    if (!raw) return undefined;
    // Round 19A: strict shapes only. `new Date()` silently rolls
    // 2026-02-31T00:00:00Z over to Mar 3, accepts non-ISO text
    // ("Jan 1 2026"), and parses zone-less timestamps in the SERVER
    // timezone — all three make the filter mean something other than
    // what the admin typed. Date-only (UTC day) or ISO with an
    // explicit Z/offset, real calendar date, real clock time.
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const dateTime =
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(raw);
    const parts = dateOnly ?? dateTime;
    const realDate = parts !== null && (() => {
      const [y, m, d] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
      const check = new Date(Date.UTC(y, m - 1, d));
      return check.getUTCFullYear() === y
        && check.getUTCMonth() === m - 1
        && check.getUTCDate() === d;
    })();
    const realTime = dateOnly !== null || (dateTime !== null
      && Number(dateTime[4]) <= 23
      && Number(dateTime[5]) <= 59
      && Number(dateTime[6] ?? 0) <= 59
      && (dateTime[7] === 'Z'
        || (Number(dateTime[7]!.slice(1, 3)) <= 14
          && Number(dateTime[7]!.slice(4, 6)) <= 59)));
    if (!parts || !realDate || !realTime) {
      throw validationError(
        `${field} must be a valid date (YYYY-MM-DD or ISO timestamp with Z/offset).`,
        field,
      );
    }
    return new Date(dateOnly ? `${raw}T00:00:00.000Z` : raw);
  };
  const from = parse(fromRaw, 'from');
  const to = parse(toRaw, 'to');
  const toExclusive = to
    ? /^\d{4}-\d{2}-\d{2}$/.test(toRaw ?? '')
      ? new Date(to.getTime() + 24 * 3600 * 1000)
      : new Date(to.getTime() + 1)
    : undefined;
  if (from && toExclusive && from >= toExclusive) {
    throw validationError('from must be on or before to.', 'from');
  }
  return { from, toExclusive };
}

/** Older rows may predate write-time redaction; redact again on read. */
function redactRow<T extends { before: unknown; after: unknown }>(row: T): T {
  return {
    ...row,
    before: row.before === null ? null : redactAuditValue(row.before),
    after: row.after === null ? null : redactAuditValue(row.after),
  };
}

@Injectable()
export class AuditLogsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: AuditLogQueryDto) {
    const { from, toExclusive } = parseAuditRange(q.from, q.to);
    const where = {
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.actorId ? { actorId: q.actorId } : {}),
      ...(from || toExclusive
        ? {
            createdAt: {
              ...(from ? { gte: from } : {}),
              ...(toExclusive ? { lt: toExclusive } : {}),
            },
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'action', 'entityType']),
        skip: q.skip,
        take: q.take,
        include: { actor: { select: { id: true, email: true, firstName: true, lastName: true } } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paginate(items.map(redactRow), total, q.page, q.limit);
  }

  async detail(id: string) {
    const row = await this.prisma.auditLog.findUnique({
      where: { id },
      include: { actor: { select: { id: true, email: true, firstName: true, lastName: true } } },
    });
    if (!row) throw AppError.notFound('Audit log entry');
    return redactRow(row);
  }
}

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
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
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

@Module({
  controllers: [AuditLogsController],
  providers: [AuditLogsService],
  exports: [AuditLogsService],
})
export class AuditLogsModule {}
