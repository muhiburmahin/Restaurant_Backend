import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { mkdir, open, readFile, rename, rm } from 'fs/promises';
import { dirname, join, resolve, sep } from 'path';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';

export interface StoredFile {
  key: string;
  url: string;
  sizeBytes: number;
}

/**
 * File storage abstraction. Local disk is the default and fully working;
 * S3-compatible storage is an optional interface point (STORAGE_DRIVER=s3)
 * that fails loudly until credentials + an S3 client are wired — it never
 * silently drops files.
 *
 * Failure behaviour (round 12): writes are atomic — bytes go to a unique
 * temp file in the target directory, are fsynced, then renamed over the
 * final key. A disk-full / crash mid-write therefore never leaves a
 * truncated file at the final key (and never destroys a previous file
 * stored under the same key); the temp file is removed and the caller
 * gets a retryable 503, with no DB row pointing at partial bytes (callers
 * create their row only after put() resolves, and delete the file if the
 * row creation then fails).
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  get driver(): 'local' | 's3' {
    return this.config.get('STORAGE_DRIVER', { infer: true });
  }

  private localRoot(): string {
    return resolve(this.config.get('UPLOAD_DIR', { infer: true }));
  }

  /** Resolve a key inside the upload root; rejects path traversal. */
  private localPath(key: string): string {
    const root = this.localRoot();
    const full = resolve(join(root, key));
    if (full !== root && !full.startsWith(root + sep)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Invalid file key.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return full;
  }

  private assertLocal(): void {
    if (this.driver !== 'local') {
      throw new AppError(
        ErrorCodes.INTEGRATION_NOT_CONFIGURED,
        'S3 storage is selected but not wired yet. Set STORAGE_DRIVER=local, or add an S3 client behind StorageService.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /** Map a filesystem failure to a retryable 503 (never leak paths). */
  private unavailable(err: unknown): AppError {
    this.logger.error({
      event: 'storage.unavailable',
      error: err instanceof Error ? err.message : String(err),
    });
    return new AppError(
      ErrorCodes.SERVICE_UNAVAILABLE,
      'File storage is temporarily unavailable. Please try again shortly.',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  async put(key: string, data: Buffer): Promise<StoredFile> {
    this.assertLocal();
    const maxBytes =
      this.config.get('MAX_UPLOAD_MB', { infer: true }) * 1024 * 1024;
    if (data.length > maxBytes) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `File is too large. Maximum is ${this.config.get('MAX_UPLOAD_MB', { infer: true })} MB.`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    const full = this.localPath(key);
    const temp = `${full}.tmp-${randomUUID()}`;
    try {
      await mkdir(dirname(full), { recursive: true });
      const handle = await open(temp, 'w');
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, full);
    } catch (err) {
      // Disk full / read-only / crash path: no partial file at the
      // final key, no temp litter, previous file (if any) untouched.
      await rm(temp, { force: true }).catch(() => undefined);
      throw this.unavailable(err);
    }
    this.logger.log(`Stored file ${key} (${data.length} bytes)`);
    return { key, url: `/uploads/${key}`, sizeBytes: data.length };
  }

  async get(key: string): Promise<Buffer> {
    this.assertLocal();
    try {
      return await readFile(this.localPath(key));
    } catch (err) {
      // Only a genuinely missing file is a 404; a disk/permission
      // failure must not masquerade as "not found" (round 12) — the
      // asset row exists and a retry after fixing storage must work.
      if ((err as { code?: string })?.code === 'ENOENT') {
        throw AppError.notFound('File');
      }
      throw this.unavailable(err);
    }
  }

  async delete(key: string): Promise<void> {
    this.assertLocal();
    try {
      await rm(this.localPath(key), { force: true });
    } catch (err) {
      throw this.unavailable(err);
    }
  }
}
