/**
 * Exports service — admins download restaurant data as CSV or PDF files,
 * with expiry and per-type permission checks. Exception: this file also
 * holds the DTOs, controller and module.
 */
import {
  Body, Controller, Get, Header, Injectable, Logger, Module, OnModuleInit,
  Optional, Param, Post, Query, StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiProperty, ApiPropertyOptional, ApiParam, ApiQuery } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiFileDownloadResponse, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  CreateExportResponseDto, ExportJobDto, ExportListResponseDto,
} from './exports.dto';
import { IsEnum, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import type { ExportFormat, Prisma } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { ListQueryDto, parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from '../../integrations/storage/storage.service';
import { JobsService } from '../../common/jobs/jobs.service';
import {
  assertEnumFilter, validationError, writeAudit,
} from '../audit-logs/shared.util';
import { resolveRange } from '../reports/date-range';
import { CSV_UTF8_BOM, csvSafeCell } from '../../common/utils/security.util';
import { brandSlug, restaurantName } from '../../config/brand';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  createExportSchema,
  exportQuerySchema,
} from './exports.validation';

export const EXPORT_TYPES = [
  'orders', 'reservations', 'customers', 'gift-cards', 'payments',
  'enquiries', 'reviews',
] as const;
export type ExportType = (typeof EXPORT_TYPES)[number];
/**
 * Round 56C: export types whose files carry personal identity
 * (names / emails / phones / free text about a person). Payments
 * is the only exclusion: its rows are ids, amounts and provider
 * references, no identity columns (see fetchRows — if a payments
 * column ever gains identity, it must join this list). Customer
 * anonymize invalidates every not-yet-purged export of these
 * types: an ExportJob has no subject linkage, so which files
 * contain the anonymized person cannot be known without reading
 * them (and PDF text is transliterated/truncated, so a content
 * search can miss) — fail-closed invalidation of regenerable
 * 7-day exports is the only sound bound. See CustomersPrivacy.
 */
export const PII_EXPORT_TYPES = [
  'orders', 'reservations', 'customers', 'gift-cards',
  'enquiries', 'reviews',
] as const satisfies readonly ExportType[];
/**
 * Round 56C: advisory lock serialising PII export generation
 * against the anonymize core transaction. Without it, an export
 * whose row is inserted after anonymize's invalidation statement
 * but before its commit reads pre-scrub rows (uncommitted scrub
 * is invisible) and finalizes a PII file after anonymize
 * completes. With it: export first -> anonymize waits, then
 * invalidates the COMPLETED/RUNNING job; anonymize first ->
 * export waits, then reads scrubbed rows. Payments exports do
 * not take the lock (no identity columns). Distinct from the
 * jobs tick lock (727001).
 */
export const EXPORT_ANONYMIZE_LOCK_KEY = 727002;
export const MAX_EXPORT_ROWS = 5000;
export const EXPORT_EXPIRY_DAYS = 7;
/**
 * Per-tick expiry purge cap, matching the careers/media purge batch
 * size. Round 50C: this caps files PURGED per tick (and is the scan
 * page size), not rows examined — see EXPORT_PURGE_SCAN_CAP.
 */
export const EXPORT_PURGE_BATCH_SIZE = 500;
/**
 * Round 50C poison-row fairness (the media round-49C pattern): max
 * candidates examined per tick across pages. The batch used to be
 * the whole scan window, so 500 permanently-failing oldest rows
 * (traversal fileUrl, S3 selected) filled every batch and starved
 * newer expired exports forever — their PII files never deleted.
 * The sweep now keyset-pages oldest-first (expiresAt, id) past
 * failed rows until EXPORT_PURGE_BATCH_SIZE files are purged, the
 * pool is exhausted, this scan cap is reached, or the deadline
 * hits. Bound: rows are tiny (id/fileUrl/expiresAt) and a failing
 * delete is a local fast-fail (traversal check, unwired-S3 503) or
 * deadline-bound on a sick filesystem, so 4 pages (2000 examined,
 * up to 1500 poison rows skipped past while still purging 500) is
 * cheap; a storage-wide failure is bounded by this cap plus the
 * deadline, never an unbounded scan. Residual: more than ~1500
 * permanently-failing oldest rows still starve newer ones — those
 * rows need operator/storage repair, not a wider scan every tick;
 * hitting the cap is logged (exports.purge_scan_cap).
 */
export const EXPORT_PURGE_SCAN_CAP = 2000;
/**
 * Stop starting new delete chunks after this long (checked between
 * chunks, at least one chunk always starts — the media purge
 * pattern). Local rm is fast, so the batch cap normally binds
 * first; the budget bounds a sick filesystem well inside the 5m
 * job timeout.
 */
export const EXPORT_PURGE_BUDGET_MS = 60_000;

/** CSV cell: canonical implementation in common/utils/security.util.ts. */
export const csvCell = csvSafeCell;

export function buildCsv(headers: string[], rows: unknown[][]): string {
  const row = (cells: unknown[]) => cells.map(csvCell).join(',');
  // BOM first (see CSV_UTF8_BOM) so Excel-on-Windows reads the unicode
  // guest/customer names as UTF-8; headers are csvSafeCell'd as usual.
  return CSV_UTF8_BOM + [row(headers), ...rows.map(row)].join('\r\n') + '\r\n';
}

/** Per-type permission on top of reports.export (audit finding 8). */
export const EXPORT_TYPE_PERMISSIONS: Record<ExportType, string> = {
  orders: 'orders.read',
  reservations: 'reservations.read',
  customers: 'customers.export',
  'gift-cards': 'gift_cards.read',
  payments: 'payments.read',
  enquiries: 'enquiries.read',
  reviews: 'reviews.read',
};

export interface ExportActor {
  id: string;
  permissions: string[];
  role?: string;
  roles?: string[];
}

function isOwnerRole(actor: ExportActor): boolean {
  return actor.role === 'OWNER' || (actor.roles?.includes('OWNER') ?? false);
}

function assertCanAccessJob(
  job: { requestedById: string | null; type?: string },
  actor: ExportActor,
): void {
  if (job.requestedById !== actor.id && !isOwnerRole(actor)) {
    // 404-shaped: do not confirm another exporter's job exists.
    throw AppError.notFound('Export');
  }
  // Round-11: re-check the per-type permission at access time, not
  // only at creation. A permission revoked after the export was
  // created (or an owner-role account without the type permission)
  // must not keep downloading the PII file for its 7-day lifetime.
  const required =
    job.type && job.type in EXPORT_TYPE_PERMISSIONS
      ? EXPORT_TYPE_PERMISSIONS[job.type as ExportType]
      : undefined;
  if (required && !actor.permissions.includes(required)) {
    throw AppError.forbidden(
      `Exporting ${job.type} requires the ${required} permission.`,
    );
  }
}

/** Never leak the storage key (fileUrl holds it) to API clients. */
function presentJob<T extends { fileUrl: string | null }>(job: T) {
  const { fileUrl: _fileUrl, ...rest } = job;
  return { ...rest, hasFile: Boolean(job.fileUrl) };
}

const PDF_TRANSLITERATION: Record<string, string> = {
  '£': 'GBP ', '€': 'EUR ', '—': '-', '–': '-', '‘': "'", '’': "'",
  '“': '"', '”': '"', '…': '...', '×': 'x', '•': '-',
};

/**
 * The built-in Helvetica font is WinAnsi-only: transliterate accents
 * (é -> e) and common symbols instead of silently emitting '?'. Anything
 * still non-ASCII becomes '?' — the PDF header line says so, and CSV is
 * the lossless format.
 */
export function pdfSafeText(text: string): string {
  const mapped = [...text].map((ch) => PDF_TRANSLITERATION[ch] ?? ch).join('');
  return mapped.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function pdfEscape(text: string): string {
  return pdfSafeText(text).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, '?');
}

/** Minimal, valid multi-page PDF (text table) — no external dependency. */
export function buildPdf(title: string, headers: string[], rows: unknown[][]): Buffer {
  const linesPerPage = 45;
  // Lines are produced on demand per page instead of materialising
  // allLines + pages copies of the whole export (round-3 perf); output
  // bytes are unchanged.
  const headerLines = [
    title,
    `Generated ${new Date().toISOString()} — ${restaurantName()}`,
    'Note: PDF uses a Latin font; accented characters are transliterated. Use CSV for exact text.',
    'Note: each PDF line is truncated to 160 characters; use CSV for full text.',
    '',
    headers.join(' | '),
  ];
  const totalLines = headerLines.length + rows.length;
  const lineAt = (index: number): string =>
    index < headerLines.length
      ? headerLines[index]!
      : rows[index - headerLines.length]!.map((c) => String(c ?? '')).join(' | ');
  const pages: string[][] = [];
  for (let start = 0; start < totalLines; start += linesPerPage) {
    const page: string[] = [];
    for (let i = start; i < Math.min(start + linesPerPage, totalLines); i++) {
      page.push(lineAt(i));
    }
    pages.push(page);
  }
  if (pages.length === 0) pages.push([title]);

  const objects: string[] = [];
  const addObject = (content: string): number => {
    objects.push(content);
    return objects.length; // 1-based object number
  };
  const fontId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds: number[] = [];
  for (const pageLines of pages) {
    const stream = [
      'BT /F1 9 Tf 40 800 Td 13 TL',
      ...pageLines.map((line, index) =>
        index === 0
          ? `(${pdfEscape(line.slice(0, 160))}) Tj`
          : `T* (${pdfEscape(line.slice(0, 160))}) Tj`,
      ),
      'ET',
    ].join('\n');
    const streamId = addObject(
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = addObject(
      `<< /Type /Page /Parent PAGES_ID 0 R /MediaBox [0 0 612 842] ` +
      `/Contents ${streamId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`,
    );
    pageIds.push(pageId);
  }
  const pagesId = addObject(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
  );
  const catalogId = addObject(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  objects.forEach((content, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${content.replace('PAGES_ID', String(pagesId))}\nendobj\n`;
  });
  const xrefStart = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf +=
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\n` +
    `startxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

export class CreateExportDto {
  @ApiProperty({ example: 'orders', enum: EXPORT_TYPES })
  @IsEnum(EXPORT_TYPES) type!: ExportType;
  @ApiPropertyOptional({ example: 'CSV', enum: ['CSV', 'PDF'], default: 'CSV' })
  @IsOptional() @IsEnum(['CSV', 'PDF']) format: ExportFormat = 'CSV';
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Custom range start date, inclusive (YYYY-MM-DD). Ignored when range is a non-custom preset (preset wins)' })
  @IsOptional() @IsString() @MaxLength(64) from?: string;
  @ApiPropertyOptional({ example: '2026-12-18', description: 'Custom range end date, inclusive (YYYY-MM-DD). Ignored when range is a non-custom preset (preset wins)' })
  @IsOptional() @IsString() @MaxLength(64) to?: string;
  @ApiPropertyOptional({ example: 'custom', description: 'Preset: today, yesterday, 7d, 30d, 90d, month or custom (default 30d; custom when from/to are given). A non-custom preset wins over from/to — omit range or send range=custom to use from/to' })
  @IsOptional() @IsString() @MaxLength(64) range?: string;
  @ApiPropertyOptional({ example: { status: 'CONFIRMED' }, type: 'object', additionalProperties: true })
  @IsOptional() @IsObject() filters?: Record<string, unknown>;
}
export class ExportQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) type?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
}

@Injectable()
export class ExportsService implements OnModuleInit {
  private readonly logger = new Logger(ExportsService.name);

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
    this.jobs?.register('exports.purge-expired', async (now) => {
      const purged = await this.purgeExpiredExports(now);
      if (purged > 0) this.logger.log(`Purged ${purged} expired export file(s).`);
    });
  }

  /**
   * Delete expired export FILES (not just the DB pointer) and mark jobs
   * EXPIRED. The common JobsService cleanup only nulls fileUrl, which
   * would orphan PII files on disk forever (audit finding 9).
   *
   * Round 50C: keyset-pages oldest-first past failed rows so poison
   * rows cannot starve newer expired exports, bounded by purge cap,
   * scan cap and deadline (see EXPORT_PURGE_SCAN_CAP). Eligibility
   * is unchanged (expiresAt past, fileUrl present, COMPLETED/EXPIRED
   * only) and fileUrl is retained while its file delete fails, so
   * the next tick retries exactly those rows. Returns the number of
   * files purged this tick (unchanged); a scan-cap or deadline stop
   * is logged with the examined/failed counts, since the return
   * value alone cannot distinguish "pool empty" from "bounded".
   */
  async purgeExpiredExports(
    now = new Date(),
    budgetMs = EXPORT_PURGE_BUDGET_MS,
  ): Promise<number> {
    // Round-3 perf: bounded-concurrency deletes + one status flip
    // per page (round 50C: per page, so progress is persisted
    // before paging on; a single-page tick is still one flip).
    const CONCURRENCY = 10;
    const startedAtMs = Date.now();
    let startedChunks = 0;
    let scanned = 0;
    let purged = 0;
    let fileDeleteFailed = 0;
    let deadlineHit = false;
    let capped = false;
    // Keyset on (expiresAt, id), not a Prisma cursor: purged rows
    // leave the eligible pool (fileUrl nulled) as the sweep runs.
    let after: { expiresAt: Date; id: string } | undefined;
    while (
      purged < EXPORT_PURGE_BATCH_SIZE &&
      scanned < EXPORT_PURGE_SCAN_CAP &&
      !deadlineHit
    ) {
      const take = Math.min(
        EXPORT_PURGE_BATCH_SIZE,
        EXPORT_PURGE_SCAN_CAP - scanned,
      );
      const expired = await this.prisma.exportJob.findMany({
        where: {
          expiresAt: { lt: now },
          fileUrl: { not: null },
          // Round 37C: only completed/expired jobs own a file; never
          // flip a PENDING/RUNNING/FAILED row to EXPIRED here.
          status: { in: ['COMPLETED', 'EXPIRED'] },
          ...(after
            ? {
                OR: [
                  { expiresAt: { gt: after.expiresAt } },
                  { expiresAt: after.expiresAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        select: { id: true, fileUrl: true, expiresAt: true },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        take,
      });
      if (expired.length === 0) break;
      scanned += expired.length;

      const purgedIds: string[] = [];
      let examined = 0;
      for (let i = 0; i < expired.length; i += CONCURRENCY) {
        if (purged + purgedIds.length >= EXPORT_PURGE_BATCH_SIZE) break;
        if (startedChunks > 0 && Date.now() - startedAtMs >= budgetMs) {
          deadlineHit = true;
          break;
        }
        startedChunks += 1;
        // Never start more deletes than the remaining purge cap:
        // a full chunk landing at 495 purged would overshoot it.
        // Failed rows consume no cap, so later chunks re-fill.
        const allowance =
          EXPORT_PURGE_BATCH_SIZE - purged - purgedIds.length;
        const chunk = expired.slice(i, i + Math.min(CONCURRENCY, allowance));
        examined += chunk.length;
        const results = await Promise.all(
          chunk.map(async (job) => {
            if (!job.fileUrl) return job.id;
            try {
              await this.storage.delete(job.fileUrl);
              return job.id;
            } catch (err) {
              // Round 15: only jobs whose file actually deleted are
              // flipped / have fileUrl nulled. Previously a failed
              // delete still nulled the pointer, so the PII file
              // was orphaned and no later tick could retry it.
              fileDeleteFailed += 1;
              this.logger.warn(
                `Export purge: could not delete file for ${job.id} (will retry next tick): ${err instanceof Error ? err.message : String(err)}`,
              );
              return null;
            }
          }),
        );
        for (const id of results) if (id) purgedIds.push(id);
        // Allowance may have shrunk the chunk below CONCURRENCY;
        // re-examine the unstarted remainder next iteration.
        i -= CONCURRENCY - chunk.length;
      }
      if (purgedIds.length > 0) {
        await this.prisma.exportJob.updateMany({
          where: {
            id: { in: purgedIds },
            status: { in: ['COMPLETED', 'EXPIRED'] },
            expiresAt: { lt: now },
            fileUrl: { not: null },
          },
          data: { status: 'EXPIRED', fileUrl: null },
        });
        purged += purgedIds.length;
      }
      // A short page fully examined means the pool is exhausted;
      // stopping at a cap short of that may leave backlog.
      const exhausted = expired.length < take && examined === expired.length;
      if (
        purged >= EXPORT_PURGE_BATCH_SIZE ||
        scanned >= EXPORT_PURGE_SCAN_CAP
      ) {
        capped = !exhausted;
        break;
      }
      if (deadlineHit || expired.length < take) break;
      const last = expired[expired.length - 1]!;
      // expiresAt is non-null under the lt filter; without it there
      // is no safe keyset position, so stop rather than re-scan.
      if (!last.expiresAt) break;
      after = { expiresAt: last.expiresAt, id: last.id };
    }
    if (capped && scanned >= EXPORT_PURGE_SCAN_CAP) {
      // Scan cap bound the tick: newer expired exports may still be
      // starved behind poison rows (50C residual). Surface it —
      // those rows need operator/storage repair.
      this.logger.warn({
        event: 'exports.purge_scan_cap',
        scanned,
        purged,
        fileDeleteFailed,
      });
    } else if (deadlineHit) {
      this.logger.warn({
        event: 'exports.purge_deadline',
        scanned,
        purged,
        fileDeleteFailed,
        budgetMs,
      });
    }
    return purged;
  }

  /** Supported filter keys per type (round 19A: shared by create/fetch). */
  private static readonly FILTER_KEYS: Record<ExportType, string[]> = {
    orders: ['status', 'paymentStatus', 'type'],
    reservations: ['status', 'source'],
    customers: ['consentEmail', 'consentSms', 'tag'],
    'gift-cards': ['status'],
    payments: ['purpose', 'status', 'provider'],
    enquiries: ['type', 'status'],
    reviews: ['status', 'source', 'rating'],
  };

  /**
   * Round 19A: validate filters BEFORE the ExportJob row is created.
   * Previously an unknown key (e.g. `from`, which also overrode the
   * stored range in filters JSON) or an oversized tag value was only
   * rejected inside fetchRows, after a RUNNING job row carrying the
   * unvalidated filters had been persisted.
   */
  private assertExportFilters(
    type: ExportType,
    filters: Record<string, unknown>,
  ): void {
    const allowed = ExportsService.FILTER_KEYS[type];
    for (const [key, value] of Object.entries(filters)) {
      if (!allowed.includes(key)) {
        throw validationError(
          `filters.${key} is not supported for ${type} exports. Supported: ${allowed.join(', ')}.`,
          `filters.${key}`,
        );
      }
      if (typeof value === 'string' && value.length > 200) {
        throw validationError(
          `filters.${key} must be at most 200 characters.`,
          `filters.${key}`,
        );
      }
    }
  }

  private async fetchRows(
    type: ExportType,
    from: Date,
    to: Date,
    filters: Record<string, unknown> = {},
  ): Promise<{ headers: string[]; rows: unknown[][]; truncated: boolean }> {
    // Every branch selects only the exported columns (round-3 perf):
    // full rows dragged JSON/text blobs (deliveryAddress, estimate,
    // providerMeta, message, ...) for up to 5,001 rows into memory.
    const take = MAX_EXPORT_ROWS + 1; // +1 detects truncation
    const finish = (headers: string[], rows: unknown[][]) => ({
      headers,
      rows: rows.slice(0, MAX_EXPORT_ROWS),
      truncated: rows.length > MAX_EXPORT_ROWS,
    });
    const str = (key: string): string | undefined => {
      const v = filters[key];
      if (v === undefined) return undefined;
      if (typeof v !== 'string') throw validationError(`filters.${key} must be a string.`, `filters.${key}`);
      return v;
    };
    this.assertExportFilters(type, filters);
    switch (type) {
      case 'orders': {
        const orders = await this.prisma.order.findMany({
          where: {
            placedAt: { gte: from, lt: to },
            ...(str('status') ? { status: assertEnumFilter(str('status')!, ['NEW','ACCEPTED','PREPARING','READY','OUT_FOR_DELIVERY','DELIVERED','COLLECTED','CANCELLED'], 'filters.status') } : {}),
            ...(str('paymentStatus') ? { paymentStatus: assertEnumFilter(str('paymentStatus')!, ['UNPAID','PENDING','PAID','PAY_AT_PICKUP','DEPOSIT_HELD','DEPOSIT_FORFEITED','REFUNDED','PARTIALLY_REFUNDED','FAILED'], 'filters.paymentStatus') } : {}),
            ...(str('type') ? { type: assertEnumFilter(str('type')!, ['PICKUP','DELIVERY'], 'filters.type') } : {}),
          },
          orderBy: { placedAt: 'desc' }, take,
          select: {
            code: true, placedAt: true, type: true, status: true,
            guestName: true, guestPhone: true, guestEmail: true,
            subtotalCents: true, discountCents: true, taxCents: true,
            deliveryFeeCents: true, tipCents: true, giftCardAppliedCents: true,
            pointsValueCents: true, totalCents: true, paymentStatus: true,
          },
        });
        return finish(
          ['code', 'placedAt', 'type', 'status', 'guestName', 'guestPhone', 'guestEmail',
            'subtotalCents', 'discountCents', 'taxCents', 'deliveryFeeCents', 'tipCents',
            'giftCardAppliedCents', 'pointsValueCents', 'totalCents', 'paymentStatus'],
          orders.map((o) => [
            o.code, o.placedAt.toISOString(), o.type, o.status, o.guestName, o.guestPhone,
            o.guestEmail, o.subtotalCents, o.discountCents, o.taxCents, o.deliveryFeeCents,
            o.tipCents, o.giftCardAppliedCents, o.pointsValueCents, o.totalCents, o.paymentStatus,
          ]),
        );
      }
      case 'reservations': {
        const rows = await this.prisma.reservation.findMany({
          where: {
            startsAt: { gte: from, lt: to },
            ...(str('status') ? { status: assertEnumFilter(str('status')!, ['PENDING','CONFIRMED','SEATED','COMPLETED','CANCELLED','NO_SHOW'], 'filters.status') } : {}),
            ...(str('source') ? { source: assertEnumFilter(str('source')!, ['DIRECT_WEB','PHONE','WALK_IN','ADMIN','GOOGLE'], 'filters.source') } : {}),
          },
          orderBy: { startsAt: 'desc' }, take,
          select: {
            code: true, startsAt: true, guestName: true, guestPhone: true,
            guestEmail: true, partySize: true, status: true, source: true,
            occasion: true, depositRequiredCents: true, depositStatus: true,
          },
        });
        return finish(
          ['code', 'startsAt', 'guestName', 'guestPhone', 'guestEmail', 'partySize',
            'status', 'source', 'occasion', 'depositRequiredCents', 'depositStatus'],
          rows.map((r) => [
            r.code, r.startsAt.toISOString(), r.guestName, r.guestPhone, r.guestEmail,
            r.partySize, r.status, r.source, r.occasion, r.depositRequiredCents, r.depositStatus,
          ]),
        );
      }
      case 'customers': {
        const boolFilter = (key: string) => {
          const v = filters[key];
          if (v === undefined) return undefined;
          if (typeof v !== 'boolean') throw validationError(`filters.${key} must be true or false.`, `filters.${key}`);
          return v;
        };
        const rows = await this.prisma.user.findMany({
          where: {
            role: 'CUSTOMER', deletedAt: null,
            createdAt: { gte: from, lt: to },
            ...((boolFilter('consentEmail') !== undefined
              || boolFilter('consentSms') !== undefined || str('tag'))
              ? {
                  profile: {
                    ...(boolFilter('consentEmail') !== undefined
                      ? { consentEmail: boolFilter('consentEmail') } : {}),
                    ...(boolFilter('consentSms') !== undefined
                      ? { consentSms: boolFilter('consentSms') } : {}),
                    ...(str('tag') ? { tags: { has: str('tag') } } : {}),
                  },
                }
              : {}),
          },
          orderBy: { createdAt: 'desc' }, take,
          select: {
            id: true, firstName: true, lastName: true, email: true,
            phone: true, createdAt: true,
            profile: {
              select: {
                visitCount: true, lifetimeSpendCents: true,
                consentSms: true, consentEmail: true, tags: true,
              },
            },
            loyaltyAccount: { select: { pointsBalance: true, tier: true } },
          },
        });
        return finish(
          ['id', 'firstName', 'lastName', 'email', 'phone', 'createdAt',
            'visitCount', 'lifetimeSpendCents', 'loyaltyPoints', 'loyaltyTier',
            'consentSms', 'consentEmail', 'tags'],
          rows.map((u) => [
            u.id, u.firstName, u.lastName, u.email, u.phone, u.createdAt.toISOString(),
            u.profile?.visitCount ?? 0, u.profile?.lifetimeSpendCents ?? 0,
            u.loyaltyAccount?.pointsBalance ?? 0, u.loyaltyAccount?.tier ?? '',
            // Segment export honours consent flags; they travel with the row.
            u.profile?.consentSms ?? false, u.profile?.consentEmail ?? false,
            (u.profile?.tags ?? []).join(';'),
          ]),
        );
      }
      case 'gift-cards': {
        const rows = await this.prisma.giftCard.findMany({
          where: {
            createdAt: { gte: from, lt: to },
            ...(str('status') ? { status: assertEnumFilter(str('status')!, ['ACTIVE','PARTIALLY_REDEEMED','FULLY_REDEEMED','DISABLED'], 'filters.status') } : {}),
          },
          orderBy: { createdAt: 'desc' }, take,
          select: {
            code: true, codeLast4: true, status: true,
            initialAmountCents: true, balanceCents: true,
            recipientEmail: true, buyerEmail: true, isCorporate: true,
            expiresAt: true, createdAt: true,
          },
        });
        return finish(
          ['reference', 'codeLast4', 'status', 'initialAmountCents', 'balanceCents',
            'recipientEmail', 'buyerEmail', 'isCorporate', 'expiresAt', 'createdAt'],
          rows.map((g) => [
            g.code, g.codeLast4, g.status, g.initialAmountCents, g.balanceCents,
            g.recipientEmail, g.buyerEmail, g.isCorporate,
            g.expiresAt?.toISOString() ?? 'never', g.createdAt.toISOString(),
          ]),
        );
      }
      case 'payments': {
        const rows = await this.prisma.payment.findMany({
          where: {
            createdAt: { gte: from, lt: to },
            ...(str('purpose') ? { purpose: assertEnumFilter(str('purpose')!, ['ORDER','RESERVATION_DEPOSIT','GIFT_CARD_PURCHASE','EVENT_TICKET','ENQUIRY_DEPOSIT'], 'filters.purpose') } : {}),
            ...(str('status') ? { status: assertEnumFilter(str('status')!, ['UNPAID','PENDING','PAID','PAY_AT_PICKUP','DEPOSIT_HELD','DEPOSIT_FORFEITED','REFUNDED','PARTIALLY_REFUNDED','FAILED'], 'filters.status') } : {}),
            ...(str('provider') ? { provider: assertEnumFilter(str('provider')!, ['STRIPE','CASH','CARD_AT_COUNTER','GIFT_CARD','LOYALTY_POINTS','STUB_DEMO'], 'filters.provider') } : {}),
          },
          orderBy: { createdAt: 'desc' }, take,
          select: {
            id: true, createdAt: true, purpose: true, provider: true,
            status: true, amountCents: true, currency: true, providerRef: true,
          },
        });
        return finish(
          ['id', 'createdAt', 'purpose', 'provider', 'status', 'amountCents', 'currency', 'providerRef'],
          rows.map((p) => [
            p.id, p.createdAt.toISOString(), p.purpose, p.provider, p.status,
            p.amountCents, p.currency, p.providerRef,
          ]),
        );
      }
      case 'enquiries': {
        const rows = await this.prisma.enquiry.findMany({
          where: {
            createdAt: { gte: from, lt: to },
            ...(str('type') ? { type: assertEnumFilter(str('type')!, ['PRIVATE_DINING','CATERING','EVENT_HOSTING','CORPORATE_GIFT','MEDIA_PRESS','CONTACT'], 'filters.type') } : {}),
            ...(str('status') ? { status: assertEnumFilter(str('status')!, ['NEW','CONTACTED','QUOTED','BOOKED','LOST','SPAM','ARCHIVED'], 'filters.status') } : {}),
          },
          orderBy: { createdAt: 'desc' }, take,
          select: {
            code: true, type: true, status: true, guestName: true,
            guestEmail: true, guestPhone: true, eventDate: true,
            guests: true, quoteTotalCents: true, depositDueCents: true,
            createdAt: true,
          },
        });
        return finish(
          ['code', 'type', 'status', 'guestName', 'guestEmail', 'guestPhone',
            'eventDate', 'guests', 'quoteTotalCents', 'depositDueCents', 'createdAt'],
          rows.map((e) => [
            e.code, e.type, e.status, e.guestName, e.guestEmail, e.guestPhone,
            e.eventDate?.toISOString() ?? '', e.guests, e.quoteTotalCents,
            e.depositDueCents, e.createdAt.toISOString(),
          ]),
        );
      }
      case 'reviews': {
        const ratingRaw = filters.rating;
        if (ratingRaw !== undefined && (!Number.isInteger(ratingRaw) || (ratingRaw as number) < 1 || (ratingRaw as number) > 5)) {
          throw validationError('filters.rating must be an integer 1-5.', 'filters.rating');
        }
        const rows = await this.prisma.review.findMany({
          where: {
            createdAt: { gte: from, lt: to }, deletedAt: null,
            ...(str('status') ? { status: assertEnumFilter(str('status')!, ['PENDING','PUBLISHED','FLAGGED','HIDDEN','REJECTED'], 'filters.status') } : {}),
            ...(str('source') ? { source: assertEnumFilter(str('source')!, ['DIRECT_BOOKING','GOOGLE','TRIPADVISOR','OTHER'], 'filters.source') } : {}),
            ...(ratingRaw !== undefined ? { rating: ratingRaw as number } : {}),
          },
          orderBy: { createdAt: 'desc' }, take,
          select: {
            id: true, authorName: true, rating: true, status: true,
            source: true, isVerified: true, isPinned: true, title: true,
            body: true, createdAt: true,
          },
        });
        return finish(
          ['id', 'authorName', 'rating', 'status', 'source', 'isVerified',
            'isPinned', 'title', 'body', 'createdAt'],
          rows.map((r) => [
            r.id, r.authorName, r.rating, r.status, r.source, r.isVerified,
            r.isPinned, r.title, r.body, r.createdAt.toISOString(),
          ]),
        );
      }
      default:
        throw validationError(`Unknown export type "${type}".`, 'type');
    }
  }

  /** Bounded synchronous generation: ExportJob record + file + expiry. */
  async create(dto: CreateExportDto, actor: ExportActor) {
    if (!(EXPORT_TYPES as readonly string[]).includes(dto.type)) {
      throw validationError(
        `Unknown export type "${dto.type}". Use: ${EXPORT_TYPES.join(', ')}.`,
        'type',
      );
    }
    const requiredPermission = EXPORT_TYPE_PERMISSIONS[dto.type];
    if (!actor.permissions.includes(requiredPermission)) {
      throw AppError.forbidden(
        `Exporting ${dto.type} requires the ${requiredPermission} permission.`,
      );
    }
    const format = dto.format ?? 'CSV';
    if (!['CSV', 'PDF'].includes(format)) {
      throw validationError('format must be CSV or PDF.', 'format');
    }
    this.assertExportFilters(dto.type, dto.filters ?? {});
    const range = resolveRange({
      preset: dto.range ?? (dto.from || dto.to ? 'custom' : '30d'),
      from: dto.from, to: dto.to,
    });
    // Round 56C: PII-bearing generation runs under the
    // export/anonymize advisory lock (see EXPORT_ANONYMIZE_LOCK_KEY)
    // so it can never straddle an anonymize commit with pre-scrub
    // rows. The lock transaction holds one pooled connection for
    // the generation (fetch + build + put + finalize on other
    // connections); generation is bounded (5,000 rows, throttled
    // creation), and the timeout covers lock wait + generation.
    // Residual: a generation outliving the 120s lock transaction
    // loses the lock while it finishes (bounded generation makes
    // this unrealistic; the finalize CAS still fences an
    // invalidation that lands in that window).
    if ((PII_EXPORT_TYPES as readonly string[]).includes(dto.type)) {
      return this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${EXPORT_ANONYMIZE_LOCK_KEY})`;
          return this.generateExport(dto, actor, format, range);
        },
        { timeout: 120_000, maxWait: 30_000 },
      );
    }
    return this.generateExport(dto, actor, format, range);
  }

  /** ExportJob record + file + expiry (see create for locking). */
  private async generateExport(
    dto: CreateExportDto,
    actor: ExportActor,
    format: ExportFormat,
    range: { from: Date; to: Date },
  ) {
    const actorId = actor.id;
    const job = await this.prisma.exportJob.create({
      data: {
        requestedById: actorId,
        type: dto.type,
        format,
        status: 'RUNNING',
        filters: {
          from: range.from.toISOString(), toExclusive: range.to.toISOString(),
          ...(dto.filters ?? {}),
        } as Prisma.InputJsonValue,
      },
    });
    let storedKey: string | null = null;
    try {
      const { headers, rows, truncated } = await this.fetchRows(dto.type, range.from, range.to, dto.filters ?? {});
      const extension = format === 'CSV' ? 'csv' : 'pdf';
      const key = `exports/${job.id}.${extension}`;
      const content = format === 'CSV'
        ? Buffer.from(buildCsv(headers, rows), 'utf8')
        : buildPdf(`${restaurantName()} — ${dto.type} export`, headers, rows);
      const stored = await this.storage.put(key, content);
      storedKey = stored.key;
      const completed = await this.prisma.$transaction(async (tx) => {
        // Round 56C: CAS on RUNNING. Anonymize invalidates
        // RUNNING PII exports (status -> EXPIRED) in its core
        // transaction; the previous unconditional update
        // resurrected such a job to COMPLETED with a fresh 7-day
        // expiry and a file holding pre-scrub rows. On CAS miss
        // the throw rolls back the audit row and the catch below
        // deletes the stored file. (The advisory lock in create()
        // already serialises the common case; this CAS is the
        // fence for any path that invalidates without the lock,
        // e.g. a stale-RUNNING cleanup flip mid-generation.)
        const flipped = await tx.exportJob.updateMany({
          where: { id: job.id, status: 'RUNNING' },
          data: {
            status: 'COMPLETED',
            fileUrl: stored.key,
            rowCount: rows.length,
            completedAt: new Date(),
            expiresAt: new Date(Date.now() + EXPORT_EXPIRY_DAYS * 24 * 3600 * 1000),
          },
        });
        if (flipped.count !== 1) {
          throw AppError.conflict(
            'This export was invalidated while it was generating. Create a new export.',
          );
        }
        const done = await tx.exportJob.findUnique({ where: { id: job.id } });
        if (!done) throw AppError.notFound('Export');
        await writeAudit(tx, {
          actorId, action: 'export.create', entityType: 'ExportJob', entityId: job.id,
          after: { type: dto.type, format, rowCount: rows.length, truncated },
        });
        return done;
      });
      return {
        ...presentJob(completed),
        downloadPath: `/api/v1/admin/exports/${job.id}/download`,
        truncatedAtRowLimit: truncated,
        truncationNotice: truncated
          ? `Export truncated to the newest ${MAX_EXPORT_ROWS} rows. Narrow the date range or filters for the rest.`
          : null,
        rowOrder: 'newest first',
      };
    } catch (err) {
      // Round 12: if the file landed but the DB finalize failed, delete
      // the orphan — it holds guest PII and no ExportJob row references
      // it, so the expiry purge would never reclaim it. The FAILED
      // bookkeeping update is best-effort: if the DB is the thing that
      // is down, it must not mask the original error.
      // Round 48C: neither best-effort step is silent any more (mirror
      // media round 47B). Note the shape differs from media/careers:
      // the ExportJob row is created first (RUNNING), but fileUrl is
      // only written by the finalize transaction, so a failed rollback
      // delete still orphans the PII file with no DB pointer — log the
      // job id + storage key (already logged by StorageService.put;
      // never file contents) for manual removal. A failed FAILED
      // update likewise leaves the job RUNNING forever with no trace.
      if (storedKey) {
        const orphanKey = storedKey;
        await this.storage.delete(orphanKey).catch((deleteErr: unknown) => {
          this.logger.error({
            event: 'exports.create_rollback_delete_failed',
            exportJobId: job.id,
            storageKey: orphanKey,
            error:
              deleteErr instanceof Error
                ? deleteErr.message
                : String(deleteErr),
          });
        });
      }
      // Round 56C: CAS on RUNNING here too — an invalidated job
      // (EXPIRED by anonymize) must not be overwritten to FAILED,
      // which would lose the invalidation state (and, with a
      // fileUrl present, the purge eligibility that rides it).
      await this.prisma.exportJob.updateMany({
        where: { id: job.id, status: 'RUNNING' },
        data: {
          status: 'FAILED',
          error: err instanceof Error ? err.message : String(err),
        },
      }).catch((updateErr: unknown) => {
        this.logger.error({
          event: 'exports.create_failed_status_update_failed',
          exportJobId: job.id,
          storageKey: storedKey,
          error:
            updateErr instanceof Error ? updateErr.message : String(updateErr),
        });
      });
      throw err;
    }
  }

  async list(q: ExportQueryDto, actor: ExportActor) {
    const type = assertEnumFilter(q.type, EXPORT_TYPES, 'type');
    const status = assertEnumFilter(
      q.status, ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'EXPIRED'], 'status',
    );
    // Round 19A: list re-checks the per-type permission exactly like
    // detail/download (round 11). Previously an owner-role account
    // without e.g. customers.export still listed every customers job
    // (row counts, filters, requester, error) even though opening one
    // was forbidden, and a revoked permission kept listing its jobs.
    const allowedTypes = EXPORT_TYPES.filter((t) =>
      actor.permissions.includes(EXPORT_TYPE_PERMISSIONS[t]),
    );
    const where: Prisma.ExportJobWhereInput = {
      // Non-owners only ever see their own export jobs.
      ...(isOwnerRole(actor) ? {} : { requestedById: actor.id }),
      type: type
        ? (allowedTypes.includes(type) ? type : { in: [] })
        : { in: allowedTypes },
      ...(status ? { status } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.exportJob.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'status']),
        skip: q.skip, take: q.take,
      }),
      this.prisma.exportJob.count({ where }),
    ]);
    return paginate(items.map(presentJob), total, q.page, q.limit);
  }

  async detail(id: string, actor: ExportActor) {
    const job = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!job) throw AppError.notFound('Export');
    assertCanAccessJob(job, actor);
    return presentJob(job);
  }

  async download(id: string, actor: ExportActor): Promise<StreamableFile> {
    const actorId = actor.id;
    const job = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!job) throw AppError.notFound('Export');
    assertCanAccessJob(job, actor);
    if (job.status === 'EXPIRED' || (job.expiresAt && job.expiresAt <= new Date())) {
      // Lazy purge so an expired PII file does not linger until the job tick.
      if (job.fileUrl) {
        // Round 15: keep fileUrl when the delete fails so the purge
        // job can retry; nulling it here orphaned the PII file.
        // Round 48C: the failure was silent — the pointer survives
        // (so this was retryable, not orphaned), but log it like the
        // purge path so a persistently failing delete is visible.
        const expiredKey = job.fileUrl;
        const deleted = await this.storage
          .delete(expiredKey)
          .then(() => true)
          .catch((deleteErr: unknown) => {
            this.logger.warn({
              event: 'exports.expired_file_delete_failed',
              exportJobId: job.id,
              storageKey: expiredKey,
              error:
                deleteErr instanceof Error
                  ? deleteErr.message
                  : String(deleteErr),
            });
            return false;
          });
        await this.prisma.exportJob.updateMany({
          where: { id },
          data: deleted
            ? { status: 'EXPIRED', fileUrl: null }
            : { status: 'EXPIRED' },
        });
      }
      throw AppError.conflict('This export has expired. Create a new export.');
    }
    if (job.status !== 'COMPLETED' || !job.fileUrl) {
      throw AppError.conflict(`Export is ${job.status.toLowerCase()} and cannot be downloaded yet.`);
    }
    const buffer = await this.storage.get(job.fileUrl);
    // Round 56C: re-check the row after fetching the bytes. An
    // anonymize (or expiry flip) committing while storage.get was
    // in flight invalidates the job; serving the already-read
    // buffer would hand out pre-scrub PII after anonymize
    // completed. Residual, bounded like the round-39C in-flight
    // send: invalidation committing after this re-check but
    // before the client receives the bytes cannot be recalled.
    const current = await this.prisma.exportJob.findUnique({
      where: { id },
      select: { status: true, fileUrl: true, expiresAt: true },
    });
    if (
      !current || current.status !== 'COMPLETED' ||
      current.fileUrl !== job.fileUrl ||
      (current.expiresAt && current.expiresAt <= new Date())
    ) {
      throw AppError.conflict(
        'This export is no longer available. Create a new export.',
      );
    }
    await writeAudit(this.prisma, {
      actorId, action: 'export.download', entityType: 'ExportJob', entityId: id,
      after: { type: job.type, format: job.format, rowCount: job.rowCount },
    });
    const extension = job.format === 'CSV' ? 'csv' : 'pdf';
    // Round 19A: a legacy/manually-edited job row must not split the
    // Content-Disposition header via quotes/CRLF in type or id.
    const safePart = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, '-');
    const filename =
      `${safePart(brandSlug())}-${safePart(job.type)}-${safePart(job.id)}.${extension}`;
    return new StreamableFile(buffer, {
      type: job.format === 'CSV' ? 'text/csv' : 'application/pdf',
      disposition:
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    });
  }
}

@ApiTags('admin-exports')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/exports')
export class ExportsController {
  constructor(private readonly service: ExportsService) {}

  @ApiCreatedTypedEnvelopeResponse(CreateExportResponseDto)
  @Post()
  // Synchronous generation of up to 5,000 rows + a stored file per
  // call: bound creation well below the global default (round 19A).
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('reports.export')
  @ApiOperation({ summary: 'Create a bounded CSV/PDF export (audited, expires in 7 days)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createExportSchema)) dto: CreateExportDto) {
    return this.service.create(dto, user);
  }

  @ApiOkTypedEnvelopeResponse(ExportListResponseDto)
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'List my export jobs' })
  @RequirePermissions('reports.export')
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'orders' })
  @ApiQuery({ name: 'type', required: false, example: 'orders' })
  @ApiQuery({ name: 'status', required: false, example: 'COMPLETED' })
  list(@CurrentUser() user: AuthenticatedUser, @Query(new ZodValidationPipe(exportQuerySchema)) q: ExportQueryDto) {
    return this.service.list(q, user);
  }

  @ApiOkTypedEnvelopeResponse(ExportJobDto)
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Export job detail' })
  @RequirePermissions('reports.export')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.detail(id, user);
  }

  @ApiFileDownloadResponse()
  @Get(':id/download')
  @ApiOperation({ summary: 'Download a finished export file (no-store)' })
  @RequirePermissions('reports.export')
  @Header('Cache-Control', 'private, no-store')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  download(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.download(id, user);
  }
}

@Module({
  controllers: [ExportsController],
  providers: [ExportsService],
  exports: [ExportsService],
})
export class ExportsModule {}
