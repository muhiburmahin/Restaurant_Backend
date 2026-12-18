/**
 * Staff admin service — admins list, view, change, deactivate and reactivate
 * staff, and see the roles/permissions catalogue.
 */
import type { Prisma, RoleName } from '@prisma/client';
import { parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import { validationError, writeAudit } from '../audit-logs/shared.util';
import {
  PERMISSIONS, ROLE_DESCRIPTIONS, ROLE_NAMES, ROLE_PERMISSIONS,
} from '../auth/permissions';
import type {
  StaffListQueryDto, StaffRoleName, UpdateStaffDto,
} from './staff.dto';
import {
  STAFF_INCLUDE, assertDeactivateAllowed, assertReactivateAllowed,
  assertRoleChangeAllowed,
  effectiveRoles, primaryRole, type StaffRow,
} from './staff-roles';
import { StaffContextService } from './staff-context.service';

/**
 * Staff administration: list/detail, profile + role edits,
 * deactivate/reactivate and the roles/permissions catalogue.
 * Composed by StaffService.
 */
export class StaffAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: StaffContextService,
  ) {}

  // ------------------------------------------------------------------- list
  async list(q: StaffListQueryDto) {
    const search = q.search?.trim();
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      AND: [
        // Staff = non-customer scalar OR a non-customer role row (the two
        // sources can drift; never hide a row an admin may need to fix).
        {
          OR: [
            { role: { not: 'CUSTOMER' } },
            { userRoles: { some: { role: { name: { not: 'CUSTOMER' } } } } },
          ],
        },
        ...(q.role
          ? [
              {
                OR: [
                  { userRoles: { some: { role: { name: q.role } } } },
                  { role: q.role, userRoles: { none: {} } },
                ],
              } satisfies Prisma.UserWhereInput,
            ]
          : []),
        ...(q.status ? [{ status: q.status }] : []),
        ...(search
          ? [
              {
                OR: [
                  { email: { contains: search, mode: 'insensitive' as const } },
                  { firstName: { contains: search, mode: 'insensitive' as const } },
                  { lastName: { contains: search, mode: 'insensitive' as const } },
                  { phone: { contains: search } },
                  {
                    staffProfile: {
                      OR: [
                        { employeeCode: { contains: search, mode: 'insensitive' as const } },
                        { jobTitle: { contains: search, mode: 'insensitive' as const } },
                      ],
                    },
                  },
                ],
              } satisfies Prisma.UserWhereInput,
            ]
          : []),
      ],
    };
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: parseSort(q.sort, [
          'createdAt',
          'firstName',
          'lastName',
          'email',
          'lastLoginAt',
        ]),
        skip: q.skip,
        take: q.take,
        include: STAFF_INCLUDE,
      }),
      this.prisma.user.count({ where }),
    ]);
    // Invitation links to a user by email only (no FK), so pending-invite
    // expiry is one batch lookup, not an include.
    const pending = items.length
      ? await this.prisma.invitation.findMany({
          where: {
            email: { in: items.map((u) => u.email) },
            status: 'PENDING',
          },
          orderBy: { createdAt: 'desc' },
          select: { email: true, expiresAt: true },
        })
      : [];
    const expiryByEmail = new Map<string, Date>();
    for (const inv of pending) {
      if (!expiryByEmail.has(inv.email)) expiryByEmail.set(inv.email, inv.expiresAt);
    }
    return paginate(
      items.map((u) => this.context.toStaffView(u, expiryByEmail.get(u.email) ?? null)),
      total,
      q.page,
      q.limit,
    );
  }

  async detail(id: string) {
    const user = await this.context.loadStaff(this.prisma, id);
    // Round-31C: only permission keys are read from this row.
    const withPerms = await this.prisma.user.findUnique({
      where: { id },
      select: {
        userRoles: {
          select: {
            role: {
              select: {
                rolePermissions: {
                  select: { permission: { select: { key: true } } },
                },
              },
            },
          },
        },
      },
    });
    const permissions = [
      ...new Set(
        (withPerms?.userRoles ?? []).flatMap((ur) =>
          ur.role.rolePermissions.map((rp) => rp.permission.key),
        ),
      ),
    ].sort();
    const pendingInvite = await this.prisma.invitation.findFirst({
      where: { email: user.email, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      select: { expiresAt: true },
    });
    return {
      ...this.context.toStaffView(user, pendingInvite?.expiresAt ?? null),
      permissions,
    };
  }

  // ------------------------------------------------------------------ edit
  async update(actor: AuthenticatedUser, id: string, dto: UpdateStaffDto, ip?: string) {
    const fields = [
      'firstName',
      'lastName',
      'phone',
      'roles',
      'jobTitle',
      'department',
      'locationId',
      'employeeCode',
    ] as const;
    if (!fields.some((f) => dto[f] !== undefined)) {
      throw validationError('Provide at least one field to update.', 'body');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.roles !== undefined) await this.context.lockOwnerGuard(tx);
        const before = await this.context.loadStaff(tx, id);
        const beforeRoles = effectiveRoles(before);

        if (dto.phone) {
          const phoneOwner = await tx.user.findUnique({
            where: { phone: dto.phone },
            select: { id: true },
          });
          if (phoneOwner && phoneOwner.id !== id) {
            throw AppError.conflict('An account with this phone number already exists.');
          }
        }
        if (dto.locationId) {
          const location = await tx.location.findFirst({
            where: { id: dto.locationId, deletedAt: null },
            select: { id: true },
          });
          if (!location) {
            throw validationError('locationId does not match an existing location.', 'locationId');
          }
        }
        if (dto.employeeCode) {
          const codeOwner = await tx.staffProfile.findUnique({
            where: { employeeCode: dto.employeeCode },
            select: { userId: true },
          });
          if (codeOwner && codeOwner.userId !== id) {
            throw AppError.conflict('employeeCode is already assigned to another staff member.');
          }
        }

        let afterRoles = beforeRoles;
        if (dto.roles !== undefined) {
          afterRoles = await this.replaceRoles(tx, actor, before, dto.roles);
        }
        await tx.user.update({
          where: { id },
          data: {
            ...(dto.firstName !== undefined
              ? { firstName: dto.firstName.trim() }
              : {}),
            ...(dto.lastName !== undefined
              ? { lastName: dto.lastName.trim() }
              : {}),
            ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
          },
        });
        const profileFields = {
          ...(dto.jobTitle !== undefined ? { jobTitle: dto.jobTitle } : {}),
          ...(dto.department !== undefined ? { department: dto.department } : {}),
          ...(dto.locationId !== undefined ? { locationId: dto.locationId } : {}),
          ...(dto.employeeCode !== undefined
            ? { employeeCode: dto.employeeCode }
            : {}),
        };
        if (Object.keys(profileFields).length > 0) {
          await tx.staffProfile.upsert({
            where: { userId: id },
            update: profileFields,
            create: { userId: id, ...profileFields },
          });
        }
        const view = this.context.toStaffView(await this.context.loadStaff(tx, id));
        await writeAudit(tx, {
          actorId: actor.id,
          action: 'staff.update',
          entityType: 'User',
          entityId: id,
          before: this.context.snapshot(before),
          after: { ...view, roles: afterRoles },
          ipAddress: ip ?? null,
        });
        return view;
      });
    } catch (err) {
      throw this.context.mapUniqueViolation(err);
    }
  }

  async updateRoles(
    actor: AuthenticatedUser,
    id: string,
    rolesInput: StaffRoleName[],
    ip?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.context.lockOwnerGuard(tx);
      const before = await this.context.loadStaff(tx, id);
      const afterRoles = await this.replaceRoles(tx, actor, before, rolesInput);
      const view = this.context.toStaffView(await this.context.loadStaff(tx, id));
      await writeAudit(tx, {
        actorId: actor.id,
        action: 'staff.roles_update',
        entityType: 'User',
        entityId: id,
        before: { roles: effectiveRoles(before), status: before.status },
        after: { roles: afterRoles, status: before.status },
        ipAddress: ip ?? null,
      });
      return view;
    });
  }

  /** Guard + swap the full role set. Caller holds the owner-guard lock. */
  private async replaceRoles(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedUser,
    target: StaffRow,
    rolesInput: StaffRoleName[],
  ): Promise<RoleName[]> {
    const afterRoles = [...new Set(rolesInput)] as RoleName[];
    const beforeRoles = effectiveRoles(target);
    assertRoleChangeAllowed({
      actorId: actor.id,
      actorRoles: actor.roles,
      targetId: target.id,
      beforeRoles,
      afterRoles,
      activeOwnerCount: await this.context.countActiveOwners(tx),
      targetStatus: target.status,
    });
    const roleIds = await this.context.ensureRoles(tx, afterRoles);
    await tx.userRole.deleteMany({ where: { userId: target.id } });
    await tx.userRole.createMany({
      data: afterRoles.map((name) => ({
        userId: target.id,
        roleId: roleIds.get(name)!,
        assignedById: actor.id,
      })),
    });
    await tx.user.update({
      where: { id: target.id },
      data: { role: primaryRole(afterRoles) },
    });
    return afterRoles;
  }

  // ------------------------------------------------------ deactivate/reactivate
  async deactivate(actor: AuthenticatedUser, id: string, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.context.lockOwnerGuard(tx);
      const before = await this.context.loadStaff(tx, id);
      if (before.status === 'DEACTIVATED') {
        throw AppError.conflict('This staff member is already deactivated.');
      }
      assertDeactivateAllowed({
        actorId: actor.id,
        actorRoles: actor.roles,
        targetId: id,
        targetRoles: effectiveRoles(before),
        activeOwnerCount: await this.context.countActiveOwners(tx),
        targetStatus: before.status,
      });
      await tx.user.update({
        where: { id },
        // Round 17B: bump passwordChangedAt so access tokens minted
        // before deactivation fail AuthGuard's pwdAt check forever —
        // otherwise reactivating within the token TTL revived them
        // even though every refresh session was revoked.
        data: { status: 'DEACTIVATED', passwordChangedAt: new Date() },
      });
      await tx.staffProfile.updateMany({
        where: { userId: id },
        data: { isActive: false },
      });
      // Kill every live credential: refresh sessions, legacy refresh
      // tokens, outstanding reset/verification links and pending invites.
      // AuthGuard also rejects DEACTIVATED users, so unexpired access
      // tokens die on their next request.
      const sessions = await tx.authSession.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'staff-deactivated' },
      });
      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.emailVerificationToken.updateMany({
        where: { userId: id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.invitation.updateMany({
        where: { email: before.email, status: 'PENDING' },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      const view = this.context.toStaffView(await this.context.loadStaff(tx, id));
      await writeAudit(tx, {
        actorId: actor.id,
        action: 'staff.deactivate',
        entityType: 'User',
        entityId: id,
        before: this.context.snapshot(before),
        after: { ...view, revokedSessionCount: sessions.count },
        ipAddress: ip ?? null,
      });
      return { ...view, revokedSessionCount: sessions.count };
    });
  }

  async reactivate(actor: AuthenticatedUser, id: string, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.context.loadStaff(tx, id);
      if (before.status !== 'DEACTIVATED') {
        throw AppError.conflict(
          `Only a DEACTIVATED staff member can be reactivated; this account is ${before.status}.`,
        );
      }
      // Round 17B: only an owner reactivates an owner (see staff-roles).
      assertReactivateAllowed({
        actorId: actor.id,
        actorRoles: actor.roles,
        targetId: id,
        targetRoles: effectiveRoles(before),
      });
      // An invitee who never accepted goes back to INVITED (their old
      // invite was revoked on deactivate, so the admin must resend);
      // everyone else returns straight to ACTIVE.
      const accepted = await tx.invitation.findFirst({
        where: { email: before.email, status: 'ACCEPTED' },
        select: { id: true },
      });
      const everInvited = await tx.invitation.findFirst({
        where: { email: before.email },
        select: { id: true },
      });
      const status = everInvited && !accepted ? 'INVITED' : 'ACTIVE';
      await tx.user.update({ where: { id }, data: { status } });
      await tx.staffProfile.updateMany({
        where: { userId: id },
        data: { isActive: true },
      });
      const view = this.context.toStaffView(await this.context.loadStaff(tx, id));
      await writeAudit(tx, {
        actorId: actor.id,
        action: 'staff.reactivate',
        entityType: 'User',
        entityId: id,
        before: this.context.snapshot(before),
        after: view,
        ipAddress: ip ?? null,
      });
      return { ...view, needsInviteResend: status === 'INVITED' };
    });
  }

  // -------------------------------------------------------------- catalogue
  async rolesCatalogue() {
    const [dbRoles, counts] = await Promise.all([
      this.prisma.role.findMany({
        include: {
          rolePermissions: { include: { permission: { select: { key: true } } } },
        },
      }),
      this.prisma.userRole.groupBy({
        by: ['roleId'],
        where: { user: { deletedAt: null, status: 'ACTIVE' } },
        _count: { _all: true },
      }),
    ]);
    const countByRoleId = new Map(counts.map((c) => [c.roleId, c._count._all]));
    const items = ROLE_NAMES.map((name) => {
      const row = dbRoles.find((r) => r.name === name);
      const dbPermissions = row?.rolePermissions.map((rp) => rp.permission.key) ?? [];
      return {
        name,
        displayName:
          row?.displayName ?? name.charAt(0) + name.slice(1).toLowerCase(),
        description: row?.description ?? ROLE_DESCRIPTIONS[name],
        isSystem: row?.isSystem ?? true,
        assignableToStaff: name !== 'CUSTOMER',
        // DB grants are authoritative once seeded; code catalogue is the
        // fallback so the admin UI can render before seeding.
        permissions: (dbPermissions.length > 0
          ? dbPermissions
          : [...ROLE_PERMISSIONS[name]]
        ).sort(),
        activeUserCount: row ? (countByRoleId.get(row.id) ?? 0) : 0,
      };
    });
    return { items };
  }

  async permissionsCatalogue() {
    const roles = await this.rolesCatalogue();
    const items = PERMISSIONS.map((key) => {
      const dot = key.lastIndexOf('.');
      return {
        key,
        resource: dot > 0 ? key.slice(0, dot) : key,
        action: dot > 0 ? key.slice(dot + 1) : '',
        roles: roles.items
          .filter((r) => r.permissions.includes(key))
          .map((r) => r.name),
      };
    });
    return { items };
  }
}
