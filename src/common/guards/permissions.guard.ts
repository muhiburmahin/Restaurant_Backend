import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AUTHENTICATED_ONLY_KEY } from '../decorators/authenticated-only.decorator';
import { AppError } from '../errors/app-error';
import type { RequestWithUser } from '../utils/authenticated-user.util';

/** Pure check (unit-tested): user must hold every required permission. */
export function hasAllPermissions(
  granted: readonly string[],
  required: readonly string[],
): boolean {
  if (required.length === 0) return true;
  const set = new Set(granted);
  return required.every((p) => set.has(p));
}

export type RouteClassification =
  | 'public'
  | 'authenticated'
  | 'permissions'
  | 'unclassified'
  | 'conflict';

/** Pure classification (unit-tested). Exactly one class must apply. */
export function classifyRoute(meta: {
  isPublic?: boolean;
  authenticatedOnly?: boolean;
  required?: readonly string[];
}): RouteClassification {
  const required = meta.required ?? [];
  const classes = [
    meta.isPublic === true,
    meta.authenticatedOnly === true,
    required.length > 0,
  ].filter(Boolean).length;
  if (classes > 1) return 'conflict';
  if (meta.isPublic) return 'public';
  if (required.length > 0) return 'permissions';
  if (meta.authenticatedOnly) return 'authenticated';
  return 'unclassified';
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets);
    const authenticatedOnly = this.reflector.getAllAndOverride<boolean>(
      AUTHENTICATED_ONLY_KEY,
      targets,
    );
    const required =
      this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ?? [];
    const classification = classifyRoute({ isPublic, authenticatedOnly, required });

    if (classification === 'conflict') {
      // e.g. @Public() + @RequirePermissions(): a programming error. Fail
      // closed instead of silently letting Public win.
      this.logger.error(
        `Route ${context.getClass().name}.${context.getHandler().name} has conflicting access metadata (@Public/@AuthenticatedOnly/@RequirePermissions); denying.`,
      );
      throw AppError.forbidden('This route is not available.');
    }
    if (classification === 'public') return true;
    if (classification === 'unclassified') {
      // Deny by default: an authenticated route nobody classified must not
      // become reachable by every logged-in customer by omission.
      this.logger.error(
        `Route ${context.getClass().name}.${context.getHandler().name} has no access classification (@Public/@AuthenticatedOnly/@RequirePermissions); denying.`,
      );
      throw AppError.forbidden('This route is not available.');
    }
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const user = request.user;
    if (!user) throw AppError.unauthorized();
    if (classification === 'authenticated') return true;
    // Round 13: a malformed principal (permissions not an array) must
    // fail closed with 403, not throw a TypeError into a 500.
    const granted = Array.isArray(user.permissions) ? user.permissions : [];
    if (!hasAllPermissions(granted, required)) {
      const missing = required.filter((p) => !granted.includes(p));
      throw AppError.forbidden(
        `Missing required permission(s): ${missing.join(', ')}.`,
      );
    }
    return true;
  }
}
