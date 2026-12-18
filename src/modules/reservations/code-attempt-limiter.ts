import { HttpStatus } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { PrismaService } from '../../database/prisma.service';
import { normalizePhone } from './reservation-engine';

/**
 * Durable failed-verification limiter for guest code + phone lookups
 * (reservations and orders).
 *
 * Round 1 kept counts in an in-process Map: correct only for a single
 * instance, and reset on every restart/deploy — an attacker could
 * restart the window by waiting for a deploy, and a second instance
 * would double the allowance. Counts now live in PostgreSQL
 * (CodeVerificationAttempt, migration 0003), so the limit holds across
 * restarts and instances. Neither the code nor the phone is stored:
 * only SHA-256 hashes of the bucket keys below.
 *
 * Bucketing (round 4): a failure counts against TWO buckets —
 *   1. the code's sequence prefix (EO-RES-1042 / EO-ORD-1042), NOT the
 *      full code. Keying on the full code gave every guessed suffix
 *      (EO-RES-1042-AAA0, -AAA1, …) a fresh bucket, so suffix guessing
 *      never tripped the limiter.
 *   2. the phone number presented. Keying on the code alone let an
 *      attacker who knows a victim's phone enumerate sequential codes
 *      (EO-ORD-1000, -1001, …) one attempt per bucket. The phone
 *      bucket trips however the code varies, and the code bucket trips
 *      however the phone varies.
 * A successful verification clears both buckets, so a legitimate guest
 * who eventually types the right code + phone starts fresh. The known
 * trade-off of any per-code limiter remains: someone who knows a code
 * prefix (or phone) can burn the window and lock the guest out for up
 * to 10 minutes; the error tells them to call the restaurant.
 *
 * Increment is a single INSERT ... ON CONFLICT DO UPDATE statement per
 * bucket, so concurrent failures cannot lose counts (no
 * read-modify-write race). Window semantics: 10 failures per rolling
 * 10-minute window anchored at the first failure.
 */
export const CODE_ATTEMPT_LIMIT = 10;
export const CODE_ATTEMPT_WINDOW_MS = 10 * 60_000;

/**
 * Bucket key for a guest code: the EO-<kind>-<sequence> prefix, dropping
 * any random suffix. Codes outside that shape bucket on their full
 * normalised value.
 */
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
