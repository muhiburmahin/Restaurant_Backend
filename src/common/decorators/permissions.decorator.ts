import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '../../modules/auth/permissions';

export const PERMISSIONS_KEY = 'requiredPermissions';
export const RequirePermissions = (
  ...permissions: PermissionKey[]
): MethodDecorator & ClassDecorator => SetMetadata(PERMISSIONS_KEY, permissions);
