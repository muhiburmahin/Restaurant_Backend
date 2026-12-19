import { Injectable } from '@nestjs/common';
import { parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import type { AuditLogQueryDto } from './audit-logs.dto';
import { redactAuditValue, validationError } from './shared.util';

export function parseAuditRange(
  fromRaw?: string,
  toRaw?: string,
): { from?: Date; toExclusive?: Date } {
  const parse = (raw: string | undefined, field: string): Date | undefined => {
    if (!raw) return undefined;
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const dateTime =
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(
        raw,
      );
    const parts = dateOnly ?? dateTime;
    const realDate =
      parts !== null &&
      (() => {
        const [y, m, d] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
        const check = new Date(Date.UTC(y, m - 1, d));
        return (
          check.getUTCFullYear() === y &&
          check.getUTCMonth() === m - 1 &&
          check.getUTCDate() === d
        );
      })();
    const realTime =
      dateOnly !== null ||
      (dateTime !== null &&
        Number(dateTime[4]) <= 23 &&
        Number(dateTime[5]) <= 59 &&
        Number(dateTime[6] ?? 0) <= 59 &&
        (dateTime[7] === 'Z' ||
          (Number(dateTime[7]!.slice(1, 3)) <= 14 &&
            Number(dateTime[7]!.slice(4, 6)) <= 59)));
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
        include: {
          actor: { select: { id: true, email: true, firstName: true, lastName: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paginate(items.map(redactRow), total, q.page, q.limit);
  }

  async detail(id: string) {
    const row = await this.prisma.auditLog.findUnique({
      where: { id },
      include: {
        actor: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    if (!row) throw AppError.notFound('Audit log entry');
    return redactRow(row);
  }
}
