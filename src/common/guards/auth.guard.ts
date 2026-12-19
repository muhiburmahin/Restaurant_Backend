import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AppError, ErrorCodes } from '../errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import type { AuthenticatedUser, RequestWithUser } from '../utils/authenticated-user.util';
import type { Env } from '../../config/env.schema';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: string;
  type: 'access';
  iat?: number;
  exp?: number;
  /** Millisecond passwordChangedAt stamp at issuance (see AuthService). */
  pwdAt?: number;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      // @Public + @RequirePermissions is a conflict; PermissionsGuard (next
      // in the chain) fails it closed, so do not authenticate here either
      // way — just pass through to that check.
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const header = request.headers['authorization'];
    // RFC 7235: the auth scheme is case-insensitive ("bearer" from
    // some clients/proxies previously 401'd). One or more spaces.
    const bearer =
      typeof header === 'string'
        ? /^Bearer +(.+)$/i.exec(header.trim())
        : null;
    const token = bearer?.[1]?.trim() ? bearer[1].trim() : null;
    if (!token) {
      throw new AppError(
        ErrorCodes.UNAUTHORIZED,
        'Authentication is required. Send an Authorization: Bearer <access token> header.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, {
        secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
        algorithms: ['HS256'],
        clockTolerance: 30,
      });
    } catch {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Access token is invalid or expired. Refresh the session and try again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (
      payload.type !== 'access' ||
      typeof payload.sub !== 'string' ||
      !payload.sub
    ) {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Access token is invalid.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const user = await this.prisma.user.findFirst({
      where: { id: payload.sub, deletedAt: null },
      select: {
        id: true, email: true, firstName: true, lastName: true,
        role: true, status: true, suspendedAt: true,
        passwordChangedAt: true,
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
    if (!user) {
      throw new AppError(
        ErrorCodes.UNAUTHORIZED,
        'Account no longer exists.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Access token is invalid.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (
      user.passwordChangedAt &&
      payload.pwdAt !== user.passwordChangedAt.getTime()
    ) {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'Access token was issued before the password changed. Log in again.',
        HttpStatus.UNAUTHORIZED,
      );
    }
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
    if (user.status === 'INVITED') {
      throw new AppError(
        ErrorCodes.ACCOUNT_SUSPENDED,
        'This account has not been activated yet. Use the invitation link sent to your email.',
        HttpStatus.FORBIDDEN,
      );
    }

    // Dual role source consistency: UserRole rows are authoritative when
    // present; the scalar User.role is only a fallback for accounts with no
    // rows yet (never let a stale scalar grant a role the rows removed).
    const roles = user.userRoles.map((ur) => ur.role.name);
    const effectiveRole =
      roles.length === 0 ? user.role : roles.includes(user.role) ? user.role : roles[0]!;
    if (roles.length === 0) roles.push(user.role);
    const permissions = [
      ...new Set(
        user.userRoles.flatMap((ur) =>
          ur.role.rolePermissions.map((rp) => rp.permission.key),
        ),
      ),
    ];

    const authUser: AuthenticatedUser = {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: effectiveRole,
      roles,
      permissions,
      status: user.status,
    };
    request.user = authUser;
    return true;
  }
}
