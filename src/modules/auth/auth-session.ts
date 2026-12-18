/** Shared auth session helpers: token issuing, public-user
 * projection, failed-login lockout, account usability, plus the
 * shared types/constants (round-11 split from AuthService). */
import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import type { RoleName, User } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { parseAccessTokenTtlSeconds, type Env } from '../../config/env.schema';
import { DAY_MS, expiryFromNow, generateOpaqueToken, hashToken } from './token.util';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: string;
}

export interface PublicUser {
  id: string;
  email: string;
  phone: string | null;
  firstName: string;
  lastName: string | null;
  role: RoleName;
  roles: RoleName[];
  permissions: string[];
  status: string;
  emailVerified: boolean;
  createdAt: Date;
}

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
export const WELCOME_POINTS = 100;
/** Constant delay on every credential failure (see login). */
const FAILURE_DELAY_MS = 250;
/** Min gap between reset/verification emails to the same account. */
export const TOKEN_EMAIL_COOLDOWN_MS = 60_000;
/** Absolute refresh-family lifetime cap, however often it rotates. */
export const REFRESH_FAMILY_MAX_DAYS = 90;

export const failureDelay = (): Promise<void> =>
  new Promise((r) => setTimeout(r, FAILURE_DELAY_MS));

export class AuthSession {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // ------------------------------------------------------------------ helpers
  /**
   * Atomic failed-attempt increment; sets the lock at the threshold.
   *
   * Round 34C: a served lock resets the count. Previously the count
   * stayed at/above the threshold after expiry, so a single wrong
   * attempt re-locked immediately — and an attacker could keep the
   * owner locked out indefinitely with one guess per lock window,
   * the opposite of the no-increment-while-locked rule below. No
   * comment/test documented that strictness as intended; every
   * other reset path (login success, password change/reset) clears
   * count and lock together. Now the first failure after expiry is
   * attempt 1 of a fresh window.
   */
  async recordFailedAttempt(userId: string): Promise<number> {
    const now = new Date();
    // Expired lock: claim the reset in ONE conditional update — this
    // attempt becomes count 1 and the stale lock clears, but only
    // if the row is still expired-locked at write time (a comparison
    // filter never matches lockedUntil: null). Concurrent failures
    // after expiry race on this statement: exactly one wins the
    // reset, the losers fall through to the increment below (the
    // winner left lockedUntil null), so a burst still counts every
    // attempt and re-locks at the threshold. Boundary: lockedUntil
    // == now is expired, matching assertNotLocked's `> now` test.
    const reset = await this.prisma.user.updateMany({
      where: { id: userId, lockedUntil: { lte: now } },
      data: { failedLoginCount: 1, lockedUntil: null },
    });
    if (reset.count === 1) return 1;

    // Never increment (or re-extend the lock) while already locked: an
    // attacker who keeps guessing must not keep the owner locked out
    // indefinitely. The conditional update is the atomic guard. Only
    // lockedUntil: null increments — an expired lock was claimed by
    // the reset above (or by a concurrent reset, which also leaves
    // null), and a lock that expires mid-call is not counted against
    // the stale pre-expiry count.
    const claimed = await this.prisma.user.updateMany({
      where: { id: userId, lockedUntil: null },
      data: { failedLoginCount: { increment: 1 } },
    });
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { failedLoginCount: true, lockedUntil: true },
    });
    const count = current?.failedLoginCount ?? 0;
    if (claimed.count === 1 && count >= MAX_FAILED_LOGINS) {
      // Conditional, not by-id: a concurrent success/reset (count
      // back to 0) or a lock already set by a concurrent failure
      // must not be clobbered/extended by this stale read.
      await this.prisma.user.updateMany({
        where: {
          id: userId,
          failedLoginCount: { gte: MAX_FAILED_LOGINS },
          OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
        },
        data: { lockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60 * 1000) },
      });
    }
    return count;
  }

  assertAccountUsable(user: User): void {
    if (user.status === 'SUSPENDED' || user.suspendedAt) {
      throw new AppError(
        ErrorCodes.ACCOUNT_SUSPENDED,
        'This account is suspended. Contact the restaurant for help.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (user.status === 'DEACTIVATED') {
      throw new AppError(
        ErrorCodes.ACCOUNT_SUSPENDED,
        'This account is deactivated.',
        HttpStatus.FORBIDDEN,
      );
    }
    // Round 17B: INVITED staff accounts must not authenticate before
    // accepting the invite. The scrambled invite password made this
    // unreachable via login alone, but a password set through the
    // forgot-password flow (now also closed for INVITED) would have
    // turned an unaccepted/revoked invite into a live staff login.
    if (user.status === 'INVITED') {
      throw new AppError(
        ErrorCodes.ACCOUNT_SUSPENDED,
        'This account has not been activated yet. Use the invitation link sent to your email.',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /**
   * Round 17B: the login lockout also binds the authenticated
   * password-confirmation endpoints (change-password, delete-me).
   * Without this, a stolen access token could keep guessing the
   * current password while locked — recordFailedAttempt deliberately
   * no-ops during a lock, so guesses were neither counted nor refused.
   */
  assertNotLocked(user: Pick<User, 'lockedUntil'>): void {
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      // Minutes remaining, not a raw ISO timestamp (round 29C). Only
      // reachable after a correct password / authenticated confirm,
      // so the wait time is not an enumeration oracle.
      const minutes = Math.max(
        1,
        Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000),
      );
      throw new AppError(
        ErrorCodes.ACCOUNT_LOCKED,
        `Too many failed attempts. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async issueTokens(
    user: User,
    meta: { userAgent?: string; ipAddress?: string } = {},
    familyId: string = randomUUID(),
    tx?: Pick<PrismaService, 'authSession'>,
    absoluteExpiresAt?: Date,
  ): Promise<AuthTokens> {
    const expiresIn = this.config.get('JWT_ACCESS_EXPIRES_IN', { infer: true });
    const accessToken = await this.jwt.signAsync(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        type: 'access',
        // Millisecond password-change stamp: AuthGuard compares exactly,
        // so a token minted moments before a password change/reset dies
        // with it (second-granularity iat + slack left a live window).
        pwdAt: user.passwordChangedAt ? user.passwordChangedAt.getTime() : 0,
      },
      {
        secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
        algorithm: 'HS256',
        // Numeric seconds (@nestjs/jwt 11.0.2 types expiresIn as
        // StringValue | number; the env schema already validated the
        // format and the <=1h cap, so the parse cannot fail at boot).
        expiresIn: parseAccessTokenTtlSeconds(expiresIn) ?? 900,
      },
    );
    const refreshToken = generateOpaqueToken();
    const days = this.config.get('JWT_REFRESH_EXPIRES_DAYS', { infer: true });
    const db = tx ?? this.prisma;
    await db.authSession.create({
      data: {
        userId: user.id,
        refreshTokenHash: hashToken(refreshToken),
        familyId,
        userAgent: meta.userAgent?.slice(0, 512),
        ipAddress: meta.ipAddress,
        expiresAt:
          absoluteExpiresAt && absoluteExpiresAt < expiryFromNow(days * DAY_MS)
            ? absoluteExpiresAt
            : expiryFromNow(days * DAY_MS),
      },
    });
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn };
  }

  async toPublicUser(userId: string): Promise<PublicUser> {
    // Round-31C: select only the PublicUser fields (was whole row).
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, email: true, phone: true, firstName: true,
        lastName: true, role: true, status: true, emailVerifiedAt: true,
        createdAt: true,
        userRoles: {
          select: {
            role: {
              select: {
                name: true,
                rolePermissions: {
                  select: { permission: { select: { key: true } } },
                },
              },
            },
          },
        },
      },
    });
    if (!user) throw AppError.notFound('Account');
    // UserRole rows are authoritative when present (see AuthGuard).
    const roles = user.userRoles.map((ur) => ur.role.name);
    const effectiveRole =
      roles.length === 0 ? user.role : roles.includes(user.role) ? user.role : roles[0]!;
    if (roles.length === 0) roles.push(user.role);
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      firstName: user.firstName,
      lastName: user.lastName,
      role: effectiveRole,
      roles,
      permissions: [
        ...new Set(
          user.userRoles.flatMap((ur) =>
            ur.role.rolePermissions.map((rp) => rp.permission.key),
          ),
        ),
      ],
      status: user.status,
      emailVerified: Boolean(user.emailVerifiedAt),
      createdAt: user.createdAt,
    };
  }
}
