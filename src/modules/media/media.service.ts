/**
 * Media service — admins upload, list and delete images/files safely, and
 * public files are served from here.
 */
import {
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { JobsService } from '../../common/jobs/jobs.service';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort, type ListQueryDto } from '../../common/dto/list-query.dto';
import { assertAllowedUpload } from '../../common/utils/security.util';
import type { Env } from '../../config/env.schema';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from '../../integrations/storage/storage.service';
import { writeAudit } from '../audit-logs/shared.util';

/** Minimal shape of a multer memory-storage file (no @types/multer dep). */
export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export const ALLOWED_UPLOAD_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
] as const;

/**
 * Strip embedded metadata without new dependencies (audit: EXIF/GPS in
 * uploaded photos). JPEG: drop APP1 (EXIF/XMP), APP2 (ICC), APP12 and COM
 * segments. PNG: drop eXIf/tEXt/iTXt/zTXt chunks. WebP: drop EXIF/XMP
 * chunks and fix the RIFF size. Other formats pass through unchanged.
 */
export function stripImageMetadata(buffer: Buffer, mimeType: string): Buffer {
  try {
    if (mimeType === 'image/jpeg') return stripJpeg(buffer);
    if (mimeType === 'image/png') return stripPng(buffer);
    if (mimeType === 'image/webp') return stripWebp(buffer);
    if (mimeType === 'image/gif') return stripGif(buffer);
  } catch {
    return buffer; // never corrupt an upload over metadata stripping
  }
  return buffer;
}

function stripJpeg(buffer: Buffer): Buffer {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return buffer;
  const parts: Buffer[] = [buffer.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1]!;
    if (marker === 0xff) { offset += 1; continue; } // fill byte
    if (marker === 0xda) { // SOS: rest is image data
      parts.push(buffer.subarray(offset));
      return Buffer.concat(parts);
    }
    // Standalone markers carry no length (TEM, RST0-7, SOI, EOI): without
    // this, a crafted RST before APP1 aborted stripping and kept EXIF.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      parts.push(buffer.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > buffer.length) break;
    // APP1 EXIF/XMP, APP2 ICC, APP12, APP13 Photoshop IRB, COM.
    const drop = [0xe1, 0xe2, 0xec, 0xed, 0xfe].includes(marker);
    if (!drop) parts.push(buffer.subarray(offset, offset + 2 + length));
    offset += 2 + length;
  }
  parts.push(buffer.subarray(offset));
  return Buffer.concat(parts);
}

function stripPng(buffer: Buffer): Buffer {
  const signature = buffer.subarray(0, 8);
  const parts: Buffer[] = [signature];
  let offset = 8;
  const dropTypes = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > buffer.length) break;
    if (!dropTypes.has(type)) parts.push(buffer.subarray(offset, chunkEnd));
    offset = chunkEnd;
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}

function stripWebp(buffer: Buffer): Buffer {
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF') return buffer;
  const parts: Buffer[] = [buffer.subarray(0, 12)];
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const length = buffer.readUInt32LE(offset + 4);
    const chunkEnd = offset + 8 + length + (length % 2);
    if (chunkEnd > buffer.length) break;
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = Buffer.from(buffer.subarray(offset, chunkEnd));
      // VP8X feature flags: clear EXIF (0x08) / XMP (0x04) bits so the
      // header does not claim chunks that were just removed.
      if (type === 'VP8X' && chunk.length > 8) chunk[8] = chunk[8]! & ~0x0c;
      parts.push(chunk);
    }
    offset = chunkEnd;
  }
  const out = Buffer.concat(parts);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}

/**
 * GIF: drop comment (0xFE), plain-text (0x01) and application (0xFF)
 * extensions — free-text/metadata carriers. Graphic-control extensions
 * (animation timing/transparency) are kept. Malformed input is returned
 * unchanged by the caller's try/catch.
 */
function stripGif(buffer: Buffer): Buffer {
  if (buffer.length < 13 || buffer.subarray(0, 4).toString('ascii') !== 'GIF8') return buffer;
  const packed = buffer[10]!;
  let offset = 13;
  if (packed & 0x80) offset += 3 * 2 ** ((packed & 0x07) + 1); // global colour table
  const parts: Buffer[] = [buffer.subarray(0, offset)];
  const subBlocksEnd = (start: number): number => {
    let i = start;
    while (i < buffer.length) {
      const size = buffer[i]!;
      i += 1;
      if (size === 0) return i;
      i += size;
    }
    throw new Error('truncated gif');
  };
  while (offset < buffer.length) {
    const introducer = buffer[offset]!;
    if (introducer === 0x3b) { // trailer
      parts.push(buffer.subarray(offset, offset + 1));
      break;
    }
    if (introducer === 0x21) { // extension: label + sub-blocks
      const label = buffer[offset + 1]!;
      const end = subBlocksEnd(offset + 2);
      if (label === 0xf9) parts.push(buffer.subarray(offset, end)); // graphic control only
      offset = end;
      continue;
    }
    if (introducer === 0x2c) { // image descriptor + optional LCT + LZW data
      const imgPacked = buffer[offset + 9]!;
      let dataStart = offset + 10;
      if (imgPacked & 0x80) dataStart += 3 * 2 ** ((imgPacked & 0x07) + 1);
      const end = subBlocksEnd(dataStart + 1); // +1: LZW minimum code size
      parts.push(buffer.subarray(offset, end));
      offset = end;
      continue;
    }
    throw new Error('malformed gif');
  }
  return Buffer.concat(parts);
}

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

/**
 * Round 17B: filename safe for a Content-Disposition header and for
 * storage/display. Strips quotes/backslashes (header structure), CR/LF
 * and other controls (header/log injection), and unicode bidi
 * overrides/isolates + directional marks (U+202A–202E, U+2066–2069,
 * U+200E/200F, U+FEFF) — a crafted name like "photo\u202Efdp.pdf"
 * otherwise renders with a spoofed extension in download UIs.
 * Ordinary unicode letters are kept; the controller adds the RFC 5987
 * encoding + ASCII fallback.
 */
export function safeDownloadFileName(fileName: string): string {
  const cleaned = fileName
    .replace(/["\\]/g, '')
    // eslint-disable-next-line no-control-regex -- intentional control-char stripping
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .slice(0, 200)
    .trim();
  return cleaned || 'file';
}

/** Private-asset marker: credit prefix (careers) or private:// URL. */
export function isPrivateAsset(asset: { credit?: string | null; url?: string | null }): boolean {
  return (
    (asset.credit?.trim().toLowerCase().startsWith('private:') ?? false) ||
    (asset.url?.startsWith('private://') ?? false)
  );
}

/**
 * Round 47B: grace window before a soft-deleted asset's file deletion
 * is retried and its row hard-deleted. 24h mirrors the careers
 * unclaimed-resume TTL (RESUME_ORPHAN_TTL_MS) — the shortest existing
 * file-purge precedent. The exports 7d window is a download window
 * for a file the requester still wants, which does not apply here:
 * soft-delete already stopped serving immediately (and the public
 * route's cache max-age is 1h), so the grace only needs to cover an
 * operator noticing a mistaken delete and restoring the row while
 * the file may still exist. Longer would keep privacy-anonymized
 * uploads' files on disk for no benefit.
 */
export const MEDIA_DELETED_ASSET_GRACE_MS = 24 * 60 * 60 * 1000;
/**
 * Per-tick purge cap, matching the careers/exports purge batch
 * size. Round 49C: this caps rows PURGED per tick (and is the
 * scan page size), not rows examined — see MEDIA_PURGE_SCAN_CAP.
 */
export const MEDIA_PURGE_BATCH_SIZE = 500;
/**
 * Round 49C poison-row fairness: max candidates examined per
 * tick across pages. The batch used to be the whole scan
 * window, so 500 permanently-failing oldest rows (traversal
 * publicId, S3 selected) filled every batch and starved newer
 * purgeable rows forever. The sweep now keyset-pages
 * oldest-first (deletedAt, id) past failed/skipped rows until
 * MEDIA_PURGE_BATCH_SIZE rows are purged, the pool is
 * exhausted, this scan cap is reached, or the deadline hits —
 * the notifications flush MAX_SCANNED pattern. Bound: rows are
 * tiny (id/publicId/deletedAt) and a failing delete is a local
 * fast-fail (traversal check, unwired-S3 503) or deadline-bound
 * on a sick filesystem, so 4 pages (2000 examined, up to 1500
 * poison rows skipped past while still purging 500) is cheap;
 * a storage-wide failure is bounded by this cap plus the
 * deadline, never an unbounded scan. Residual: more than ~1500
 * permanently-failing oldest rows still starve newer ones —
 * those rows need operator/storage repair, not a wider scan
 * every minute. The same starvation shape exists in the
 * careers/exports purges (out of scope this round; flagged).
 */
export const MEDIA_PURGE_SCAN_CAP = 2000;
/**
 * Stop starting new rows after this long (checked between rows, at
 * least one row always starts — the orders expire-unpaid pattern).
 * Local rm is fast, so the batch cap normally binds first; the
 * budget bounds a sick filesystem well inside the 5m job timeout.
 */
export const MEDIA_PURGE_BUDGET_MS = 60_000;

export interface MediaPurgeSummary {
  /** Eligible soft-deleted rows selected this tick (<= scan cap). */
  scanned: number;
  /** Rows hard-deleted after their file was confirmed gone. */
  purged: number;
  /** File delete failed; row + publicId pointer kept for next tick. */
  fileDeleteFailed: number;
  /** File gone but row delete failed; next tick retries (absent file). */
  rowDeleteFailed: number;
  /** Another live/in-grace row shares the storage key; file kept. */
  skippedSharedKey: number;
  /** Row changed under us (restored / already purged / key changed). */
  skippedChanged: number;
  deadlineHit: boolean;
  /**
   * Stopped at the purge or scan cap with backlog possibly
   * remaining for later ticks (round 49C; previously just
   * "batch was full").
   */
  capped: boolean;
}

@Injectable()
export class MediaService implements OnModuleInit {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly config: ConfigService<Env, true>,
    @Optional() private readonly jobs?: JobsService,
  ) {}

  // Round 37C pattern (careers/exports): re-init must not register
  // the sweep twice under a fresh closure.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    this.jobs?.register('media.purge-deleted-assets', async (now) => {
      const summary = await this.purgeDeletedAssets(now);
      if (summary.scanned > 0) {
        this.logger.log({
          event: 'media.purge_deleted_assets',
          ...summary,
        });
      }
    });
  }

  private publicUrl(id: string): string {
    return `/api/v1/public/media/${id}/file`;
  }

  private present<T extends { id: string; publicId?: string | null }>(
    asset: T,
  ): Omit<T, 'publicId'> & { publicUrl: string } {
    // publicId is the storage key — never expose it to API clients.
    const { publicId: _publicId, ...rest } = asset;
    return { ...rest, publicUrl: this.publicUrl(asset.id) };
  }

  /**
   * Upload one image/PDF. The real type is sniffed from magic bytes
   * (client Content-Type is never trusted), size is capped by
   * MAX_UPLOAD_MB (multer also caps at the interceptor), and the file
   * lands in StorageService local disk under media/YYYY/MM/<uuid>.<ext>.
   * UploadAsset.publicId holds the storage key; url is the public
   * serving route below. Image metadata (EXIF/GPS/XMP/text chunks) is
   * stripped before storage; no virus scan yet.
   */
  async upload(
    file: UploadedFile | undefined,
    meta: { altText?: string; credit?: string },
    actorId: string,
  ) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'A file is required. Send multipart form data with the file in the "file" field.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const maxBytes = this.config.get('MAX_UPLOAD_MB', { infer: true }) * 1024 * 1024;
    if (file.buffer.length > maxBytes) {
      throw new AppError(
        ErrorCodes.PAYLOAD_TOO_LARGE,
        `File is too large. Maximum is ${this.config.get('MAX_UPLOAD_MB', { infer: true })} MB.`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    // The 'private:' credit prefix is the private-asset marker (career
    // resumes); a public upload must not spoof/confuse it.
    if (meta.credit?.trim().toLowerCase().startsWith('private:')) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'credit must not start with "private:" (reserved marker).',
        HttpStatus.BAD_REQUEST,
        { field: 'credit' },
      );
    }
    const mimeType = assertAllowedUpload(file.buffer, ALLOWED_UPLOAD_MIMES);
    const cleanBuffer = stripImageMetadata(file.buffer, mimeType);
    const now = new Date();
    const key = `media/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${EXTENSION_BY_MIME[mimeType]}`;
    const stored = await this.storage.put(key, cleanBuffer);
    const id = randomUUID();
    try {
      const asset = await this.prisma.$transaction(async (tx) => {
        const created = await tx.uploadAsset.create({
          data: {
            id,
            url: this.publicUrl(id),
            publicId: stored.key,
            // Round 17B: never store control/bidi characters from the
            // client-supplied name (see safeDownloadFileName).
            fileName: safeDownloadFileName(file.originalname),
            mimeType,
            sizeBytes: stored.sizeBytes,
            altText: meta.altText ?? null,
            credit: meta.credit ?? null,
            uploadedById: actorId,
          },
        });
        await writeAudit(tx, {
          actorId, action: 'media.upload', entityType: 'UploadAsset',
          entityId: created.id,
          after: { fileName: created.fileName, mimeType, sizeBytes: created.sizeBytes },
        });
        return created;
      });
      return this.present(asset);
    } catch (err) {
      // Round 47B: the rollback delete was silent on failure, which
      // orphaned the file with NO pointer anywhere (the row create
      // is what just failed). Log the storage key — already logged
      // by StorageService.put on every store — so an operator can
      // remove the orphan manually; the original error still throws.
      await this.storage.delete(stored.key).catch((deleteErr: unknown) => {
        this.logger.error({
          event: 'media.upload_rollback_delete_failed',
          assetId: id,
          storageKey: stored.key,
          error:
            deleteErr instanceof Error ? deleteErr.message : String(deleteErr),
        });
      });
      throw err;
    }
  }

  async list(query: ListQueryDto) {
    const where: Prisma.UploadAssetWhereInput = {
      deletedAt: null,
      // Private assets (career resumes) are not media-library content:
      // content.read must not enumerate their ids/filenames. Round
      // 17B: exclude both private markers (credit prefix AND
      // private:// URL), matching isPrivateAsset.
      NOT: { credit: { startsWith: 'private:', mode: 'insensitive' as const } },
      AND: [{ NOT: { url: { startsWith: 'private://' } } }],
      ...(query.search
        ? {
            OR: [
              { fileName: { contains: query.search, mode: 'insensitive' as const } },
              { altText: { contains: query.search, mode: 'insensitive' as const } },
              { mimeType: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.uploadAsset.findMany({
        where,
        orderBy: parseSort(query.sort, ['fileName', 'mimeType', 'sizeBytes', 'createdAt'], {
          createdAt: 'desc',
        }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.uploadAsset.count({ where }),
    ]);
    return paginate(items.map((item) => this.present(item)), total, query.page, query.limit);
  }

  async delete(id: string, actorId: string) {
    const asset = await this.prisma.uploadAsset.findFirst({
      where: { id, deletedAt: null },
    });
    if (!asset || isPrivateAsset(asset)) throw AppError.notFound('Media asset');
    // DB first (soft-delete + audit in one tx): serving stops immediately
    // even if file removal then fails. The row keeps publicId, so the
    // round-47B sweep can retry the file delete after the grace window
    // and only then hard-delete the row.
    await this.prisma.$transaction(async (tx) => {
      // CAS on deletedAt: a concurrent delete/anonymize between the
      // read above and here must not be overwritten (that reset the
      // grace clock and double-audited); the loser gets a 404.
      const updated = await tx.uploadAsset.updateMany({
        where: { id, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (updated.count === 0) throw AppError.notFound('Media asset');
      await writeAudit(tx, {
        actorId, action: 'media.delete', entityType: 'UploadAsset',
        entityId: id,
        before: { fileName: asset.fileName, mimeType: asset.mimeType },
      });
    });
    let fileRemoved = true;
    if (asset.publicId) {
      // Round 47B: never remove a file another live (or in-grace)
      // row still points at — shared keys should not exist (upload
      // keys are uuids) but a manual/seeded duplicate must not break
      // the surviving asset. The sweep deletes the file once every
      // row sharing the key is soft-deleted past grace.
      const cutoff = new Date(Date.now() - MEDIA_DELETED_ASSET_GRACE_MS);
      const sibling = await this.prisma.uploadAsset.findFirst({
        where: {
          publicId: asset.publicId,
          id: { not: id },
          OR: [{ deletedAt: null }, { deletedAt: { gte: cutoff } }],
        },
        select: { id: true },
      });
      if (sibling) {
        fileRemoved = false;
        this.logger.warn({
          event: 'media.delete_shared_key_kept',
          assetId: id,
          siblingAssetId: sibling.id,
        });
      } else {
        fileRemoved = await this.storage.delete(asset.publicId)
          .then(() => true)
          .catch(() => false);
      }
    }
    return { deleted: true, id, fileRemoved };
  }

  /**
   * File-delete retry / orphan sweep (round 47B; the media-module
   * sweep the round-46C retention audit required before UploadAsset
   * rows may be hard-deleted).
   *
   * Scope is ONLY explicitly soft-deleted rows past the grace
   * window — admin delete (above), privacy anonymize (uploadedBy
   * assets + resume assets), careers anonymize marking. Live /
   * "unattached" rows are never touched: references are URL strings
   * copied into menu/content/theme fields (and possibly off-site),
   * so unattached is unprovable, while deletedAt records intent and
   * serving already stopped at soft-delete. Private resume assets
   * are included as a backstop; careers.purge-expired-resumes
   * normally removes them on the next tick, long before grace.
   *
   * Per row, mirroring careers/exports purge order: delete the file
   * first (local rm is force:true, so an already-absent file is
   * confirmed gone; the unwired S3 driver throws 503 before touching
   * anything), and hard-delete the row only after that succeeds.
   * Any failure keeps the row + publicId pointer and retries next
   * tick — there is no attempt column (no migration), so retry
   * cadence is the tick interval, exactly like the careers/exports
   * purges. A null publicId has no
   * storage pointer to delete (media.delete likewise reports
   * fileRemoved for it; careers purge hard-deletes such rows), so
   * the row alone is removed. Rows sharing a storage key with a
   * live/in-grace sibling are skipped until the sibling also
   * passes grace. Oldest-first; round 49C pages past
   * failed/skipped rows so poison rows cannot starve newer ones,
   * bounded by purge cap, scan cap and deadline (see
   * MEDIA_PURGE_SCAN_CAP).
   *
   * Note: UploadAsset has no index at all, so the selection
   * seq-scans until migration 0008 (owner decision, same bucket
   * as the cleanupExpired predicates in jobs.service). Round 55C:
   * the exact shapes are (deletedAt, id) for this keyset order —
   * the round-31C (deletedAt, createdAt) proposal would not serve
   * the id tiebreak — plus (publicId) for the shared-key sibling
   * lookup below and (credit, createdAt, id) for the careers
   * resume sweep.
   */
  async purgeDeletedAssets(
    now = new Date(),
    budgetMs = MEDIA_PURGE_BUDGET_MS,
  ): Promise<MediaPurgeSummary> {
    const cutoff = new Date(now.getTime() - MEDIA_DELETED_ASSET_GRACE_MS);
    const summary: MediaPurgeSummary = {
      scanned: 0,
      purged: 0,
      fileDeleteFailed: 0,
      rowDeleteFailed: 0,
      skippedSharedKey: 0,
      skippedChanged: 0,
      deadlineHit: false,
      capped: false,
    };
    const startedAtMs = Date.now();
    let started = 0;
    // Round 49C: keyset-page past failed/skipped rows until the
    // purge cap fills, the pool is exhausted, the scan cap is
    // reached, or the deadline hits (see MEDIA_PURGE_SCAN_CAP).
    // Keyset on (deletedAt, id), not a Prisma cursor: the cursor
    // row itself is hard-deleted by this sweep.
    let after: { deletedAt: Date; id: string } | undefined;
    while (
      summary.purged < MEDIA_PURGE_BATCH_SIZE &&
      summary.scanned < MEDIA_PURGE_SCAN_CAP &&
      !summary.deadlineHit
    ) {
      const take = Math.min(
        MEDIA_PURGE_BATCH_SIZE,
        MEDIA_PURGE_SCAN_CAP - summary.scanned,
      );
      const candidates = await this.prisma.uploadAsset.findMany({
        where: {
          deletedAt: { lt: cutoff },
          ...(after
            ? {
                OR: [
                  { deletedAt: { gt: after.deletedAt } },
                  { deletedAt: after.deletedAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        select: { id: true, publicId: true, deletedAt: true },
        orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
        take,
      });
      if (candidates.length === 0) break;
      summary.scanned += candidates.length;

      // Shared-key guard, resolved for the whole page in one query:
      // a key is blocked while any row pointing at it is live or
      // still inside its grace window. Candidate rows themselves are
      // past grace, so they never block each other.
      const keys = [
        ...new Set(
          candidates
            .map((c) => c.publicId)
            .filter((k): k is string => k !== null),
        ),
      ];
      const blockedKeys = new Set<string>();
      if (keys.length > 0) {
        const siblings = await this.prisma.uploadAsset.findMany({
          where: {
            publicId: { in: keys },
            OR: [{ deletedAt: null }, { deletedAt: { gte: cutoff } }],
          },
          select: { publicId: true },
        });
        for (const sibling of siblings) {
          if (sibling.publicId) blockedKeys.add(sibling.publicId);
        }
      }

      let examined = 0;
      for (const asset of candidates) {
        if (summary.purged >= MEDIA_PURGE_BATCH_SIZE) break;
        if (started > 0 && Date.now() - startedAtMs >= budgetMs) {
          summary.deadlineHit = true;
          break;
        }
        started += 1;
        examined += 1;
        if (asset.publicId && blockedKeys.has(asset.publicId)) {
          summary.skippedSharedKey += 1;
          continue;
        }
        if (asset.publicId) {
          try {
            await this.storage.delete(asset.publicId);
          } catch (err) {
            // Keep row + pointer; next tick retries (careers round 15).
            summary.fileDeleteFailed += 1;
            this.logger.warn(
              `Media purge: could not delete file for ${asset.id} (will retry next tick): ` +
                `${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
        }
        try {
          // Re-assert eligibility + pointer in the write: a row
          // restored, already purged by the careers sweep, or
          // repointed since selection is left alone (count 0).
          const removed = await this.prisma.uploadAsset.deleteMany({
            where: {
              id: asset.id,
              deletedAt: { lt: cutoff },
              publicId: asset.publicId,
            },
          });
          if (removed.count === 0) summary.skippedChanged += 1;
          else summary.purged += 1;
        } catch (err) {
          summary.rowDeleteFailed += 1;
          this.logger.warn(
            `Media purge: file gone but row delete failed for ${asset.id} (will retry next tick): ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      // A short page fully examined means the pool is exhausted;
      // stopping at a cap short of that may leave backlog.
      const exhausted =
        candidates.length < take && examined === candidates.length;
      if (
        summary.purged >= MEDIA_PURGE_BATCH_SIZE ||
        summary.scanned >= MEDIA_PURGE_SCAN_CAP
      ) {
        summary.capped = !exhausted;
        break;
      }
      if (summary.deadlineHit || candidates.length < take) break;
      const last = candidates[candidates.length - 1]!;
      // deletedAt is non-null under the lt filter; without it
      // there is no safe keyset position, so stop rather than
      // re-scan the same page.
      if (!last.deletedAt) break;
      after = { deletedAt: last.deletedAt, id: last.id };
    }
    return summary;
  }

  /** Bytes + metadata for the public serving route. */
  async getPublicFile(id: string): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    const asset = await this.prisma.uploadAsset.findFirst({
      where: { id, deletedAt: null },
    });
    // Private assets (e.g. career resumes) are never served publicly.
    if (!asset || !asset.publicId || isPrivateAsset(asset)) {
      throw AppError.notFound('Media asset');
    }
    const buffer = await this.storage.get(asset.publicId);
    return { buffer, mimeType: asset.mimeType, fileName: asset.fileName };
  }
}
