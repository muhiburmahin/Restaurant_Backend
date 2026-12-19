import { HttpStatus } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { PrismaService } from '../../database/prisma.service';
import { normalizePhone } from './reservation-engine';

export const CODE_ATTEMPT_LIMIT = 10;
export const CODE_ATTEMPT_WINDOW_MS = 10 * 60_000;

export function codeBucketKey(code: string): string {
  const normalized = code.trim().toUpperCase();
  // Any configured/legacy prefix shape (EO-RES-1042, ABC-ORD-1000):
  // bucketing must keep working for codes issued before a rebrand.
  const match = /^([A-Z][A-Z0-9]{1,5}-[A-Z]+-\d+)(?:-[A-Z0-9]+)?$/.exec(normalized);
  return match ? match[1]! : normalized;
}

/** Hash of the code bucket (never the code or its suffix itself). */
export function hashReservationCode(code: string): string {
  return createHash('sha256').update(codeBucketKey(code)).digest('hex');
}

function hashPhoneBucket(phone: string): string | null {
  const digits = normalizePhone(phone);
  if (digits.length < 10) return null;
  return createHash('sha256').update(`phone:${digits}`).digest('hex');
}

export class CodeAttemptLimiter {
  constructor(private readonly prisma: PrismaService) {}

  private bucketHashes(code: string, phone?: string): string[] {
    const hashes = [hashReservationCode(code)];
    const phoneHash = phone ? hashPhoneBucket(phone) : null;
    if (phoneHash) hashes.push(phoneHash);
    return hashes;
  }

  async assertNotLimited(code: string, phone?: string): Promise<void> {
    for (const codeHash of this.bucketHashes(code, phone)) {
      const entry = await this.prisma.codeVerificationAttempt.findUnique({
        where: { codeHash },
        select: { count: true, resetAt: true },
      });
      if (entry && entry.resetAt.getTime() > Date.now() && entry.count >= CODE_ATTEMPT_LIMIT) {
        throw new AppError(
          ErrorCodes.CONFLICT,
          'Too many attempts for that code. Please wait a few minutes or call the restaurant.',
          HttpStatus.TOO_MANY_REQUESTS,
          { field: 'code' },
        );
      }
    }
  }

  async recordFailure(code: string, phone?: string): Promise<void> {
    for (const codeHash of this.bucketHashes(code, phone)) {
      await this.recordBucketFailure(codeHash);
    }
  }

  private async recordBucketFailure(codeHash: string): Promise<void> {
    const now = new Date();
    const resetAt = new Date(now.getTime() + CODE_ATTEMPT_WINDOW_MS);
    // Atomic upsert-increment. If the stored window has expired, the
    // count restarts at 1 with a fresh window; otherwise it increments
    // and keeps the original window end.
    await this.prisma.$executeRaw`
      INSERT INTO "CodeVerificationAttempt"
        ("id", "codeHash", "count", "resetAt", "createdAt", "updatedAt")
      VALUES (${randomUUID()}, ${codeHash}, 1, ${resetAt}, ${now}, ${now})
      ON CONFLICT ("codeHash") DO UPDATE SET
        "count" = CASE
          WHEN "CodeVerificationAttempt"."resetAt" <= ${now} THEN 1
          ELSE "CodeVerificationAttempt"."count" + 1
        END,
        "resetAt" = CASE
          WHEN "CodeVerificationAttempt"."resetAt" <= ${now} THEN ${resetAt}
          ELSE "CodeVerificationAttempt"."resetAt"
        END,
        "updatedAt" = ${now}`;
    // Opportunistic cleanup of expired rows keeps the table bounded
    // without a dedicated job; indexed on resetAt.
    await this.prisma.codeVerificationAttempt.deleteMany({
      where: { resetAt: { lte: now }, codeHash: { not: codeHash } },
    });
  }

  async clear(code: string, phone?: string): Promise<void> {
    for (const codeHash of this.bucketHashes(code, phone)) {
      await this.prisma.codeVerificationAttempt.deleteMany({
        where: { codeHash },
      });
    }
  }
}
