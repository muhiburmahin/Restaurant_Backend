import { ApiProperty } from '@nestjs/swagger';

/**
 * Exports response DTOs (round 23B) — OpenAPI documentation of the
 * exact objects ExportsService.create() / list() / detail() return
 * (presentJob output). Documentation only; nothing here runs at
 * request time.
 *
 * The storage key is never exposed: presentJob strips `fileUrl` and
 * reports `hasFile` instead, so no fileUrl appears in these schemas.
 *
 * Enum values mirror prisma/schema.prisma (ExportFormat /
 * ExportJobStatus); spelled out instead of imported so the DTO file
 * stays free of a Prisma-client dependency, matching
 * auth-response.dto.ts style. `type` is a plain String column, so it
 * is documented as a string with the known values listed rather than
 * a closed enum a legacy row could violate.
 */

export const EXPORT_FORMAT_VALUES = ['CSV', 'PDF'] as const;

export const EXPORT_JOB_STATUS_VALUES = [
  'PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'EXPIRED',
] as const;

const TIMESTAMP_EXAMPLE = '2026-12-18T05:00:00.000Z';

/**
 * One export job (data of GET /admin/exports/:id and each item of
 * GET /admin/exports). A completed job's file expires 7 days after
 * creation; after expiry the file is deleted and status is EXPIRED.
 */
export class ExportJobDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  id!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'clx1a2b3c0000abcd1234efgh',
    description: 'Requesting user id; null on legacy rows without a requester',
  })
  requestedById!: string | null;

  @ApiProperty({
    example: 'orders',
    description:
      'Export type: orders, reservations, customers, gift-cards, ' +
      'payments, enquiries or reviews',
  })
  type!: string;

  @ApiProperty({ enum: EXPORT_FORMAT_VALUES, example: 'CSV' })
  format!: (typeof EXPORT_FORMAT_VALUES)[number];

  @ApiProperty({
    enum: EXPORT_JOB_STATUS_VALUES,
    example: 'COMPLETED',
    description:
      'PENDING/RUNNING while generating, COMPLETED when downloadable, ' +
      'FAILED on generation error, EXPIRED once the file is purged',
  })
  status!: (typeof EXPORT_JOB_STATUS_VALUES)[number];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: {
      from: '2026-11-18T05:00:00.000Z',
      toExclusive: '2026-12-19T05:00:00.000Z',
      status: 'DELIVERED',
    },
    description:
      'Resolved range (from/toExclusive instants) plus the per-type ' +
      'filters the export was created with; null on legacy rows',
  })
  filters!: Record<string, unknown> | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 128,
    description: 'Rows written to the file (capped at 5000); null until COMPLETED',
  })
  rowCount!: number | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: null,
    description: 'Generation error message when status is FAILED; null otherwise',
  })
  error!: string | null;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    example: '2026-12-25T05:00:00.000Z',
    description:
      'When the file stops being downloadable (7 days after ' +
      'completion); null until the job completes',
  })
  expiresAt!: string | null;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    example: TIMESTAMP_EXAMPLE,
    description: 'Null until the job completes',
  })
  completedAt!: string | null;

  @ApiProperty({
    example: true,
    description:
      'True when a generated file is stored and downloadable via ' +
      'GET /admin/exports/:id/download. The storage key itself is ' +
      'never exposed.',
  })
  hasFile!: boolean;
}

/** data of POST /admin/exports (generation is synchronous). */
export class CreateExportResponseDto extends ExportJobDto {
  @ApiProperty({
    example: '/api/v1/admin/exports/clx1a2b3c0000abcd1234efgh/download',
    description: 'Authenticated download path for the generated file',
  })
  downloadPath!: string;

  @ApiProperty({
    example: false,
    description: 'True when more than 5000 rows matched and only the newest 5000 were written',
  })
  truncatedAtRowLimit!: boolean;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: null,
    description: 'Truncation explanation when truncatedAtRowLimit is true; null otherwise',
  })
  truncationNotice!: string | null;

  @ApiProperty({ enum: ['newest first'], example: 'newest first' })
  rowOrder!: 'newest first';
}

/** Pagination meta of the exports list (common/dto/pagination.dto.ts). */
export class ExportListMetaDto {
  @ApiProperty({ type: 'integer', example: 1 })
  page!: number;

  @ApiProperty({ type: 'integer', example: 20 })
  limit!: number;

  @ApiProperty({ type: 'integer', example: 42, description: 'Total matching jobs across all pages' })
  total!: number;

  @ApiProperty({ type: 'integer', example: 3, description: '0 when total is 0' })
  totalPages!: number;

  @ApiProperty({ example: true })
  hasNextPage!: boolean;

  @ApiProperty({ example: false })
  hasPreviousPage!: boolean;
}

/** data of GET /admin/exports. */
export class ExportListResponseDto {
  @ApiProperty({
    type: [ExportJobDto],
    description:
      'Own jobs only (owners see all), further limited to export ' +
      'types the caller still holds the per-type permission for',
  })
  items!: ExportJobDto[];

  @ApiProperty({ type: ExportListMetaDto })
  meta!: ExportListMetaDto;
}
