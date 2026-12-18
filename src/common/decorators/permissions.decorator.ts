import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '../../modules/auth/permissions';

export const PERMISSIONS_KEY = 'requiredPermissions';
/**
 * Require ALL listed granular permissions, e.g.
 * @RequirePermissions('reservations.read'). Typed against the catalogue so
 * a typo is a compile error, not a silently-ungrantable route.
 */
export const RequirePermissions = (
  ...permissions: PermissionKey[]
): MethodDecorator & ClassDecorator => SetMetadata(PERMISSIONS_KEY, permissions);
