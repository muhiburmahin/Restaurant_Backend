/**
 * Staff context service — loads a staff member with their roles and protects
 * the last owner from being removed or locked out.
 */
import type { Prisma, RoleName } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { isUniqueViolation } from '../audit-logs/shared.util';
import { ROLE_DESCRIPTIONS, ROLE_PERMISSIONS } from '../auth/permissions';
import {
  STAFF_INCLUDE, effectiveRoles, isStaffRoles, primaryRole,
  type StaffRow,
} from './staff-roles';

/**
 * Shared staff persistence/presentation helpers: row loading,
 * owner-guard lock/count, role-row provisioning, staff view,
 * audit snapshot and unique-violation mapping.
 * Composed by StaffService (the facade); not a Nest provider, so
 * module wiring is unchanged. Stateless: every method takes its
 * db/tx handle from the caller, exactly as before the split.
 */
export class StaffContextService {
  // ---------------------------------------------------------------- helpers
  async loadStaff(
    db: PrismaService | Prisma.TransactionClient,
    id: string,
  ): Promise<StaffRow> {
    const user = await db.user.findFirst({
      where: { id, deletedAt: null },
      include: STAFF_INCLUDE,
    });
    if (!user || !isStaffRoles(effectiveRoles(user))) {
      throw AppError.notFound('Staff member');
    }
    return user;
  }

  /** Serialise owner-removal checks so two admins cannot race past the
   * last-owner guard (transaction-scoped advisory lock, as gift-cards do). */
  async lockOwnerGuard(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff:owner-guard'))`;
  }

  async countActiveOwners(
    tx: Prisma.TransactionClient,
  ): Promise<number> {
    return tx.user.count({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        OR: [
          { userRoles: { some: { role: { name: 'OWNER' } } } },
          { role: 'OWNER', userRoles: { none: {} } },
        ],
      },
    });
  }

  /**
   * Resolve role rows, creating + grant-syncing any that are missing so a
   * role assigned before seeding still carries its catalogue permissions
   * (AuthGuard reads grants from the DB). Only adds missing grants.
   */
  async ensureRoles(
    tx: Prisma.TransactionClient,
    names: readonly RoleName[],
  ): Promise<Map<RoleName, string>> {
    const ids = new Map<RoleName, string>();
    for (const name of names) {
      const role = await tx.role.upsert({
        where: { name },
        update: {},
        create: {
          name,
          displayName: name.charAt(0) + name.slice(1).toLowerCase(),
          description: ROLE_DESCRIPTIONS[name],
          isSystem: true,
        },
        include: { _count: { select: { rolePermissions: true } } },
      });
      ids.set(name, role.id);
      if (role._count.rolePermissions === 0 && ROLE_PERMISSIONS[name].length > 0) {
        for (const key of ROLE_PERMISSIONS[name]) {
          const dot = key.lastIndexOf('.');
          const permission = await tx.permission.upsert({
            where: { key },
            update: {},
            create: {
              key,
              resource: dot > 0 ? key.slice(0, dot) : key,
              action: dot > 0 ? key.slice(dot + 1) : '',
            },
          });
          await tx.rolePermission.upsert({
            where: {
              roleId_permissionId: { roleId: role.id, permissionId: permission.id },
            },
            update: {},
            create: { roleId: role.id, permissionId: permission.id },
          });
        }
      }
    }
    return ids;
  }

  toStaffView(user: StaffRow, pendingInviteExpiresAt: Date | null = null) {
    const roles = effectiveRoles(user);
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      firstName: user.firstName,
      lastName: user.lastName,
      roles,
      primaryRole: primaryRole(roles),
      status: user.status,
      emailVerified: Boolean(user.emailVerifiedAt),
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      staffProfile: user.staffProfile,
      pendingInviteExpiresAt,
    };
  }

  snapshot(user: StaffRow) {
    return {
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      roles: effectiveRoles(user),
      status: user.status,
      staffProfile: user.staffProfile,
    };
  }

  mapUniqueViolation(err: unknown): unknown {
    if (!isUniqueViolation(err)) return err;
    const target = (err as { meta?: { target?: unknown } }).meta?.target;
    const fields = Array.isArray(target) ? target.join(',') : String(target ?? '');
    if (fields.includes('email')) {
      return AppError.conflict('An account with this email already exists.');
    }
    if (fields.includes('phone')) {
      return AppError.conflict('An account with this phone number already exists.');
    }
    if (fields.includes('employeeCode')) {
      return AppError.conflict('employeeCode is already assigned to another staff member.');
    }
    return AppError.conflict('This staff member conflicts with an existing record.');
  }
}
