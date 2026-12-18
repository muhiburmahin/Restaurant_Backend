import type { Prisma, RoleName } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { validationError } from '../audit-logs/shared.util';
import { DAY_MS } from '../auth/token.util';

export const STAFF_INVITED_EVENT = 'staff.invited';
/** Set-password invite links live 72h (longer than a 1h password reset:
 * the invitee may not check email the same day; resend issues a fresh one). */
export const STAFF_INVITE_TTL_MS = 3 * DAY_MS;

/** Highest-privilege first; the first role present becomes User.role. */
export const ROLE_PRIORITY: RoleName[] = [
  'OWNER',
  'ADMIN',
  'MANAGER',
  'HOST',
  'KITCHEN',
  'STAFF',
  'CUSTOMER',
];

export const STAFF_INCLUDE = {
  userRoles: { include: { role: { select: { name: true } } } },
  staffProfile: {
    select: {
      jobTitle: true,
      department: true,
      employeeCode: true,
      locationId: true,
      isActive: true,
      hiredAt: true,
    },
  },
} satisfies Prisma.UserInclude;

export type StaffRow = Prisma.UserGetPayload<{ include: typeof STAFF_INCLUDE }>;

/** Effective roles, mirroring AuthGuard: UserRole rows win over the scalar. */
export function effectiveRoles(user: {
  role: RoleName;
  userRoles: Array<{ role: { name: RoleName } }>;
}): RoleName[] {
  const roles = user.userRoles.map((ur) => ur.role.name);
  return roles.length > 0 ? roles : [user.role];
}

export function isStaffRoles(roles: readonly RoleName[]): boolean {
  return roles.some((r) => r !== 'CUSTOMER');
}

export function primaryRole(roles: readonly RoleName[]): RoleName {
  return ROLE_PRIORITY.find((r) => roles.includes(r)) ?? 'STAFF';
}

// ------------------------------------------------------------- pure guards
// Exported for unit tests; the service feeds them DB-loaded facts.

export function assertGrantOwnerAllowed(
  actorRoles: readonly RoleName[],
  granted: readonly RoleName[],
): void {
  if (granted.includes('OWNER') && !actorRoles.includes('OWNER')) {
    throw AppError.forbidden('Only an owner can grant the OWNER role.');
  }
}

export function assertRoleChangeAllowed(params: {
  actorId: string;
  actorRoles: readonly RoleName[];
  targetId: string;
  beforeRoles: readonly RoleName[];
  afterRoles: readonly RoleName[];
  activeOwnerCount: number;
  /** Last-owner guard only bites when the target is an ACTIVE owner. */
  targetStatus?: string;
}): void {
  const { actorId, actorRoles, targetId, beforeRoles, afterRoles } = params;
  if (afterRoles.length === 0 || !isStaffRoles(afterRoles)) {
    throw validationError(
      'roles must contain at least one staff role. Deactivate the staff member instead of removing every role.',
      'roles',
    );
  }
  const hadOwner = beforeRoles.includes('OWNER');
  const keepsOwner = afterRoles.includes('OWNER');
  if (!hadOwner && keepsOwner) assertGrantOwnerAllowed(actorRoles, afterRoles);
  if (hadOwner && !keepsOwner) {
    if (actorId === targetId) {
      throw AppError.forbidden(
        'You cannot remove your own OWNER role. Ask another owner to do it.',
      );
    }
    if (!actorRoles.includes('OWNER')) {
      throw AppError.forbidden('Only an owner can remove the OWNER role.');
    }
    if ((params.targetStatus ?? 'ACTIVE') === 'ACTIVE' && params.activeOwnerCount <= 1) {
      throw AppError.conflict(
        'This is the last active owner. Grant OWNER to another staff member first.',
      );
    }
  }
}

/**
 * Round 17B: reactivation mirrors deactivation — only an owner may
 * reactivate an owner. Without this, an admin could undo an
 * owner-imposed deactivation of another owner (deactivate/resend-invite
 * already had the owner-only rule; reactivate was the odd one out).
 */
export function assertReactivateAllowed(params: {
  actorId: string;
  actorRoles: readonly RoleName[];
  targetId: string;
  targetRoles: readonly RoleName[];
}): void {
  if (
    params.targetRoles.includes('OWNER') &&
    !params.actorRoles.includes('OWNER')
  ) {
    throw AppError.forbidden('Only an owner can reactivate an owner.');
  }
}

export function assertDeactivateAllowed(params: {
  actorId: string;
  actorRoles: readonly RoleName[];
  targetId: string;
  targetRoles: readonly RoleName[];
  activeOwnerCount: number;
  targetStatus?: string;
}): void {
  if (params.actorId === params.targetId) {
    throw AppError.forbidden('You cannot deactivate your own account.');
  }
  if (params.targetRoles.includes('OWNER')) {
    if (!params.actorRoles.includes('OWNER')) {
      throw AppError.forbidden('Only an owner can deactivate an owner.');
    }
    if ((params.targetStatus ?? 'ACTIVE') === 'ACTIVE' && params.activeOwnerCount <= 1) {
      throw AppError.conflict(
        'This is the last active owner and cannot be deactivated. Grant OWNER to another staff member first.',
      );
    }
  }
}
