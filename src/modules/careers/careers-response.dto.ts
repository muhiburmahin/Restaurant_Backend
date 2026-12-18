import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';
import { DEPARTMENT_VALUES } from '../staff/staff-response.dto';

/**
 * Careers response DTOs (round 24D) — OpenAPI documentation of the
 * exact shapes returned by CareersService. Documentation only.
 * Public role views are a select projection; admin views are full
 * rows. The resume file itself is the ApiFileDownloadResponse route.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS = '2026-12-18T00:00:00.000Z';

export const JOB_TYPE_VALUES = ['FULL_TIME', 'PART_TIME', 'SEASONAL'] as const;

export const APPLICATION_STATUS_VALUES = [
  'NEW',
  'REVIEWING',
  'INTERVIEW',
  'HIRED',
  'REJECTED',
] as const;

/** Public role projection (list + detail; open roles only). */
export class PublicCareerRoleDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'line-cook' }) slug!: string;
  @ApiProperty({ example: 'Line cook' }) title!: string;
  @ApiProperty({ enum: DEPARTMENT_VALUES, example: 'KITCHEN' }) department!: (typeof DEPARTMENT_VALUES)[number];
  @ApiProperty({ enum: JOB_TYPE_VALUES, example: 'FULL_TIME' }) type!: (typeof JOB_TYPE_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: '$22-26/hr', description: 'Pay transparency label' }) payRangeLabel!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Ember & Oak — flagship' }) locationLabel!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) description!: string | null;
  @ApiProperty({ example: true, description: 'Always true in the public projection' }) isOpen!: boolean;
  @ApiProperty({ format: 'date-time', example: TS }) postedAt!: string;
}

/** data of GET /public/careers. */
export class PublicCareerRoleListResponseDto {
  @ApiProperty({ type: [PublicCareerRoleDto] }) items!: PublicCareerRoleDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of POST /public/careers/resume-upload (201). */
export class ResumeUploadResponseDto {
  @ApiProperty({ format: 'uuid', example: '3f6b2c1e-0000-4000-8000-000000000000', description: 'Pass as resumeUploadAssetId when applying; single-use' }) resumeUploadAssetId!: string;
  @ApiProperty({ type: 'integer', example: 24, description: 'Unclaimed uploads expire after this many hours' }) expiresInHours!: number;
}

/** data of POST /public/careers/applications (201). */
export class ApplyResponseDto {
  @ApiProperty({ example: 'EO-APP-1001-X7K2', description: 'Human reference code' }) reference!: string;
  @ApiProperty({ enum: APPLICATION_STATUS_VALUES, example: 'NEW' }) status!: (typeof APPLICATION_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'Line cook', description: 'Null for talent-list applications' }) roleTitle!: string | null;
  @ApiProperty({ example: false, description: 'True when no role was chosen (talent list)' }) talentList!: boolean;
  @ApiProperty({ example: 'Application received. We review every application and reply by email.' }) message!: string;
}

/** Full CareerRole row (admin create/update; list adds _count). */
export class CareerRoleResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'line-cook' }) slug!: string;
  @ApiProperty({ example: 'Line cook' }) title!: string;
  @ApiProperty({ enum: DEPARTMENT_VALUES, example: 'KITCHEN' }) department!: (typeof DEPARTMENT_VALUES)[number];
  @ApiProperty({ enum: JOB_TYPE_VALUES, example: 'FULL_TIME' }) type!: (typeof JOB_TYPE_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: '$22-26/hr' }) payRangeLabel!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) locationLabel!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) description!: string | null;
  @ApiProperty({ example: true }) isOpen!: boolean;
  @ApiProperty({ format: 'date-time', example: TS }) postedAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) deletedAt!: string | null;
}

/** Application count nested in the admin role list. */
export class CareerRoleApplicationCountDto {
  @ApiProperty({ type: 'integer', example: 7 }) applications!: number;
}

/** Admin role list item: full row + _count.applications. */
export class AdminCareerRoleListItemDto extends CareerRoleResponseDto {
  @ApiProperty({ type: CareerRoleApplicationCountDto }) _count!: CareerRoleApplicationCountDto;
}

/** data of GET /admin/careers/roles. */
export class AdminCareerRoleListResponseDto {
  @ApiProperty({ type: [AdminCareerRoleListItemDto] }) items!: AdminCareerRoleListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of DELETE /admin/careers/roles/:id (soft delete). */
export class DeleteCareerRoleResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
}

/** Role projection inside the admin application list. */
export class ApplicationRoleSummaryDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Line cook' }) title!: string;
  @ApiProperty({ enum: DEPARTMENT_VALUES, example: 'KITCHEN' }) department!: (typeof DEPARTMENT_VALUES)[number];
}

/** Full JobApplication row (admin; resumeUrl is an https link or asset:<id>). */
export class JobApplicationResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-APP-1001-X7K2' }) code!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Null = talent list' }) roleId!: string | null;
  @ApiProperty({ example: 'Jordan Lee' }) fullName!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) email!: string;
  @ApiProperty({ example: '+12125550123' }) phone!: string;
  @ApiProperty({ type: 'integer', nullable: true, example: 4 }) yearsExperience!: number | null;
  @ApiProperty({ type: [String], example: ['Weekends'] }) availability!: string[];
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, description: 'External https link, or asset:<id> for an uploaded private resume (download via the resume route)' }) resumeUrl!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) experienceText!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) coverNote!: string | null;
  @ApiProperty({ type: 'boolean', nullable: true }) workAuthorised!: boolean | null;
  @ApiProperty({ example: true }) consent!: boolean;
  @ApiProperty({ enum: APPLICATION_STATUS_VALUES, example: 'NEW' }) status!: (typeof APPLICATION_STATUS_VALUES)[number];
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
}

/** Admin application list item: full row + role summary. */
export class AdminApplicationListItemDto extends JobApplicationResponseDto {
  @ApiProperty({ type: ApplicationRoleSummaryDto, nullable: true }) role!: ApplicationRoleSummaryDto | null;
}

/** data of GET /admin/careers/applications. statusCounts omits empty statuses. */
export class AdminApplicationListResponseDto {
  @ApiProperty({ type: [AdminApplicationListItemDto] }) items!: AdminApplicationListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, example: { NEW: 5, REVIEWING: 2 }, description: 'Count per status across all applications (unfiltered); absent = 0' }) statusCounts!: Record<string, number>;
}

/** data of GET /admin/careers/applications/:id (full role row nested). */
export class AdminApplicationDetailResponseDto extends JobApplicationResponseDto {
  @ApiProperty({ type: CareerRoleResponseDto, nullable: true }) role!: CareerRoleResponseDto | null;
}
