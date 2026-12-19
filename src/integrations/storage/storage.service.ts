import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';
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

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

function cloudinaryResourceType(key: string): 'image' | 'raw' {
  const dot = key.lastIndexOf('.');
  const ext = dot >= 0 ? key.slice(dot).toLowerCase() : '';
  return IMAGE_EXTENSIONS.has(ext) ? 'image' : 'raw';
}

function cloudinaryPublicId(key: string, resourceType: 'image' | 'raw'): string {
  const normalized = key.replace(/^\/+/, '');
  if (resourceType === 'image') {
    const dot = normalized.lastIndexOf('.');
    return dot >= 0 ? normalized.slice(0, dot) : normalized;
  }
  return normalized;
}

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private cloudinaryConfigured = false;

  constructor(private readonly config: ConfigService<Env, true>) {}

  get driver(): 'local' | 'cloudinary' {
    return this.config.get('STORAGE_DRIVER', { infer: true });
  }

  private localRoot(): string {
    return resolve(this.config.get('UPLOAD_DIR', { infer: true }));
  }

  /** Rejects path traversal and backslash smuggling for all drivers. */
  private assertSafeKey(key: string): string {
    if (!key || key.includes('\\') || key.includes('\0')) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Invalid file key.',
        HttpStatus.BAD_REQUEST,
      );
    }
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

  private ensureCloudinary(): void {
    const cloudName = this.config.get('CLOUDINARY_CLOUD_NAME', { infer: true });
    const apiKey = this.config.get('CLOUDINARY_API_KEY', { infer: true });
    const apiSecret = this.config.get('CLOUDINARY_API_SECRET', { infer: true });
    if (!cloudName || !apiKey || !apiSecret) {
      throw new AppError(
        ErrorCodes.INTEGRATION_NOT_CONFIGURED,
        'Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!this.cloudinaryConfigured) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
      });
      this.cloudinaryConfigured = true;
    }
  }

  /** Map a storage/provider failure to a retryable 503 (never leak secrets or paths). */
  private unavailable(err: unknown): AppError {
    this.logger.error({
      event: 'storage.unavailable',
      driver: this.driver,
      error: err instanceof Error ? err.message : String(err),
    });
    return new AppError(
      ErrorCodes.SERVICE_UNAVAILABLE,
      'File storage is temporarily unavailable. Please try again shortly.',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  async put(key: string, data: Buffer): Promise<StoredFile> {
    const maxBytes =
      this.config.get('MAX_UPLOAD_MB', { infer: true }) * 1024 * 1024;
    if (data.length > maxBytes) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `File is too large. Maximum is ${this.config.get('MAX_UPLOAD_MB', { infer: true })} MB.`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    const full = this.assertSafeKey(key);

    if (this.driver === 'cloudinary') {
      this.ensureCloudinary();
      const resourceType = cloudinaryResourceType(key);
      const publicId = cloudinaryPublicId(key, resourceType);
      try {
        const uploaded = await new Promise<UploadApiResponse>((resolveUpload, rejectUpload) => {
          const stream = cloudinary.uploader.upload_stream(
            {
              public_id: publicId,
              resource_type: resourceType,
              overwrite: true,
              timeout: 30_000,
              ...(resourceType === 'image'
                ? {
                    transformation: [
                      {
                        width: 1920,
                        crop: 'limit',
                        quality: 'auto',
                        fetch_format: 'auto',
                      },
                    ],
                  }
                : {}),
            },
            (err, result) => {
              if (err || !result) {
                rejectUpload(err ?? new Error('Cloudinary upload returned empty result'));
                return;
              }
              resolveUpload(result);
            },
          );
          stream.end(data);
        });
        this.logger.log(`Stored file ${key} in Cloudinary (${data.length} bytes)`);
        return {
          key,
          url: uploaded.secure_url,
          sizeBytes: data.length,
        };
      } catch (err) {
        throw this.unavailable(err);
      }
    }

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
    const full = this.assertSafeKey(key);

    if (this.driver === 'cloudinary') {
      this.ensureCloudinary();
      const resourceType = cloudinaryResourceType(key);
      const publicId = cloudinaryPublicId(key, resourceType);
      const url = cloudinary.url(publicId, {
        resource_type: resourceType,
        secure: true,
      });
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(20_000),
        });
        if (res.status === 404) {
          throw AppError.notFound('File');
        }
        if (!res.ok) {
          throw new Error(`Cloudinary fetch failed with HTTP ${res.status}`);
        }
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw this.unavailable(err);
      }
    }

    try {
      return await readFile(full);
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
    const full = this.assertSafeKey(key);

    if (this.driver === 'cloudinary') {
      this.ensureCloudinary();
      const resourceType = cloudinaryResourceType(key);
      const publicId = cloudinaryPublicId(key, resourceType);
      try {
        const res = (await cloudinary.uploader.destroy(publicId, {
          resource_type: resourceType,
          invalidate: true,
        })) as { result?: string };
        if (res?.result && res.result !== 'ok' && res.result !== 'not found') {
          throw new Error(`Cloudinary destroy returned "${res.result}"`);
        }
        return;
      } catch (err) {
        throw this.unavailable(err);
      }
    }

    try {
      await rm(full, { force: true });
    } catch (err) {
      throw this.unavailable(err);
    }
  }
}
