/**
 * Auth service — the front door for accounts: register, log in, refresh, log
 * out, verify email and reset password. The detailed steps live in the
 * auth-*.ts helper files.
 */
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../../integrations/email/email.service';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import type { Env } from '../../config/env.schema';
import { CustomersService } from '../customers/customers.service';
import type { ChangePasswordDto, LoginDto, RegisterDto, UpdateProfileDto } from './dto/auth.dto';
import { AuthSession, type AuthTokens, type PublicUser } from './auth-session';
import { AuthCredentials } from './auth-credentials';
import { AuthEmailTokens } from './auth-email-tokens';
import { AuthAccount } from './auth-account';

export {
  REFRESH_FAMILY_MAX_DAYS,
  type AuthTokens,
  type PublicUser,
} from './auth-session';

/**
 * AuthService — facade over the round-11 split collaborators:
 * - AuthSession: token issuing, public-user projection, lockout.
 * - AuthCredentials: register / login / refresh / logout.
 * - AuthEmailTokens: password-reset + email-verification flows.
 * - AuthAccount: profile / password change / delete-me.
 *
 * Public API and constructor are identical to the pre-split service;
 * collaborators are composed here (not Nest providers) sharing the
 * same Prisma/JWT/config/email instances and logger.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly credentials: AuthCredentials;
  private readonly emailTokens: AuthEmailTokens;
  private readonly account: AuthAccount;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly email: EmailService,
    // Optional so unit constructions without the customers module still
    // work; AuthModule imports CustomersModule, so production always
    // gets the full anonymize scrub (see deleteMe).
    @Optional() private readonly customers?: CustomersService,
  ) {
    const session = new AuthSession(prisma, jwt, config);
    this.emailTokens = new AuthEmailTokens(prisma, config, email, this.logger);
    this.credentials = new AuthCredentials(
      prisma, session, this.emailTokens, this.logger,
    );
    this.account = new AuthAccount(prisma, session, customers);
  }

  // Delegates: public API unchanged; implementation lives in the
  // credentials / email-tokens / account collaborators wired above.

  async register(
    dto: RegisterDto,
    meta: { userAgent?: string; ipAddress?: string } = {},
  ): Promise<{ user: PublicUser; tokens: AuthTokens }> {
    return this.credentials.register(dto, meta);
  }

  async login(
    dto: LoginDto,
    meta: { userAgent?: string; ipAddress?: string },
  ): Promise<{ user: PublicUser; tokens: AuthTokens }> {
    return this.credentials.login(dto, meta);
  }

  async refresh(
    refreshToken: string,
    meta: { userAgent?: string; ipAddress?: string },
  ): Promise<AuthTokens> {
    return this.credentials.refresh(refreshToken, meta);
  }

  async logout(userId: string, refreshToken?: string): Promise<{ loggedOut: true }> {
    return this.credentials.logout(userId, refreshToken);
  }

  async forgotPassword(emailRaw: string): Promise<{ message: string }> {
    return this.emailTokens.forgotPassword(emailRaw);
  }

  async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    return this.emailTokens.resetPassword(token, newPassword);
  }

  async verifyEmail(token: string): Promise<{ message: string }> {
    return this.emailTokens.verifyEmail(token);
  }

  async resendVerification(userId: string): Promise<{ message: string }> {
    return this.emailTokens.resendVerification(userId);
  }

  async me(user: AuthenticatedUser): Promise<PublicUser> {
    return this.account.me(user);
  }

  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<PublicUser> {
    return this.account.updateProfile(userId, dto);
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    return this.account.changePassword(userId, dto);
  }

  async deleteMe(
    userId: string,
    password: string,
  ): Promise<{ deleted: true; anonymized: true; message: string }> {
    return this.account.deleteMe(userId, password);
  }
}
