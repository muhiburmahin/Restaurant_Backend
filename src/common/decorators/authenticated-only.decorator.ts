import { SetMetadata } from '@nestjs/common';

export const AUTHENTICATED_ONLY_KEY = 'authenticatedOnly';
/**
 * Classify a route as "any authenticated user" (own-account endpoints that
 * check ownership in the service, not staff permissions). Every route must
 * be classified exactly one way — @Public(), @AuthenticatedOnly(), or
 * @RequirePermissions(...) — or PermissionsGuard fails closed (403).
 */
export const AuthenticatedOnly = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHENTICATED_ONLY_KEY, true);
