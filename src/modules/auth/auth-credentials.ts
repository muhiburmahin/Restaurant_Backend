/** Register / login / refresh / logout (round-11 split from
 * AuthService). */
import { HttpStatus, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { hashPassword, verifyDummyPassword, verifyPassword } from './password.util';
import { DAY_MS, hashToken } from './token.util';
import type { LoginDto, RegisterDto } from './dto/auth.dto';
import { failureDelay, REFRESH_FAMILY_MAX_DAYS, type AuthSession, type AuthTokens, type PublicUser } from './auth-session';
import { type AuthEmailTokens } from './auth-email-tokens';

export class AuthCredentials {
  constructor(
    private readonly prisma: PrismaService,
    private readonly session: AuthSession,
    private readonly emailTokens: AuthEmailTokens,
    private readonly logger: Logger,
  ) {}

  // ---------------------------------------------------------------- register
  async register(
    dto: RegisterDto,
    meta: { userAgent?: string; ipAddress?: string } = {},
  ): Promise<{ user: PublicUser; tokens: AuthTokens }> {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing && !existing.deletedAt) {
      throw AppError.conflict(
        'An account with this email already exists. Try logging in instead.',
      );
    }
    if (dto.phone) {
      const phoneOwner = await this.prisma.user.findUnique({
        where: { phone: dto.phone },
      });
      if (phoneOwner && !phoneOwner.deletedAt) {
        throw AppError.conflict('An account with this phone number already exists.');
      }
    }

    const passwordHash = await hashPassword(dto.password);
    const user = await this.prisma.$transaction(async (tx) => {
      const role = await tx.role.upsert({
        where: { name: 'CUSTOMER' },
        update: {},
        create: {
          name: 'CUSTOMER',
          displayName: 'Customer',
          description: 'Own account only.',
        },
      });
      const created = await tx.user.create({
        data: {
          email,
          phone: dto.phone ?? null,
          passwordHash,
          firstName: dto.firstName.trim(),
          lastName: dto.lastName?.trim() ?? null,
          role: 'CUSTOMER',
          passwordChangedAt: new Date(),
          profile: { create: {} },
          userRoles: { create: { roleId: role.id } },
          // Welcome points are granted on email verification, not here:
          // unverified throwaway accounts must not farm points.
          loyaltyAccount: { create: { pointsBalance: 0, lifetimePoints: 0 } },
        },
      });
      return created;
    });

    // Round 12: SMTP down must not strand a just-created account —
    // the row already committed, so failing registration here left
    // the user with "account already exists" on retry and no tokens.
    // Verification mail is resendable after login; register succeeds.
    await this.emailTokens.sendVerificationEmail(user).catch((err: unknown) =>
      this.logger.warn(
        `Verification email failed at registration (resendable): ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
    const tokens = await this.session.issueTokens(user, meta);
    return { user: await this.session.toPublicUser(user.id), tokens };
  }

  // ------------------------------------------------------------------- login
  async login(
    dto: LoginDto,
    meta: { userAgent?: string; ipAddress?: string },
  ): Promise<{ user: PublicUser; tokens: AuthTokens }> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
    });
    // Same message for unknown email and wrong password (no enumeration).
    const invalid = (): AppError =>
      new AppError(
        ErrorCodes.INVALID_CREDENTIALS,
        'Email or password is incorrect.',
        HttpStatus.UNAUTHORIZED,
      );
    // Verify first (dummy hash for unknown email): lock/suspension state
    // must not be observable without the correct password.
    const ok = user
      ? await verifyPassword(user.passwordHash, dto.password)
      : await verifyDummyPassword(dto.password);
    if (!user || !ok) {
      if (user) await this.session.recordFailedAttempt(user.id);
      // Constant delay for unknown email, wrong password AND locked
      // account alike: a delay that only applied to existing/unlocked
      // accounts (or grew with the failure count) would be an
      // account-existence / lock-state timing oracle.
      await failureDelay();
      throw invalid();
    }
    this.session.assertNotLocked(user);
    this.session.assertAccountUsable(user);

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });
    const tokens = await this.session.issueTokens(user, meta);
    return { user: await this.session.toPublicUser(user.id), tokens };
  }

  // ----------------------------------------------------------------- refresh
  /** Rotate a refresh token. Reusing a revoked token revokes the family. */
  async refresh(
    refreshToken: string,
    meta: { userAgent?: string; ipAddress?: string },
  ): Promise<AuthTokens> {
    const session = await this.prisma.authSession.findUnique({
      where: { refreshTokenHash: hashToken(refreshToken) },
      include: { user: true },
    });
    if (!session) {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Refresh token is invalid. Log in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (session.revokedAt) {
      // Possible token theft: kill every session in the rotation family.
      await this.prisma.authSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'refresh-token-reuse' },
      });
      this.logger.warn(
        `Refresh-token reuse detected for user ${session.userId}; family revoked.`,
      );
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Refresh token was already used. Log in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (session.expiresAt <= new Date()) {
      throw new AppError(
        ErrorCodes.TOKEN_EXPIRED,
        'Session expired. Log in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (session.user.deletedAt) {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Refresh token is invalid. Log in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    this.session.assertAccountUsable(session.user);

    // Atomic rotation claim: exactly one concurrent refresh wins the
    // revokedAt:null -> revoked transition; the loser is reuse.
    const tokens = await this.prisma.$transaction(async (tx) => {
      // Absolute family cap: rotation must not extend a session forever.
      const familyStart = await tx.authSession.aggregate({
        where: { familyId: session.familyId },
        _min: { createdAt: true },
      });
      const familyDeadline = familyStart._min.createdAt
        ? new Date(familyStart._min.createdAt.getTime() + REFRESH_FAMILY_MAX_DAYS * DAY_MS)
        : null;
      if (familyDeadline && familyDeadline <= new Date()) return 'family-expired' as const;
      const claimed = await tx.authSession.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'rotated', lastUsedAt: new Date() },
      });
      if (claimed.count !== 1) return null;
      return this.session.issueTokens(session.user, meta, session.familyId, tx, familyDeadline ?? undefined);
    });
    if (tokens === 'family-expired') {
      await this.prisma.authSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'family-lifetime-exceeded' },
      });
      throw new AppError(
        ErrorCodes.TOKEN_EXPIRED,
        'Session expired. Log in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (!tokens) {
      await this.prisma.authSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'refresh-token-reuse' },
      });
      this.logger.warn(
        `Refresh-token reuse detected for user ${session.userId}; family revoked.`,
      );
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Refresh token was already used. Log in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    return tokens;
  }

  async logout(userId: string, refreshToken?: string): Promise<{ loggedOut: true }> {
    if (refreshToken) {
      await this.prisma.authSession.updateMany({
        where: {
          userId,
          refreshTokenHash: hashToken(refreshToken),
          revokedAt: null,
        },
        data: { revokedAt: new Date(), revokedReason: 'logout' },
      });
    } else {
      await this.prisma.authSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'logout-all' },
      });
    }
    return { loggedOut: true };
  }
}
