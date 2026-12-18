import type { RoleName } from '@prisma/client';

/** Shape attached to `request.user` by AuthGuard (loaded fresh from DB). */
export interface AuthenticatedUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string | null;
  role: RoleName;
  roles: RoleName[];
  permissions: string[];
  status: string;
}

export interface RequestWithUser {
  user?: AuthenticatedUser;
  requestId?: string;
  headers: Record<string, string | string[] | undefined>;
}
