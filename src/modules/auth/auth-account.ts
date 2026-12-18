/** Signed-in account: profile, password change, delete-me
 * (round-11 split from AuthService). */
import { HttpStatus } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { CustomersService } from '../customers/customers.service';
import { hashPassword, normalizePassword, verifyPassword } from './password.util';
import { anonymizedEmail } from '../../config/brand';
import type { ChangePasswordDto, UpdateProfileDto } from './dto/auth.dto';
import { failureDelay, type AuthSession, type PublicUser } from './auth-session';

export class AuthAccount {
  constructor(
    private readonly prisma: PrismaService,
    private readonly session: AuthSession,
    private readonly customers?: CustomersService,
  ) {}

  // ------------------------------------------------------------------ account
  async me(user: AuthenticatedUser): Promise<PublicUser> {
    return this.session.toPublicUser(user.id);
  }

  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<PublicUser> {
    if (dto.phone) {
      const owner = await this.prisma.user.findUnique({
        where: { phone: dto.phone },
      });
      if (owner && owner.id !== userId) {
        throw AppError.conflict('An account with this phone number already exists.');
      }
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.firstName !== undefined ? { firstName: dto.firstName.trim() } : {}),
        ...(dto.lastName !== undefined ? { lastName: dto.lastName.trim() } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
      },
    });
    return this.session.toPublicUser(userId);
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user) throw AppError.notFound('Account');
    // Round 17B: no password guessing while the account is locked.
    this.session.assertNotLocked(user);
    const ok = await verifyPassword(user.passwordHash, dto.currentPassword);
    if (!ok) {
      // Wrong current-password guesses count toward the same lockout as
      // failed logins (a stolen access token must not brute-force freely).
      await this.session.recordFailedAttempt(userId);
      await failureDelay();
      throw new AppError(
        ErrorCodes.INVALID_CREDENTIALS,
        'Current password is incorrect.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    // Round 17B: compare normalized — a re-normalized copy of the
    // current password is the same password once hashed.
    if (normalizePassword(dto.newPassword) === normalizePassword(dto.currentPassword)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'newPassword must be different from your current password.',
        HttpStatus.BAD_REQUEST,
        { field: 'newPassword' },
      );
    }
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash: await hashPassword(dto.newPassword),
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      }),
      // Outstanding reset links die with the old password.
      this.prisma.passwordResetToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.authSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'password-changed' },
      }),
      this.prisma.emailVerificationToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: new Date() },
      }),
    ]);
    return { message: 'Password changed. Log in again on your devices.' };
  }

  /**
   * Self-service account deletion (DELETE auth/me, design screen 20).
   * Password confirmation first (wrong guesses count toward the same
   * lockout as failed logins — a stolen access token must not be able
   * to delete, or brute-force, freely). Deletion = the shared customer
   * anonymize: identity scrubbed everywhere it was copied, financial
   * aggregates kept, every session revoked; the access token dies with
   * it because AuthGuard requires deletedAt: null. Staff accounts are
   * refused: their identity anchors audit history and an owner must
   * deactivate them instead.
   */
  async deleteMe(
    userId: string,
    password: string,
  ): Promise<{ deleted: true; anonymized: true; message: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: { userRoles: { include: { role: true } } },
    });
    if (!user) throw AppError.notFound('Account');
    // Round 17B: no password guessing while the account is locked.
    this.session.assertNotLocked(user);
    const ok = await verifyPassword(user.passwordHash, password);
    if (!ok) {
      await this.session.recordFailedAttempt(userId);
      await failureDelay();
      throw new AppError(
        ErrorCodes.INVALID_CREDENTIALS,
        'Password is incorrect. Your account has not been deleted.',
        HttpStatus.UNAUTHORIZED,
        { field: 'password' },
      );
    }
    const roles = user.userRoles.map((ur) => ur.role.name);
    const isStaff =
      user.role !== 'CUSTOMER' || roles.some((r) => r !== 'CUSTOMER');
    if (isStaff) {
      throw AppError.forbidden(
        'Staff accounts cannot be deleted this way. Ask an owner to deactivate the account.',
      );
    }
    if (this.customers) {
      await this.customers.adminAnonymize(
        userId,
        'Self-service account deletion',
        userId,
      );
    } else {
      // Fallback (no CustomersModule wired): core identity scrub +
      // session/token revocation, same end state for sign-in.
      const now = new Date();
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: userId },
          data: {
            email: anonymizedEmail(`deleted-${userId}`),
            phone: null,
            firstName: 'Deleted',
            lastName: 'Customer',
            passwordHash: '!',
            avatarUrl: null,
            status: 'DEACTIVATED',
            deletedAt: now,
            passwordChangedAt: now,
            mfaSecret: null,
            mfaEnabledAt: null,
            lastLoginAt: null,
            lastActiveAt: null,
          },
        }),
        this.prisma.authSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now, revokedReason: 'account-deleted' },
        }),
        this.prisma.refreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now },
        }),
        this.prisma.passwordResetToken.deleteMany({ where: { userId } }),
        this.prisma.emailVerificationToken.deleteMany({ where: { userId } }),
      ]);
    }
    return {
      deleted: true,
      anonymized: true,
      message:
        'Your account has been deleted and you have been signed out everywhere.',
    };
  }
}
