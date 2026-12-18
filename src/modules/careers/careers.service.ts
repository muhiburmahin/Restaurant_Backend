/**
 * Careers service — job roles and applications: guests see roles and apply,
 * admins manage roles and applicants. Exception: this file also holds the
 * DTOs, controllers and module (see docs/architecture/project-structure.md).
 */
import {
  Body, Controller, Delete, Get, Header, Injectable, Logger, Module,
  OnModuleInit, Optional, Param, Patch, Post, Query, StreamableFile,
  UploadedFile as UploadedFileParam, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags, PartialType, ApiProperty, ApiPropertyOptional, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiFileDownloadResponse, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { AdminApplicationDetailResponseDto, AdminApplicationListResponseDto, AdminCareerRoleListResponseDto, ApplyResponseDto, CareerRoleResponseDto, DeleteCareerRoleResponseDto, JobApplicationResponseDto, PublicCareerRoleDto, PublicCareerRoleListResponseDto, ResumeUploadResponseDto } from './careers-response.dto';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Prisma, type ApplicationStatus, type CareerRole, type JobApplication } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ListQueryDto, parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { Idempotent } from '../../common/idempotency/idempotency';
import { assertPublicHttpUrl, sniffMimeType } from '../../common/utils/security.util';
import { safeDownloadFileName } from '../media/media.service';
import { StorageService } from '../../integrations/storage/storage.service';
import { JobsService } from '../../common/jobs/jobs.service';
import { randomUUID } from 'crypto';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import { anonymizedEmail, codeRef } from '../../config/brand';
import {
  assertEnumFilter, assertPhone, createWithReferenceCode, enqueueOutbox,
  normalizePhoneE164, parseReferenceSuffix, validationError, writeAudit,
} from '../audit-logs/shared.util';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  adminRoleQuerySchema,
  applicationQuerySchema,
  applySchema,
  roleQuerySchema,
  updateApplicationSchema,
  updateRoleSchema,
  upsertRoleSchema,
} from './careers.validation';

export const DEPARTMENTS = ['KITCHEN', 'FRONT_OF_HOUSE', 'BAR', 'MANAGEMENT'] as const;
export const APPLICATION_STATUSES = ['NEW', 'REVIEWING', 'INTERVIEW', 'HIRED', 'REJECTED'] as const;
export const RESUME_MAX_BYTES = 5 * 1024 * 1024;
export const PRIVATE_RESUME_CREDIT = 'private:resume';
/** Unclaimed resume uploads expire after 24h (see uploadResume). */
export const RESUME_ORPHAN_TTL_MS = 24 * 3600 * 1000;
/**
 * Retention (round 13): a REJECTED application's personal data and
 * resume are anonymized/deleted this long after the decision. HIRED
 * applications are employee records and are kept; applications still
 * in review are kept while the process is live.
 */
export const REJECTED_APPLICATION_RETENTION_MS = 365 * 24 * 3600 * 1000;
/**
 * Per-tick resume purge cap, matching the media/exports purge batch
 * size. Round 50C: this caps rows PURGED per tick (and is the scan
 * page size), not rows examined — see CAREERS_RESUME_PURGE_SCAN_CAP.
 */
export const CAREERS_RESUME_PURGE_BATCH_SIZE = 500;
/**
 * Round 50C poison-row fairness (the media round-49C pattern): max
 * candidates examined per tick across pages. The batch used to be
 * the whole scan window, so 500 permanently-failing oldest rows
 * (traversal publicId, S3 selected) filled every batch and starved
 * newer purgeable resumes forever. The sweep now keyset-pages
 * oldest-first (createdAt, id) past failed/skipped rows until
 * CAREERS_RESUME_PURGE_BATCH_SIZE rows are purged, the pool is
 * exhausted, this scan cap is reached, or the deadline hits.
 * Bound: rows are tiny (id/publicId/createdAt/deletedAt) and a
 * failing delete is a local fast-fail (traversal check, unwired-S3
 * 503) or deadline-bound on a sick filesystem, so 4 pages (2000
 * examined, up to 1500 poison rows skipped past while still purging
 * 500) is cheap; a storage-wide failure is bounded by this cap plus
 * the deadline, never an unbounded scan. Residual: more than ~1500
 * permanently-failing oldest rows still starve newer ones — those
 * rows need operator/storage repair, not a wider scan every tick;
 * hitting the cap is logged (careers.resume_purge_scan_cap).
 */
export const CAREERS_RESUME_PURGE_SCAN_CAP = 2000;
/**
 * Stop starting new rows after this long (checked between rows, at
 * least one row always starts — the media purge pattern). Local rm
 * is fast, so the batch cap normally binds first; the budget bounds
 * a sick filesystem well inside the 5m job timeout.
 */
export const CAREERS_RESUME_PURGE_BUDGET_MS = 60_000;

export interface CareersResumePurgeSummary {
  /** Asset rows hard-deleted after their file was confirmed gone. */
  purgedAssets: number;
  /** REJECTED applications anonymized this tick (separate batch). */
  anonymizedApplications: number;
  /** Eligible asset rows selected this tick (<= scan cap). */
  scanned: number;
  /** File delete failed; row + publicId pointer kept for next tick. */
  fileDeleteFailed: number;
  /** File gone but row delete failed; next tick retries (absent file). */
  rowDeleteFailed: number;
  /** Became referenced between selection and its turn; left alone. */
  skippedReferenced: number;
  deadlineHit: boolean;
  /**
   * Stopped at the purge or scan cap with backlog possibly
   * remaining for later ticks.
   */
  capped: boolean;
}

export interface ResumeFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

/** External resume links: https + public host only (no SSRF bait / javascript:). */
export function assertResumeUrl(raw: string): string {
  const url = assertPublicHttpUrl(raw);
  if (url.protocol !== 'https:') {
    throw validationError('resumeUrl must be an https link.', 'resumeUrl');
  }
  return url.toString();
}

export enum DepartmentDto {
  KITCHEN = 'KITCHEN', FRONT_OF_HOUSE = 'FRONT_OF_HOUSE',
  BAR = 'BAR', MANAGEMENT = 'MANAGEMENT',
}
export enum JobTypeDto {
  FULL_TIME = 'FULL_TIME', PART_TIME = 'PART_TIME', SEASONAL = 'SEASONAL',
}

export class UpsertRoleDto {
  @ApiPropertyOptional({ example: 'line-cook', maxLength: 120 })
  @IsOptional() @IsString() @MaxLength(120) slug?: string;
  @ApiProperty({ example: 'Line Cook', maxLength: 160 })
  @IsString() @MaxLength(160) title!: string;
  @ApiProperty({ example: 'KITCHEN', enum: DepartmentDto })
  @IsEnum(DepartmentDto) department!: DepartmentDto;
  @ApiProperty({ example: 'FULL_TIME', enum: JobTypeDto })
  @IsEnum(JobTypeDto) type!: JobTypeDto;
  @ApiPropertyOptional({ example: '$22-$26 per hour plus tips', maxLength: 80 })
  @IsOptional() @IsString() @MaxLength(80) payRangeLabel?: string;
  @ApiPropertyOptional({ example: 'Grove Street dining room', maxLength: 160 })
  @IsOptional() @IsString() @MaxLength(160) locationLabel?: string;
  @ApiPropertyOptional({ example: 'Work the grill station on dinner service, five nights a week.', maxLength: 8000 })
  @IsOptional() @IsString() @MaxLength(8000, { message: 'description must be at most 8,000 characters' }) description?: string;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isOpen?: boolean;
}
export class UpdateRoleDto extends PartialType(UpsertRoleDto) {}

/** Availability is a handful of day/shift labels, not free-form storage. */
export const MAX_AVAILABILITY_ENTRIES = 14;
export const MAX_AVAILABILITY_ENTRY_LENGTH = 60;

export class ApplyDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0005abcd1234efgh' })
  @IsOptional() @IsString() @MaxLength(128) roleId?: string;
  @ApiProperty({ example: 'Alex Morgan', maxLength: 120 })
  @IsString() @MaxLength(120) fullName!: string;
  @ApiProperty({ example: 'alex@example.com', format: 'email' })
  @IsEmail() email!: string;
  @ApiProperty({ example: '+12125550123', maxLength: 30 })
  @IsString() @MaxLength(30) phone!: string;
  @ApiPropertyOptional({ example: 5, type: 'integer', minimum: 0, maximum: 70 })
  @IsOptional() @IsInt() @Min(0) @Max(70) yearsExperience?: number;
  @ApiPropertyOptional({ example: ['weekday-evenings', 'weekends'], type: 'array', maxItems: MAX_AVAILABILITY_ENTRIES, items: { type: 'string', maxLength: MAX_AVAILABILITY_ENTRY_LENGTH } })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_AVAILABILITY_ENTRIES)
  @IsString({ each: true }) @MaxLength(MAX_AVAILABILITY_ENTRY_LENGTH, { each: true })
  availability?: string[];
  /** Media fields: an uploaded asset id and/or its URL (upload module owns files). */
  @ApiPropertyOptional({ example: 'clx1a2b3c0006abcd1234efgh' })
  @IsOptional() @IsString() @MaxLength(128) resumeUploadAssetId?: string;
  @ApiPropertyOptional({ example: 'https://example.com/resumes/alex-morgan.pdf', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'resumeUrl must be at most 1,000 characters' }) resumeUrl?: string;
  @ApiPropertyOptional({ example: 'Five years on the line at two busy neighbourhood restaurants.', maxLength: 8000 })
  @IsOptional() @IsString() @MaxLength(8000, { message: 'experienceText must be at most 8,000 characters' }) experienceText?: string;
  @ApiPropertyOptional({ example: 'I have five years of line-cook experience and would love to join the team.', maxLength: 4000 })
  @IsOptional() @IsString() @MaxLength(4000, { message: 'coverNote must be at most 4,000 characters' }) coverNote?: string;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() workAuthorised?: boolean;
  @ApiProperty({ example: true })
  @IsBoolean() consent!: boolean;
}

export class RoleQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) department?: string;
}
export class ApplicationQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(128) roleId?: string;
}
export class UpdateApplicationDto {
  @ApiProperty({ example: 'REVIEWING' })
  @IsString() @MaxLength(64) status!: string;
}

const TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  NEW: ['REVIEWING', 'REJECTED'],
  REVIEWING: ['INTERVIEW', 'REJECTED'],
  INTERVIEW: ['HIRED', 'REJECTED'],
  HIRED: [],
  REJECTED: ['REVIEWING'],
};

@Injectable()
export class CareersService implements OnModuleInit {
  private readonly logger = new Logger(CareersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    @Optional() private readonly jobs?: JobsService,
  ) {}

  // Round 37C: re-init guard. Jobs register by name (overwrite),
  // but outbox handlers are fresh closures each init and dedupe
  // only by identity — a second init double-delivered every event.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    this.jobs?.register('careers.purge-expired-resumes', async (now) => {
      const summary = await this.purgeExpiredResumes(now);
      // Round 50C: log the full summary whenever the sweep examined
      // anything (media purge precedent) — a tick where every delete
      // failed, or the scan cap bound, was previously silent.
      if (summary.scanned > 0 || summary.anonymizedApplications > 0) {
        this.logger.log({
          event: 'careers.purge_expired_resumes',
          ...summary,
        });
      }
    });
  }

  /**
   * Resume retention purge (round 13). Previously nothing ever deleted
   * a resume file: unclaimed uploads (promised 24h expiry) and rejected
   * applicants' PDFs stayed on disk forever, and anonymize only nulled
   * the application pointer. Now, per tick:
   * 1. REJECTED applications past the retention window are anonymized
   *    (identity/experience/cover/resume pointer scrubbed);
   * 2. private resume assets that are marked deleted (anonymize, any
   *    age), unclaimed past 24h and unreferenced, or left unreferenced
   *    by step 1 have their file deleted from storage and their asset
   *    row removed — file first, row hard-deleted only on success, so
   *    a failed file delete keeps the row + pointer for the next tick.
   *    A referenced, in-retention resume is never touched.
   * Round 50C: step 2 keyset-pages oldest-first past failed/skipped
   * rows so poison rows cannot starve newer purgeable ones, bounded
   * by purge cap, scan cap and deadline (see
   * CAREERS_RESUME_PURGE_SCAN_CAP). The returned summary counts only
   * step-2 asset rows in `scanned`/`capped`; step 1 keeps its own
   * 500-row batch and is reported as `anonymizedApplications`.
   */
  async purgeExpiredResumes(
    now = new Date(),
    budgetMs = CAREERS_RESUME_PURGE_BUDGET_MS,
  ): Promise<CareersResumePurgeSummary> {
    const rejectedCutoff = new Date(
      now.getTime() - REJECTED_APPLICATION_RETENTION_MS,
    );
    const rejected = await this.prisma.jobApplication.findMany({
      where: {
        status: 'REJECTED', updatedAt: { lt: rejectedCutoff },
        email: { not: { contains: '@anonymized.' } },
      },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: 500,
    });
    let anonymizedApplications = 0;
    if (rejected.length > 0) {
      const scrubbed = await this.prisma.jobApplication.updateMany({
        // Round-18C: re-assert REJECTED + retention age in the write —
        // an application revived (REJECTED -> REVIEWING) between the
        // find and this update was anonymized while live.
        where: {
          id: { in: rejected.map((a) => a.id) },
          status: 'REJECTED',
          updatedAt: { lt: rejectedCutoff },
        },
        data: {
          fullName: 'Deleted Applicant',
          email: anonymizedEmail('deleted-applicant'),
          phone: '0000000', resumeUrl: null, experienceText: null,
          coverNote: null, availability: [], yearsExperience: null,
          workAuthorised: null, consent: false,
        },
      });
      anonymizedApplications = scrubbed.count;
    }
    const summary: CareersResumePurgeSummary = {
      purgedAssets: 0,
      anonymizedApplications,
      scanned: 0,
      fileDeleteFailed: 0,
      rowDeleteFailed: 0,
      skippedReferenced: 0,
      deadlineHit: false,
      capped: false,
    };
    const orphanCutoff = new Date(now.getTime() - RESUME_ORPHAN_TTL_MS);
    const startedAtMs = Date.now();
    let started = 0;
    // Round 50C: keyset-page past failed/skipped rows until the
    // purge cap fills, the pool is exhausted, the scan cap is
    // reached, or the deadline hits (see
    // CAREERS_RESUME_PURGE_SCAN_CAP). Keyset on (createdAt, id),
    // not a Prisma cursor: the cursor row itself is hard-deleted
    // by this sweep.
    let after: { createdAt: Date; id: string } | undefined;
    while (
      summary.purgedAssets < CAREERS_RESUME_PURGE_BATCH_SIZE &&
      summary.scanned < CAREERS_RESUME_PURGE_SCAN_CAP &&
      !summary.deadlineHit
    ) {
      const take = Math.min(
        CAREERS_RESUME_PURGE_BATCH_SIZE,
        CAREERS_RESUME_PURGE_SCAN_CAP - summary.scanned,
      );
      // Round 37C: exclude still-referenced resumes IN the query.
      // The old unordered take:500 included every referenced resume
      // older than 24h; once 500 existed they filled the window on
      // every tick (each `continue`d in the loop) and orphan/deleted
      // assets behind them were never purged. NOT EXISTS keeps the
      // batch to genuinely purgeable rows, oldest first. The loop
      // still rechecks reference as a race guard.
      const keyset = after
        ? Prisma.sql`AND (a."createdAt" > ${after.createdAt}
            OR (a."createdAt" = ${after.createdAt} AND a."id" > ${after.id}))`
        : Prisma.empty;
      const assets = await this.prisma.$queryRaw<
        Array<{
          id: string;
          publicId: string | null;
          createdAt: Date;
          deletedAt: Date | null;
        }>
      >`
        SELECT a."id", a."publicId", a."createdAt", a."deletedAt"
        FROM "UploadAsset" a
        WHERE a."credit" = ${PRIVATE_RESUME_CREDIT}
          AND (a."deletedAt" IS NOT NULL OR a."createdAt" < ${orphanCutoff})
          AND (
            a."deletedAt" IS NOT NULL
            OR NOT EXISTS (
              SELECT 1 FROM "JobApplication" j
              WHERE j."resumeUrl" = 'asset:' || a."id"
            )
          )
          ${keyset}
        ORDER BY a."createdAt" ASC, a."id" ASC
        LIMIT ${take}`;
      if (assets.length === 0) break;
      summary.scanned += assets.length;

      // Round 55C: reference race-guard for the whole page in ONE
      // query (was one jobApplication.count per non-deleted asset,
      // up to 500 counts per page / 2000 per tick, each a seq scan:
      // JobApplication has no resumeUrl index). The guard now reads
      // at page start instead of at each row's turn; it was never
      // atomic with the file delete, and apply() rejects resume
      // assets older than 24h, so a new reference can only come
      // from an apply already in flight across the orphan cutoff.
      // Migration 0008 (owner decision, not created here):
      // JobApplication (resumeUrl) — ideally partial
      // WHERE "resumeUrl" LIKE 'asset:%' — serves this IN list,
      // the NOT EXISTS above, and apply()'s already-used count.
      // UploadAsset likewise has no index at all: the sweep wants
      // (credit, createdAt, id) for this keyset order (the media
      // purge wants (deletedAt, id); see jobs.service 0008 notes).
      const unclaimedIds = assets
        .filter((a) => !a.deletedAt)
        .map((a) => a.id);
      const referencedIds = new Set<string>();
      if (unclaimedIds.length > 0) {
        const references = await this.prisma.jobApplication.findMany({
          where: {
            resumeUrl: { in: unclaimedIds.map((id) => `asset:${id}`) },
          },
          select: { resumeUrl: true },
        });
        for (const ref of references) {
          if (ref.resumeUrl) referencedIds.add(ref.resumeUrl.slice('asset:'.length));
        }
      }

      let examined = 0;
      for (const asset of assets) {
        if (summary.purgedAssets >= CAREERS_RESUME_PURGE_BATCH_SIZE) break;
        if (started > 0 && Date.now() - startedAtMs >= budgetMs) {
          summary.deadlineHit = true;
          break;
        }
        started += 1;
        examined += 1;
        if (!asset.deletedAt && referencedIds.has(asset.id)) {
          summary.skippedReferenced += 1;
          continue;
        }
        if (asset.publicId) {
          try {
            await this.storage.delete(asset.publicId);
          } catch (err) {
            // Round 15: keep the asset row so the next tick retries.
            // Deleting the row after a failed file delete orphaned a
            // private resume PDF with no record pointing at it.
            summary.fileDeleteFailed += 1;
            this.logger.warn(
              `Resume purge: could not delete file for ${asset.id} (will retry next tick): ` +
              `${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
        }
        try {
          await this.prisma.uploadAsset.delete({ where: { id: asset.id } });
          summary.purgedAssets += 1;
        } catch (err) {
          // Round 50C: file gone but row delete failed (e.g. the
          // media sweep removed it first) — count and page past
          // instead of aborting the whole tick; the next tick
          // retries against the absent file.
          summary.rowDeleteFailed += 1;
          this.logger.warn(
            `Resume purge: file gone but row delete failed for ${asset.id} (will retry next tick): ` +
            `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      // A short page fully examined means the pool is exhausted;
      // stopping at a cap short of that may leave backlog.
      const exhausted = assets.length < take && examined === assets.length;
      if (
        summary.purgedAssets >= CAREERS_RESUME_PURGE_BATCH_SIZE ||
        summary.scanned >= CAREERS_RESUME_PURGE_SCAN_CAP
      ) {
        summary.capped = !exhausted;
        break;
      }
      if (summary.deadlineHit || assets.length < take) break;
      const last = assets[assets.length - 1]!;
      // createdAt is non-null in the schema; without it there is no
      // safe keyset position, so stop rather than re-scan the page.
      if (!last.createdAt) break;
      after = { createdAt: last.createdAt, id: last.id };
    }
    if (summary.capped && summary.scanned >= CAREERS_RESUME_PURGE_SCAN_CAP) {
      // Scan cap bound the tick: newer purgeable rows may still be
      // starved behind poison rows (50C residual). Surface it —
      // those rows need operator/storage repair.
      this.logger.warn({
        event: 'careers.resume_purge_scan_cap',
        scanned: summary.scanned,
        purgedAssets: summary.purgedAssets,
        fileDeleteFailed: summary.fileDeleteFailed,
        rowDeleteFailed: summary.rowDeleteFailed,
        skippedReferenced: summary.skippedReferenced,
      });
    }
    return summary;
  }

  /**
   * Public resume upload (finding 17): rate-limited at the controller,
   * PDF-only by magic bytes, 5 MB cap, stored as a PRIVATE asset that the
   * public media route refuses to serve. Returns only the asset id.
   */
  async uploadResume(file: ResumeFile | undefined) {
    if (!file?.buffer?.length) {
      throw validationError(
        'A PDF file is required in the "file" field.', 'file',
      );
    }
    if (file.buffer.length > RESUME_MAX_BYTES) {
      throw validationError('Resume PDF must be 5 MB or smaller.', 'file');
    }
    if (sniffMimeType(file.buffer) !== 'application/pdf') {
      throw validationError('Resume must be a PDF file.', 'file');
    }
    const id = randomUUID();
    const key = `resumes/${id}.pdf`;
    const stored = await this.storage.put(key, file.buffer);
    try {
      await this.prisma.uploadAsset.create({
        data: {
          id,
          url: `private://resume/${id}`,
          publicId: stored.key,
          // Round 33C: same control/bidi stripping as media uploads —
          // the raw applicant-supplied name reached the admin
          // download's Content-Disposition (extension spoofing).
          fileName: safeDownloadFileName(file.originalname || 'resume.pdf'),
          mimeType: 'application/pdf',
          sizeBytes: stored.sizeBytes,
          altText: 'Career resume (private)',
          credit: PRIVATE_RESUME_CREDIT,
          uploadedById: null,
        },
      });
    } catch (err) {
      // Round 48C: mirror media round 47B — the rollback delete was
      // silent on failure, orphaning a private resume PDF (PII) with
      // no pointer anywhere (the asset row create is what just
      // failed, so the careers purge can never find it). Log the
      // asset id + storage key — the key is already logged by
      // StorageService.put on every store; never the file name or
      // contents — so an operator can remove the orphan manually;
      // the original error still throws.
      await this.storage.delete(stored.key).catch((deleteErr: unknown) => {
        this.logger.error({
          event: 'careers.resume_upload_rollback_delete_failed',
          assetId: id,
          storageKey: stored.key,
          error:
            deleteErr instanceof Error ? deleteErr.message : String(deleteErr),
        });
      });
      throw err;
    }
    return { resumeUploadAssetId: id, expiresInHours: 24 };
  }

  async publicRoles(q: RoleQueryDto) {
    const department = assertEnumFilter(q.department, DEPARTMENTS, 'department');
    const where: Prisma.CareerRoleWhereInput = {
      isOpen: true, deletedAt: null,
      ...(department ? { department } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.careerRole.findMany({
        where,
        orderBy: parseSort(q.sort, ['postedAt', 'title'], { postedAt: 'desc' }),
        skip: q.skip, take: q.take,
        select: {
          id: true, slug: true, title: true, department: true, type: true,
          payRangeLabel: true, locationLabel: true, description: true,
          isOpen: true, postedAt: true,
        },
      }),
      this.prisma.careerRole.count({ where }),
    ]);
    return paginate(items, total, q.page, q.limit);
  }

  async publicRole(idOrSlug: string) {
    const role = await this.prisma.careerRole.findFirst({
      where: { deletedAt: null, isOpen: true, OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      // Same public projection as the list (round-18C: detail returned
      // the full row incl. deletedAt/timestamps).
      select: {
        id: true, slug: true, title: true, department: true, type: true,
        payRangeLabel: true, locationLabel: true, description: true,
        isOpen: true, postedAt: true,
      },
    });
    if (!role) throw AppError.notFound('Role');
    return role;
  }

  async apply(dto: ApplyDto) {
    // Defence in depth behind the DTO caps (public endpoint: the array
    // is stored verbatim, so bound its size however this is called).
    if (
      dto.availability &&
      (dto.availability.length > MAX_AVAILABILITY_ENTRIES ||
        dto.availability.some(
          (entry) => typeof entry !== 'string' || entry.length > MAX_AVAILABILITY_ENTRY_LENGTH,
        ))
    ) {
      throw validationError(
        `availability must contain at most ${MAX_AVAILABILITY_ENTRIES} entries of ${MAX_AVAILABILITY_ENTRY_LENGTH} characters.`,
        'availability',
      );
    }
    if (!dto.fullName?.trim()) {
      throw validationError('fullName is required.', 'fullName');
    }
    assertPhone(dto.phone);
    const phone = normalizePhoneE164(dto.phone) ?? dto.phone;
    if (!dto.consent) {
      throw validationError(
        'consent is required so we can process your application.',
        'consent',
      );
    }
    let role: CareerRole | null = null;
    if (dto.roleId) {
      role = await this.prisma.careerRole.findFirst({
        where: { id: dto.roleId, deletedAt: null },
      });
      if (!role) throw validationError('roleId does not match a role.', 'roleId');
      if (!role.isOpen) {
        throw AppError.conflict(
          `Applications for "${role.title}" are closed. You can join the talent list instead.`,
        );
      }
    }
    if (dto.resumeUploadAssetId && dto.resumeUrl) {
      throw validationError(
        'Send either resumeUploadAssetId or resumeUrl, not both.', 'resumeUrl',
      );
    }
    let resumeUrl = dto.resumeUrl ? assertResumeUrl(dto.resumeUrl) : null;
    if (dto.resumeUploadAssetId) {
      const asset = await this.prisma.uploadAsset.findFirst({
        where: { id: dto.resumeUploadAssetId, deletedAt: null },
      });
      if (!asset || asset.credit !== PRIVATE_RESUME_CREDIT) {
        throw validationError(
          'resumeUploadAssetId does not match an uploaded resume. Upload via POST /public/careers/resume-upload first.',
          'resumeUploadAssetId',
        );
      }
      if (asset.mimeType !== 'application/pdf') {
        throw validationError('Resume must be a PDF file.', 'resumeUploadAssetId');
      }
      if (Date.now() - asset.createdAt.getTime() > 24 * 3600 * 1000) {
        throw validationError('That resume upload has expired; please upload again.', 'resumeUploadAssetId');
      }
      const alreadyUsed = await this.prisma.jobApplication.count({
        where: { resumeUrl: `asset:${asset.id}` },
      });
      if (alreadyUsed > 0) {
        throw validationError('That resume upload was already used; please upload again.', 'resumeUploadAssetId');
      }
      resumeUrl = `asset:${asset.id}`;
    }
    // Dedupe: same email + same role (or talent list) within 30 days.
    const duplicate = await this.prisma.jobApplication.findFirst({
      where: {
        email: dto.email.trim().toLowerCase(),
        roleId: role?.id ?? null,
        status: { in: ['NEW', 'REVIEWING', 'INTERVIEW'] },
        createdAt: { gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) },
      },
      select: { code: true },
    });
    if (duplicate) {
      throw AppError.conflict(
        `You already applied for this role recently (reference ${duplicate.code}). We review every application and reply by email.`,
      );
    }
    if (!resumeUrl && !(dto.experienceText && dto.experienceText.trim().length >= 20)) {
      throw validationError(
        'Please upload a resume or paste at least 20 characters of experience.',
        'experienceText',
      );
    }
    const application = await createWithReferenceCode(
      codeRef('APP'),
      async () => {
        const last = await this.prisma.jobApplication.findFirst({
          where: { code: { startsWith: `${codeRef('APP')}-` } },
          orderBy: { code: 'desc' }, select: { code: true },
        });
        return parseReferenceSuffix(last?.code, codeRef('APP'));
      },
      (code) =>
        this.prisma.$transaction(async (tx) => {
          // Round-18C: the duplicate/resume/role-open checks above are
          // check-then-act; concurrent applies for the same email+role
          // (or reusing one resume upload) both passed. Serialise on
          // advisory locks and re-check inside the transaction.
          const emailKey = dto.email.trim().toLowerCase();
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`careers-apply:${emailKey}:${role?.id ?? 'talent'}`}))`;
          if (dto.resumeUploadAssetId) {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`careers-resume:${dto.resumeUploadAssetId}`}))`;
            const used = await tx.jobApplication.count({
              where: { resumeUrl: `asset:${dto.resumeUploadAssetId}` },
            });
            if (used > 0) {
              throw validationError('That resume upload was already used; please upload again.', 'resumeUploadAssetId');
            }
          }
          if (role) {
            const freshRole = await tx.careerRole.findFirst({
              where: { id: role.id, deletedAt: null },
              select: { isOpen: true, title: true },
            });
            if (!freshRole || !freshRole.isOpen) {
              throw AppError.conflict(
                `Applications for "${role.title}" are closed. You can join the talent list instead.`,
              );
            }
          }
          const racedDuplicate = await tx.jobApplication.findFirst({
            where: {
              email: emailKey,
              roleId: role?.id ?? null,
              status: { in: ['NEW', 'REVIEWING', 'INTERVIEW'] },
              createdAt: { gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) },
            },
            select: { code: true },
          });
          if (racedDuplicate) {
            throw AppError.conflict(
              `You already applied for this role recently (reference ${racedDuplicate.code}). We review every application and reply by email.`,
            );
          }
          const created = await tx.jobApplication.create({
            data: {
              code,
              roleId: role?.id ?? null,
              fullName: dto.fullName.trim(),
              email: dto.email.trim().toLowerCase(),
              phone,
              yearsExperience: dto.yearsExperience ?? null,
              availability: dto.availability ?? [],
              resumeUrl,
              experienceText: dto.experienceText ?? null,
              coverNote: dto.coverNote ?? null,
              workAuthorised: dto.workAuthorised ?? null,
              consent: dto.consent,
            },
          });
          // Round 53C: id only; recipient/name/code/roleTitle
          // derive from the JobApplication row at drain time.
          await enqueueOutbox(tx, 'JobApplication', created.id, 'careers.application.received', {
            applicationId: created.id,
          });
          return created;
        }),
    );
    return {
      reference: application.code,
      status: application.status,
      roleTitle: role?.title ?? null,
      talentList: role === null,
      message: 'Application received. We review every application and reply by email.',
    };
  }

  // ------------------------------------------------------------------ admin
  async adminRoles(q: RoleQueryDto & { isOpen?: string }) {
    const department = assertEnumFilter(q.department, DEPARTMENTS, 'department');
    if (q.isOpen !== undefined && !['true', 'false'].includes(q.isOpen)) {
      throw validationError('isOpen must be true or false.', 'isOpen');
    }
    const where: Prisma.CareerRoleWhereInput = {
      deletedAt: null,
      ...(department ? { department } : {}),
      ...(q.isOpen !== undefined ? { isOpen: q.isOpen === 'true' } : {}),
      ...(q.search ? { title: { contains: q.search, mode: 'insensitive' } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.careerRole.findMany({
        where,
        orderBy: parseSort(q.sort, ['postedAt', 'title'], { postedAt: 'desc' }),
        skip: q.skip, take: q.take,
        include: { _count: { select: { applications: true } } },
      }),
      this.prisma.careerRole.count({ where }),
    ]);
    return paginate(items, total, q.page, q.limit);
  }

  private slugify(title: string): string {
    return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100) || 'role';
  }

  async adminCreateRole(dto: UpsertRoleDto, actorId: string) {
    let slug = dto.slug ?? this.slugify(dto.title);
    if (await this.prisma.careerRole.findUnique({ where: { slug } })) {
      slug = `${slug}-${Date.now().toString(36)}`;
    }
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.careerRole.create({
        data: {
          slug, title: dto.title, department: dto.department, type: dto.type,
          payRangeLabel: dto.payRangeLabel ?? null,
          locationLabel: dto.locationLabel ?? null,
          description: dto.description ?? null,
          isOpen: dto.isOpen ?? true,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'careers.role_create', entityType: 'CareerRole', entityId: role.id,
        after: { title: role.title, slug: role.slug },
      });
      return role;
    });
  }

  async adminUpdateRole(id: string, dto: UpdateRoleDto, actorId: string) {
    const role = await this.prisma.careerRole.findFirst({ where: { id, deletedAt: null } });
    if (!role) throw AppError.notFound('Role');
    if (dto.slug !== undefined && dto.slug !== role.slug) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dto.slug)) {
        throw validationError('slug must be lowercase words separated by hyphens.', 'slug');
      }
      const clash = await this.prisma.careerRole.findUnique({ where: { slug: dto.slug } });
      if (clash) throw AppError.conflict(`Slug "${dto.slug}" is already used by another role.`);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.careerRole.update({
      where: { id },
      data: {
        ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.department !== undefined ? { department: dto.department } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.payRangeLabel !== undefined ? { payRangeLabel: dto.payRangeLabel } : {}),
        ...(dto.locationLabel !== undefined ? { locationLabel: dto.locationLabel } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.isOpen !== undefined ? { isOpen: dto.isOpen } : {}),
      },
      });
      await writeAudit(tx, {
        actorId, action: 'careers.role_update', entityType: 'CareerRole', entityId: id,
        before: { isOpen: role.isOpen, slug: role.slug },
        after: { isOpen: updated.isOpen, title: updated.title, slug: updated.slug },
      });
      return updated;
    });
  }

  async adminDeleteRole(id: string, actorId: string) {
    const role = await this.prisma.careerRole.findFirst({ where: { id, deletedAt: null } });
    if (!role) throw AppError.notFound('Role');
    await this.prisma.$transaction(async (tx) => {
      await tx.careerRole.update({
        where: { id }, data: { deletedAt: new Date(), isOpen: false },
      });
      await writeAudit(tx, {
        actorId, action: 'careers.role_delete', entityType: 'CareerRole', entityId: id,
      });
    });
    return { id, deleted: true };
  }

  async adminApplications(q: ApplicationQueryDto) {
    const status = assertEnumFilter(q.status, APPLICATION_STATUSES, 'status');
    const where: Prisma.JobApplicationWhereInput = {
      ...(status ? { status } : {}),
      ...(q.roleId ? { roleId: q.roleId } : {}),
      ...(q.search
        ? {
            OR: [
              { code: { contains: q.search, mode: 'insensitive' } },
              { fullName: { contains: q.search, mode: 'insensitive' } },
              { email: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total, counts] = await Promise.all([
      this.prisma.jobApplication.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'fullName']),
        skip: q.skip, take: q.take,
        include: { role: { select: { id: true, title: true, department: true } } },
      }),
      this.prisma.jobApplication.count({ where }),
      this.prisma.jobApplication.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    return {
      ...paginate(items, total, q.page, q.limit),
      statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    };
  }

  async adminApplication(id: string) {
    const application = await this.prisma.jobApplication.findUnique({
      where: { id },
      include: { role: true },
    });
    if (!application) throw AppError.notFound('Application');
    return application;
  }

  async adminUpdateApplication(id: string, statusRaw: string, actorId: string) {
    const status = statusRaw.toUpperCase() as ApplicationStatus;
    if (!Object.keys(TRANSITIONS).includes(status)) {
      throw validationError(`Unknown application status "${statusRaw}".`, 'status');
    }
    const application = await this.prisma.jobApplication.findUnique({ where: { id } });
    if (!application) throw AppError.notFound('Application');
    const updated: JobApplication = await this.prisma.$transaction(async (tx) => {
      // Round-18C: transition checked on the locked fresh row — two
      // admins moving the same application concurrently both passed
      // the stale check and sent conflicting status emails.
      await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${id} FOR UPDATE`;
      const fresh = await tx.jobApplication.findUnique({ where: { id } });
      if (!fresh) throw AppError.notFound('Application');
      if (fresh.status !== status && !TRANSITIONS[fresh.status].includes(status)) {
        throw AppError.conflict(
          `Application cannot move from ${fresh.status} to ${status}. Allowed: ${TRANSITIONS[fresh.status].join(', ') || 'none'}.`,
        );
      }
      const u = await tx.jobApplication.update({ where: { id }, data: { status } });
      await writeAudit(tx, {
        actorId, action: 'careers.application_status', entityType: 'JobApplication',
        entityId: id, before: { status: application.status }, after: { status },
      });
      if (status !== application.status) {
        // Status enum stays as the snapshot this mail announces;
        // identity/code derive from the row at drain time.
        await enqueueOutbox(tx, 'JobApplication', id, 'careers.application.status_changed', {
          applicationId: id, status,
        });
      }
      return u;
    });
    return updated;
  }

  /** Admin-only resume download for asset-backed applications. */
  async adminResumeFile(id: string): Promise<StreamableFile> {
    const application = await this.prisma.jobApplication.findUnique({ where: { id } });
    if (!application) throw AppError.notFound('Application');
    if (!application.resumeUrl?.startsWith('asset:')) {
      throw AppError.notFound('Uploaded resume');
    }
    const asset = await this.prisma.uploadAsset.findFirst({
      where: { id: application.resumeUrl.slice('asset:'.length), deletedAt: null },
    });
    if (!asset?.publicId) throw AppError.notFound('Uploaded resume');
    const buffer = await this.storage.get(asset.publicId);
    // Round 33C: full safeDownloadFileName (quotes/backslash/controls/
    // bidi overrides), not just quote+CRLF — rows stored before the
    // upload-side fix are cleaned here too.
    const cleaned = safeDownloadFileName(asset.fileName || 'resume.pdf');
    const safeName = cleaned === 'file' ? 'resume.pdf' : cleaned;
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition:
        `attachment; filename="${safeName.replace(/[^\x20-\x7E]/g, '_')}"; `
        + `filename*=UTF-8''${encodeURIComponent(safeName)}`,
    });
  }
}

export class AdminRoleQueryDto extends RoleQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) isOpen?: string;
}

@ApiTags('careers')
@ApiErrorEnvelopeResponses()
@Controller('public/careers')
export class PublicCareersController {
  constructor(private readonly service: CareersService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicCareerRoleListResponseDto)
  @Get()
  @ApiOperation({ summary: 'Open roles with pay transparency' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'postedAt:desc' })
  @ApiQuery({ name: 'search', required: false, example: 'server' })
  @ApiQuery({ name: 'department', required: false, example: 'KITCHEN' })
  list(@Query(new ZodValidationPipe(roleQuerySchema)) q: RoleQueryDto) {
    return this.service.publicRoles(q);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicCareerRoleDto)
  @Get(':id')
  @ApiOperation({ summary: 'Open role detail by id or slug' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.publicRole(id);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiCreatedTypedEnvelopeResponse(ResumeUploadResponseDto)
  @Post('resume-upload')
  @UseInterceptors(
    FileInterceptor('file', {
      // Bound every multipart dimension, not just file size (as media).
      limits: {
        fileSize: RESUME_MAX_BYTES, files: 1, fields: 10, parts: 12,
        fieldSize: 4096,
      },
    }),
  )
  @ApiOperation({ summary: 'Upload a private PDF resume (returns asset id for apply)' })
  uploadResume(@UploadedFileParam() file: ResumeFile | undefined) {
    return this.service.uploadResume(file);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Idempotent('careers.apply')
  @ApiCreatedTypedEnvelopeResponse(ApplyResponseDto)
  @Post('applications')
  @ApiOperation({ summary: 'Apply for a role or join the talent list (application reference code)' })
  apply(@Body(new ZodValidationPipe(applySchema)) dto: ApplyDto) {
    return this.service.apply(dto);
  }
}

@ApiTags('admin-careers')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/careers')
export class AdminCareersController {
  constructor(private readonly service: CareersService) {}

  @ApiOkTypedEnvelopeResponse(AdminCareerRoleListResponseDto)
  @Get('roles')
  @ApiOperation({ summary: 'List roles incl. closed (admin)' })
  @RequirePermissions('careers.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'postedAt:desc' })
  @ApiQuery({ name: 'search', required: false, example: 'server' })
  @ApiQuery({ name: 'department', required: false, example: 'KITCHEN' })
  @ApiQuery({ name: 'isOpen', required: false, example: 'true' })
  roles(@Query(new ZodValidationPipe(adminRoleQuerySchema)) q: AdminRoleQueryDto) {
    return this.service.adminRoles(q);
  }

  @ApiCreatedTypedEnvelopeResponse(CareerRoleResponseDto)
  @Post('roles')
  @ApiOperation({ summary: 'Create a career role' })
  @RequirePermissions('careers.manage')
  createRole(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(upsertRoleSchema)) dto: UpsertRoleDto) {
    return this.service.adminCreateRole(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CareerRoleResponseDto)
  @Patch('roles/:id')
  @ApiOperation({ summary: 'Update a career role' })
  @RequirePermissions('careers.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateRoleSchema)) dto: UpdateRoleDto,
  ) {
    return this.service.adminUpdateRole(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(DeleteCareerRoleResponseDto)
  @Delete('roles/:id')
  @ApiOperation({ summary: 'Delete a career role' })
  @RequirePermissions('careers.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteRole(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDeleteRole(id, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminApplicationListResponseDto)
  @Get('applications')
  @ApiOperation({ summary: 'List job applications (admin)' })
  @RequirePermissions('applications.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'status', required: false, example: 'NEW' })
  @ApiQuery({ name: 'roleId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  applications(@Query(new ZodValidationPipe(applicationQuerySchema)) q: ApplicationQueryDto) {
    return this.service.adminApplications(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminApplicationDetailResponseDto)
  @Get('applications/:id')
  @ApiOperation({ summary: 'Job application detail (admin)' })
  @RequirePermissions('applications.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  application(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminApplication(id);
  }

  @ApiFileDownloadResponse()
  @Get('applications/:id/resume')
  @ApiOperation({ summary: 'Download an application resume PDF (private, no-store)' })
  @RequirePermissions('applications.read')
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  resume(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminResumeFile(id);
  }

  @ApiOkTypedEnvelopeResponse(JobApplicationResponseDto)
  @Patch('applications/:id')
  @ApiOperation({ summary: 'Move an application to a new status' })
  @RequirePermissions('applications.update')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateApplicationSchema)) dto: UpdateApplicationDto,
  ) {
    return this.service.adminUpdateApplication(id, dto.status, user.id);
  }
}

@Module({
  controllers: [PublicCareersController, AdminCareersController],
  providers: [CareersService],
  exports: [CareersService],
})
export class CareersModule {}
