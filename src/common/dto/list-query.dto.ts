import { HttpStatus } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationDto } from './pagination.dto';
import { AppError, ErrorCodes } from '../errors/app-error';

/**
 * Standard list contract for every list endpoint:
 * page/limit (max 100) + sort allowlist + optional search.
 * No unbounded lists anywhere.
 * Sort syntax: "createdAt:desc" or "name:asc" (comma-separated for multi).
 */
export class ListQueryDto extends PaginationDto {
  @ApiPropertyOptional({ example: 'createdAt:desc' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  sort?: string;

  @ApiPropertyOptional({ example: 'salmon' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
}

export type SortDirection = 'asc' | 'desc';

/**
 * Parse + validate sort against an allowlist (never pass raw user input
 * to Prisma orderBy). Returns Prisma-ready orderBy array.
 */
export function parseSort(
  sort: string | undefined,
  allowedFields: readonly string[],
  defaultSort: Record<string, SortDirection> = { createdAt: 'desc' },
): Array<Record<string, SortDirection>> {
  if (!sort || sort.trim() === '') return [defaultSort];
  const parts = sort.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length > 3) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'sort supports at most 3 fields.',
      HttpStatus.BAD_REQUEST,
    );
  }
  const seenFields = new Set<string>();
  return parts.map((part) => {
    const segments = part.split(':');
    // Round 19C: "name:asc:extra" silently ignored the extra segment,
    // and a repeated field produced an ambiguous orderBy.
    if (segments.length > 2) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `sort "${part}" is malformed. Use field:asc or field:desc.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const [field, dirRaw] = segments;
    if (field && seenFields.has(field)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `sort field "${field}" is repeated.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    if (field) seenFields.add(field);
    const direction = (dirRaw ?? 'asc').toLowerCase();
    if (!field || !allowedFields.includes(field)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `sort field "${field ?? ''}" is not allowed. Allowed: ${allowedFields.join(', ')}.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    if (direction !== 'asc' && direction !== 'desc') {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `sort direction for "${field}" must be asc or desc.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    return { [field]: direction as SortDirection };
  });
}
