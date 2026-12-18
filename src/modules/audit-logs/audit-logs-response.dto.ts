import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';

/**
 * Audit-log response DTOs (round 24D) — OpenAPI documentation of
 * AuditLogsService (full row + actor projection, before/after
 * redacted on read). Documentation only.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS = '2026-12-18T00:00:00.000Z';

/** Actor projection inside an audit-log entry. */
export class AuditLogActorDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'owner@example.com' }) email!: string;
  @ApiProperty({ example: 'Alex' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Morgan' }) lastName!: string | null;
}

/** One audit-log entry (list items and detail). */
export class AuditLogEntryDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Null for system actions' }) actorId!: string | null;
  @ApiProperty({ example: 'staff.invite' }) action!: string;
  @ApiProperty({ example: 'User' }) entityType!: string;
  @ApiProperty({ type: 'string', nullable: true }) entityId!: string | null;
  @ApiProperty({
    nullable: true,
    oneOf: [
      { type: 'object', additionalProperties: true },
      { type: 'array', items: {} },
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
    ],
    example: { status: 'INVITED' },
    description: 'Snapshot before the change, secrets redacted; null when none recorded',
  })
  before!: unknown;
  @ApiProperty({
    nullable: true,
    oneOf: [
      { type: 'object', additionalProperties: true },
      { type: 'array', items: {} },
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
    ],
    example: { status: 'ACTIVE' },
    description: 'Snapshot after the change, secrets redacted; null when none recorded',
  })
  after!: unknown;
  @ApiProperty({ type: 'string', nullable: true, example: '203.0.113.10' }) ipAddress!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ type: AuditLogActorDto, nullable: true }) actor!: AuditLogActorDto | null;
}

/** data of GET /admin/audit-logs. */
export class AuditLogListResponseDto {
  @ApiProperty({ type: [AuditLogEntryDto] }) items!: AuditLogEntryDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}
