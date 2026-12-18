import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE = 10_000;

export class PaginationDto {
  // Explicit type: an inferred `page = 1` emits design:type Object,
  // which Swagger rendered as an empty allOf Object schema (round 12).
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: MAX_PAGE, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'page must be a whole number' })
  @Min(1, { message: 'page must be at least 1' })
  @Max(MAX_PAGE, { message: 'page must be at most 10,000' })
  page: number = 1;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit must be a whole number' })
  @Min(1, { message: 'limit must be at least 1' })
  @Max(MAX_PAGE_SIZE, { message: `limit must be at most ${MAX_PAGE_SIZE}` })
  limit: number = 20;

  get skip(): number {
    return (this.page - 1) * this.limit;
  }
  get take(): number {
    return this.limit;
  }
}

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface PaginatedResult<T> {
  items: T[];
  meta: PageMeta;
}

export function buildPageMeta(page: number, limit: number, total: number): PageMeta {
  // NaN-proof (round 19C): a NaN page/limit/total (e.g. an unparsed
  // query value reaching here) previously propagated NaN through the
  // whole meta object and into the JSON envelope as nulls.
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(Math.floor(limit), MAX_PAGE_SIZE))
    : 20;
  const safePage = Number.isFinite(page)
    ? Math.max(1, Math.min(Math.floor(page), MAX_PAGE))
    : 1;
  const safeTotal = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / safeLimit);
  return {
    page: safePage,
    limit: safeLimit,
    total: safeTotal,
    totalPages,
    hasNextPage: safePage < totalPages,
    hasPreviousPage: safePage > 1 && totalPages > 0,
  };
}

export function paginate<T>(
  items: T[],
  total: number,
  page: number,
  limit: number,
): PaginatedResult<T> {
  return { items, meta: buildPageMeta(page, limit, total) };
}

/**
 * Zero-filled status-count facet for admin filter chips: every status
 * in the catalogue appears (0 when none), so the frontend never has to
 * guess missing keys. Callers scope the groupBy to all list filters
 * EXCEPT the status filter itself.
 */
export function statusCountFacet<T extends string>(
  statuses: readonly T[],
  grouped: Array<{ status: T; _count: { _all: number } }>,
): Record<T, number> {
  const counts = Object.fromEntries(
    statuses.map((status) => [status, 0]),
  ) as Record<T, number>;
  for (const row of grouped) counts[row.status] = row._count._all;
  return counts;
}
