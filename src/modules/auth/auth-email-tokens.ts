/** Password-reset and email-verification token flows + their
 * emails (round-11 split from AuthService). */
import { HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { User } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../../integrations/email/email.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';
import { hashPassword } from './password.util';
import { restaurantName } from '../../config/brand';
import { DAY_MS, HOUR_MS, expiryFromNow, generateOpaqueToken, hashToken } from './token.util';
import { TOKEN_EMAIL_COOLDOWN_MS, WELCOME_POINTS } from './auth-session';

/**
 * Round 17B: a stored firstName is attacker-controlled at registration
 * (registering someone else's email) and was interpolated into the
 * greeting of official verification/reset/invite mail verbatim — a
 * name containing newlines could inject extra paragraphs and links
 * into mail from the restaurant's own sender. Collapse every control
 * character (CR/LF included) to a single space at composition time, so
 * rows created through any path are safe.
 */
export function greetingName(firstName: string): string {
  const cleaned = firstName
    // eslint-disable-next-line no-control-regex -- intentional control-char stripping
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'there';
}

export class AuthEmailTokens {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly email: EmailService,
    private readonly logger: Logger,
  ) {}

  // ---------------------------------------------------------- password reset
  /** Always succeeds from the caller's view (no account enumeration). */
  async forgotPassword(emailRaw: string): Promise<{ message: string }> {
    const email = emailRaw.trim().toLowerCase();
    // Fire-and-forget: response timing/content must not reveal whether the
    // account exists or whether mail delivery succeeded.
    void this.deliverPasswordReset(email).catch((err: unknown) =>
      this.logger.warn(
        `Password-reset delivery failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
    return {
      message:
        'If an account exists for that email, a password-reset link has been sent.',
    };
  }

  private async deliverPasswordReset(email: string): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
    });
    if (!user) return;
    // Round 17B: no reset links for INVITED/DEACTIVATED accounts.
    // An invitee must activate through the invite link (which an admin
    // can revoke/expire); a reset link would bypass that control and,
    // combined with a later reactivation, resurrect a deactivated
    // account with an attacker-chosen password. SUSPENDED accounts may
    // still reset (login stays blocked until the suspension lifts).
    // The caller-visible response is unchanged (no enumeration).
    if (user.status === 'INVITED' || user.status === 'DEACTIVATED') return;
    // Per-account cooldown: without it anyone can spam reset mail and,
    // worse, repeatedly invalidate the link the owner just requested.
    const recent = await this.prisma.passwordResetToken.findFirst({
      where: {
        userId: user.id,
        usedAt: null,
        createdAt: { gt: new Date(Date.now() - TOKEN_EMAIL_COOLDOWN_MS) },
      },
      select: { id: true },
    });
    if (recent) return;
    const token = generateOpaqueToken();
    await this.prisma.$transaction([
      this.prisma.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: expiryFromNow(HOUR_MS),
        },
      }),
    ]);
    const base = this.config.get('FRONTEND_URL', { infer: true }) ?? '';
    try {
      await this.email.send({
        to: user.email,
        subject: `Reset your ${restaurantName()} password`,
        text:
          `Hi ${greetingName(user.firstName)},\n\n` +
          `Reset your password within 1 hour: ${base}/reset-password?token=${token}\n\n` +
          'If you did not ask for this, ignore this email.',
      });
    } catch (err) {
      // Round 12: the undelivered token must not burn the per-account
      // cooldown — invalidate it so a retry once SMTP recovers sends
      // immediately instead of being silently suppressed.
      await this.prisma.passwordResetToken.updateMany({
        where: { tokenHash: hashToken(token), usedAt: null },
        data: { usedAt: new Date() },
      }).catch(() => undefined);
      throw err;
    }
  }

  async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!record || record.usedAt) {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'This password-reset link is invalid or has already been used.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (record.expiresAt <= new Date()) {
      throw new AppError(
        ErrorCodes.TOKEN_EXPIRED,
        'This password-reset link has expired. Request a new one.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const passwordHash = await hashPassword(newPassword);
    await this.prisma.$transaction(async (tx) => {
      // Single-use CAS claim: exactly one concurrent reset wins.
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new AppError(
          ErrorCodes.TOKEN_INVALID,
          'This password-reset link is invalid or has already been used.',
          HttpStatus.BAD_REQUEST,
        );
      }
      // Round 17B CAS: the account must still be one that may hold a
      // usable password. A link issued while ACTIVE must not set a
      // password after the account was deactivated, deleted, or parked
      // INVITED by a staff promotion (it would become usable again on
      // reactivation/acceptance without the admin's invite control).
      const updated = await tx.user.updateMany({
        where: {
          id: record.userId,
          deletedAt: null,
          status: { in: ['ACTIVE', 'SUSPENDED'] },
        },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      if (updated.count !== 1) {
        throw new AppError(
          ErrorCodes.TOKEN_INVALID,
          'This password-reset link is invalid or has already been used.',
          HttpStatus.BAD_REQUEST,
        );
      }
      // Invalidate any other outstanding reset links.
      await tx.passwordResetToken.updateMany({
        where: { userId: record.userId, usedAt: null },
        data: { usedAt: new Date() },
      });
      // A reset signs out every existing session.
      await tx.authSession.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'password-reset' },
      });
      await tx.emailVerificationToken.updateMany({
        where: { userId: record.userId, usedAt: null },
        data: { usedAt: new Date() },
      });
    });
    return { message: 'Password updated. Log in with your new password.' };
  }

  // ---------------------------------------------------------- email verify
  async verifyEmail(token: string): Promise<{ message: string }> {
    const record = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!record || record.usedAt) {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'This verification link is invalid or has already been used.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (record.expiresAt <= new Date()) {
      throw new AppError(
        ErrorCodes.TOKEN_EXPIRED,
        'This verification link has expired. Request a new one.',
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      // Single-use CAS claim: exactly one concurrent verify wins.
      const claimed = await tx.emailVerificationToken.updateMany({
        where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new AppError(
          ErrorCodes.TOKEN_INVALID,
          'This verification link is invalid or has already been used.',
          HttpStatus.BAD_REQUEST,
        );
      }
      // Claim the unverified -> verified transition; only the winner grants
      // the welcome points (exactly once, only for verified accounts).
      const transition = await tx.user.updateMany({
        // Round 17B: only ACTIVE/SUSPENDED accounts verify (and earn
        // welcome points) this way; an INVITED staff account verifies
        // by accepting the invite, a DEACTIVATED one not at all.
        where: {
          id: record.userId,
          emailVerifiedAt: null,
          deletedAt: null,
          status: { in: ['ACTIVE', 'SUSPENDED'] },
        },
        data: { emailVerifiedAt: new Date() },
      });
      if (transition.count !== 1) return;
      // Accounts registered before welcome points moved to verification may
      // already hold a WELCOME grant; never grant twice.
      const alreadyGranted = await tx.loyaltyTransaction.findFirst({
        where: { type: 'WELCOME', account: { userId: record.userId } },
        select: { id: true },
      });
      if (alreadyGranted) return;
      const account = await tx.loyaltyAccount.upsert({
        where: { userId: record.userId },
        update: {
          pointsBalance: { increment: WELCOME_POINTS },
          lifetimePoints: { increment: WELCOME_POINTS },
        },
        create: {
          userId: record.userId,
          pointsBalance: WELCOME_POINTS,
          lifetimePoints: WELCOME_POINTS,
        },
      });
      await tx.loyaltyTransaction.create({
        data: {
          accountId: account.id,
          type: 'WELCOME',
          points: WELCOME_POINTS,
          balanceAfter: account.pointsBalance,
          reason: 'Welcome points on email verification',
        },
      });
    });
    return { message: `Email verified. Welcome to ${restaurantName()}.` };
  }

  async resendVerification(userId: string): Promise<{ message: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user) throw AppError.notFound('Account');
    if (user.emailVerifiedAt) return { message: 'Email is already verified.' };
    // Round 17B: INVITED/DEACTIVATED accounts get no verification link
    // (invite acceptance is their verification path).
    if (user.status === 'INVITED' || user.status === 'DEACTIVATED') {
      throw AppError.forbidden(
        'This account has not been activated yet. Use the invitation link sent to your email.',
      );
    }
    const sent = await this.sendVerificationEmail(user);
    return {
      message: sent
        ? 'Verification email sent.'
        : 'A verification email was sent recently. Please wait a minute before requesting another.',
    };
  }

  /** Returns false when the per-account cooldown suppresses the send. */
  async sendVerificationEmail(user: User): Promise<boolean> {
    const recent = await this.prisma.emailVerificationToken.findFirst({
      where: {
        userId: user.id,
        usedAt: null,
        createdAt: { gt: new Date(Date.now() - TOKEN_EMAIL_COOLDOWN_MS) },
      },
      select: { id: true },
    });
    if (recent) return false;
    const token = generateOpaqueToken();
    // Invalidate prior outstanding links so tokens never accumulate.
    await this.prisma.$transaction([
      this.prisma.emailVerificationToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.emailVerificationToken.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: expiryFromNow(DAY_MS),
        },
      }),
    ]);
    const base = this.config.get('FRONTEND_URL', { infer: true }) ?? '';
    try {
      await this.email.send({
        to: user.email,
        subject: `Verify your ${restaurantName()} email`,
        text:
          `Hi ${greetingName(user.firstName)},\n\n` +
          `Verify your email within 24 hours: ${base}/verify-email?token=${token}\n\n` +
          'If you did not create this account, ignore this email.',
      });
    } catch (err) {
      // Round 12: invalidate the undelivered token so the cooldown
      // does not block an immediate resend once SMTP recovers.
      await this.prisma.emailVerificationToken.updateMany({
        where: { tokenHash: hashToken(token), usedAt: null },
        data: { usedAt: new Date() },
      }).catch(() => undefined);
      throw err;
    }
    return true;
  }
}
