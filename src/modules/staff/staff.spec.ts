import 'reflect-metadata';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { hasAllPermissions } from '../../common/guards/permissions.guard';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ROLE_PERMISSIONS } from '../auth/permissions';
import { hashToken } from '../auth/token.util';
import {
  AdminRolesController,
  AdminStaffController,
  PublicStaffInvitesController,
} from './staff.controller';
import { StaffListQueryDto } from './staff.dto';
import {
  assertDeactivateAllowed,
  assertReactivateAllowed,
  assertRoleChangeAllowed,
  StaffService,
} from './staff.service';

const owner: AuthenticatedUser = {
  id: 'owner-1',
  email: 'owner@example.com',
  firstName: 'Olivia',
  lastName: 'Owner',
  role: 'OWNER',
  roles: ['OWNER'],
  permissions: [...ROLE_PERMISSIONS.OWNER],
  status: 'ACTIVE',
};
const admin: AuthenticatedUser = {
  ...owner,
  id: 'admin-1',
  email: 'admin@example.com',
  role: 'ADMIN',
  roles: ['ADMIN'],
  permissions: [...ROLE_PERMISSIONS.ADMIN],
};

function staffRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'staff-1',
    email: 'host@example.com',
    phone: null,
    firstName: 'Harriet',
    lastName: 'Host',
    role: 'HOST',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    lastLoginAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    userRoles: [{ role: { name: 'HOST' } }],
    staffProfile: {
      jobTitle: 'Host',
      department: 'FRONT_OF_HOUSE',
      employeeCode: 'EO-010',
      locationId: null,
      isActive: true,
      hiredAt: null,
    },
    ...overrides,
  };
}

/** Typed Prisma fake: delegates record calls with inspectable args. */
interface FakeData {
  action: string; status: string; tokenHash: string; passwordHash: string;
  payload: { tokenDelivered?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}
interface FakeCallArg {
  where: Record<string, unknown>;
  data: FakeData;
  [key: string]: unknown;
}
type FakeDelegateFn = jest.Mock<Promise<unknown>, [FakeCallArg]>;
type Delegate<Methods extends string> = Record<Methods, FakeDelegateFn>;
interface PrismaFake {
  $transaction: jest.Mock<Promise<unknown>, [(tx: PrismaFake) => unknown]>;
  $executeRaw: FakeDelegateFn;
  user: Delegate<'findMany' | 'findFirst' | 'findUnique' | 'count' | 'create' | 'update' | 'updateMany'>;
  userRole: Delegate<'createMany' | 'deleteMany' | 'groupBy'>;
  role: Delegate<'upsert' | 'findMany'>;
  permission: Delegate<'upsert'>;
  rolePermission: Delegate<'upsert'>;
  staffProfile: Delegate<'findUnique' | 'upsert' | 'updateMany'>;
  location: Delegate<'findFirst'>;
  invitation: Delegate<'create' | 'updateMany' | 'findFirst' | 'findMany' | 'findUnique'>;
  authSession: Delegate<'updateMany'>;
  refreshToken: Delegate<'updateMany'>;
  passwordResetToken: Delegate<'updateMany'>;
  emailVerificationToken: Delegate<'updateMany'>;
  auditLog: Delegate<'create'>;
  outboxEvent: Delegate<'update'>;
}

/** Prisma mock where $transaction runs the callback against the same mock. */
function makeService() {
  const prisma: PrismaFake = {
    $transaction: jest.fn(async (cb: (tx: PrismaFake) => unknown) => cb(prisma)),
    $executeRaw: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => 1),
    user: {
      findMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => []),
      findFirst: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => staffRow()),
      findUnique: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => null),
      count: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => 1),
      create: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ id: 'staff-1' })),
      update: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => staffRow()),
      updateMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })),
    },
    userRole: {
      createMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })),
      deleteMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })),
      groupBy: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => []),
    },
    role: {
      upsert: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ id: 'role-1', _count: { rolePermissions: 5 } })),
      findMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => []),
    },
    permission: { upsert: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ id: 'perm-1' })) },
    rolePermission: { upsert: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({})) },
    staffProfile: {
      findUnique: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => null),
      upsert: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({})),
      updateMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })),
    },
    location: { findFirst: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ id: 'loc-1' })) },
    invitation: {
      create: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ id: 'inv-1' })),
      updateMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })),
      findFirst: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => null),
      findMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => []),
      findUnique: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => null),
    },
    authSession: { updateMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 3 })) },
    refreshToken: { updateMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })) },
    passwordResetToken: { updateMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })) },
    emailVerificationToken: { updateMany: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ count: 1 })) },
    auditLog: { create: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({ id: 'audit-1' })) },
    outboxEvent: { update: jest.fn<Promise<unknown>, [FakeCallArg]>(async () => ({})) },
  };
  const email = { send: jest.fn(async () => ({ delivered: true, stubbed: false })) };
  const config = { get: jest.fn(() => 'https://example.com') };
  const outbox = {
    registerHandler: jest.fn(),
    enqueue: jest.fn(async (..._args: unknown[]) => undefined),
  };
  const service = new StaffService(
    prisma as never,
    email as never,
    config as never,
    outbox as never,
  );
  return { service, prisma, email, outbox };
}

describe('permission gating (route metadata)', () => {
  const perms = (ctrl: object, handler: string) =>
    Reflect.getMetadata(
      PERMISSIONS_KEY,
      (ctrl as Record<string, unknown>)[handler] as object,
    ) as string[] | undefined;

  it('reads require staff.read, writes require staff.manage', () => {
    for (const h of ['list', 'detail']) {
      expect(perms(AdminStaffController.prototype, h)).toEqual(['staff.read']);
    }
    for (const h of ['roles', 'permissions']) {
      expect(perms(AdminRolesController.prototype, h)).toEqual(['staff.read']);
    }
    for (const h of [
      'create',
      'invite',
      'resendInvite',
      'update',
      'updateRoles',
      'deactivate',
      'reactivate',
    ]) {
      expect(perms(AdminStaffController.prototype, h)).toEqual(['staff.manage']);
    }
  });

  it('invite accept/validate are public (token is the credential)', () => {
    for (const h of ['validate', 'accept']) {
      expect(
        Reflect.getMetadata(
          IS_PUBLIC_KEY,
          (PublicStaffInvitesController.prototype as unknown as Record<string, unknown>)[
            h
          ] as object,
        ),
      ).toBe(true);
    }
  });

  it('role matrix: MANAGER can read staff but not manage; HOST neither', () => {
    expect(hasAllPermissions(ROLE_PERMISSIONS.MANAGER, ['staff.read'])).toBe(true);
    expect(hasAllPermissions(ROLE_PERMISSIONS.MANAGER, ['staff.manage'])).toBe(false);
    expect(hasAllPermissions(ROLE_PERMISSIONS.HOST, ['staff.read'])).toBe(false);
    expect(hasAllPermissions(ROLE_PERMISSIONS.ADMIN, ['staff.manage'])).toBe(true);
  });
});

describe('self-lockout / last-owner guards (pure)', () => {
  it('cannot remove own OWNER role', () => {
    expect(() =>
      assertRoleChangeAllowed({
        actorId: 'o1', actorRoles: ['OWNER'], targetId: 'o1',
        beforeRoles: ['OWNER'], afterRoles: ['ADMIN'], activeOwnerCount: 2,
      }),
    ).toThrow(/own OWNER/);
  });

  it('cannot remove OWNER from the last active owner', () => {
    expect(() =>
      assertRoleChangeAllowed({
        actorId: 'o1', actorRoles: ['OWNER'], targetId: 'o2',
        beforeRoles: ['OWNER'], afterRoles: ['MANAGER'], activeOwnerCount: 1,
      }),
    ).toThrow(/last active owner/);
  });

  it('admin cannot grant OWNER or demote an owner', () => {
    expect(() =>
      assertRoleChangeAllowed({
        actorId: 'a1', actorRoles: ['ADMIN'], targetId: 's1',
        beforeRoles: ['HOST'], afterRoles: ['OWNER'], activeOwnerCount: 1,
      }),
    ).toThrow(/Only an owner can grant/);
    expect(() =>
      assertRoleChangeAllowed({
        actorId: 'a1', actorRoles: ['ADMIN'], targetId: 'o1',
        beforeRoles: ['OWNER'], afterRoles: ['ADMIN'], activeOwnerCount: 2,
      }),
    ).toThrow(/Only an owner can remove/);
  });

  it('cannot deactivate yourself or the last owner; admin cannot deactivate an owner', () => {
    expect(() =>
      assertDeactivateAllowed({
        actorId: 'o1', actorRoles: ['OWNER'], targetId: 'o1',
        targetRoles: ['OWNER'], activeOwnerCount: 2,
      }),
    ).toThrow(/your own account/);
    expect(() =>
      assertDeactivateAllowed({
        actorId: 'o1', actorRoles: ['OWNER'], targetId: 'o2',
        targetRoles: ['OWNER'], activeOwnerCount: 1,
      }),
    ).toThrow(/last active owner/);
    expect(() =>
      assertDeactivateAllowed({
        actorId: 'a1', actorRoles: ['ADMIN'], targetId: 'o1',
        targetRoles: ['OWNER'], activeOwnerCount: 2,
      }),
    ).toThrow(/Only an owner can deactivate/);
  });

  it('round17B: admin cannot reactivate an owner (mirrors deactivate)', () => {
    expect(() =>
      assertReactivateAllowed({
        actorId: 'a1', actorRoles: ['ADMIN'], targetId: 'o1',
        targetRoles: ['OWNER'],
      }),
    ).toThrow(/Only an owner can reactivate/);
    expect(() =>
      assertReactivateAllowed({
        actorId: 'o2', actorRoles: ['OWNER'], targetId: 'o1',
        targetRoles: ['OWNER'],
      }),
    ).not.toThrow();
    expect(() =>
      assertReactivateAllowed({
        actorId: 'a1', actorRoles: ['ADMIN'], targetId: 's1',
        targetRoles: ['HOST'],
      }),
    ).not.toThrow();
  });

  it('ordinary role change / deactivation passes', () => {
    expect(() =>
      assertRoleChangeAllowed({
        actorId: 'a1', actorRoles: ['ADMIN'], targetId: 's1',
        beforeRoles: ['HOST'], afterRoles: ['MANAGER'], activeOwnerCount: 1,
      }),
    ).not.toThrow();
    expect(() =>
      assertDeactivateAllowed({
        actorId: 'a1', actorRoles: ['ADMIN'], targetId: 's1',
        targetRoles: ['HOST'], activeOwnerCount: 1,
      }),
    ).not.toThrow();
  });
});

describe('StaffService (mocked Prisma)', () => {
  it('list applies search/filter/pagination and returns page meta', async () => {
    const { service, prisma } = makeService();
    prisma.user.findMany.mockResolvedValue([staffRow()]);
    prisma.user.count.mockResolvedValue(1);
    const q = Object.assign(new StaffListQueryDto(), {
      page: 1, limit: 20, search: 'harriet', role: 'HOST', status: 'ACTIVE',
    });
    const result = await service.list(q);
    expect(result.meta).toMatchObject({ page: 1, limit: 20, total: 1, totalPages: 1 });
    expect(result.items[0]).toMatchObject({ email: 'host@example.com', roles: ['HOST'] });
    const where = prisma.user.findMany.mock.calls[0]![0]!.where;
    expect(JSON.stringify(where)).toContain('harriet');
    expect(JSON.stringify(where)).toContain('HOST');
  });

  it('invite creates INVITED user, token only in outbox payload, hashed at rest, audited', async () => {
    const { service, prisma, outbox, email } = makeService();
    prisma.user.findFirst.mockResolvedValue(
      staffRow({ status: 'INVITED', emailVerifiedAt: null }),
    );
    const result = await service.invite(owner, {
      email: 'Host@Example.com',
      firstName: 'Harriet',
      roles: ['HOST'],
    });
    expect(result.status).toBe('INVITED');
    expect(result.promotedExistingAccount).toBe(false);
    // No plaintext credential in the response.
    expect(JSON.stringify(result)).not.toMatch(/token|password/i);
    expect(email.send).not.toHaveBeenCalled(); // delivery is via outbox
    const enqueueArgs = outbox.enqueue.mock.calls[0]![1] as { eventType: string; payload: { token: string } };
    expect(enqueueArgs.eventType).toBe('staff.invited');
    const token = enqueueArgs.payload.token as string;
    expect(token.length).toBeGreaterThanOrEqual(40);
    const invitationData = prisma.invitation.create.mock.calls[0]![0]!.data;
    expect(invitationData.tokenHash).toBe(hashToken(token));
    expect(invitationData.tokenHash).not.toContain(token);
    const userData = prisma.user.create.mock.calls[0]![0]!.data;
    expect(userData.status).toBe('INVITED');
    expect(userData.passwordHash).toMatch(/^\$argon2id\$/);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'staff.invite', actorId: owner.id }),
      }),
    );
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(token);
  });

  it('invite rejects existing staff and OWNER grants by non-owners', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValue(staffRow());
    await expect(
      service.invite(owner, { email: 'host@example.com', firstName: 'H', roles: ['HOST'] }),
    ).rejects.toThrow(/already belongs to a staff member/);
    await expect(
      service.invite(admin, { email: 'new@example.com', firstName: 'N', roles: ['OWNER'] }),
    ).rejects.toThrow(/Only an owner can grant/);
  });

  it('outbox handler emails the token then strips it from the stored payload', async () => {
    const { service, prisma, email, outbox } = makeService();
    // Round 55B: recipient derives from the aggregate User row,
    // not the payload email/firstName below.
    prisma.user.findUnique.mockResolvedValue({
      email: 'host@example.com', firstName: 'Harriet', deletedAt: null,
    });
    prisma.invitation.findFirst.mockResolvedValue({
      id: 'inv-1', email: 'host@example.com',
    });
    service.onModuleInit();
    const handler = outbox.registerHandler.mock.calls[0][1] as (
      e: unknown,
    ) => Promise<void>;
    await handler({
      id: 'evt-1',
      aggregateType: 'User',
      aggregateId: 'staff-1',
      eventType: 'staff.invited',
      payload: { email: 'host@example.com', firstName: 'Harriet', token: 'sekrit-token' },
    });
    expect(email.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'host@example.com',
        text: expect.stringContaining('/staff/accept-invite?token=sekrit-token'),
      }),
    );
    // Round 37C: strip via raw SQL so updatedAt (the outbox claim
    // fence) is not bumped; a Prisma update broke completion CAS.
    expect(prisma.outboxEvent.update).not.toHaveBeenCalled();
    const rawArgs = prisma.$executeRaw.mock.calls[0] as unknown[];
    expect(JSON.stringify(rawArgs)).not.toContain('sekrit-token');
    expect(JSON.stringify(rawArgs)).toContain('tokenDelivered');
  });

  it('accept invite sets password, activates, revokes sessions, audits', async () => {
    const { service, prisma } = makeService();
    prisma.invitation.findUnique.mockResolvedValue({
      id: 'inv-1',
      email: 'host@example.com',
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 60_000),
    });
    prisma.user.findFirst.mockResolvedValue(
      staffRow({ status: 'INVITED', emailVerifiedAt: null }),
    );
    const result = await service.acceptInvite({
      token: 'a'.repeat(20),
      password: 'correct horse 9',
    });
    expect(result.roles).toEqual(['HOST']);
    // Round-11: activation is a CAS updateMany (status must still be INVITED).
    expect(prisma.user.updateMany.mock.calls[0]![0]!.where).toMatchObject({
      status: 'INVITED',
    });
    const userUpdate = prisma.user.updateMany.mock.calls[0]![0]!.data;
    expect(userUpdate.status).toBe('ACTIVE');
    expect(userUpdate.passwordHash).toMatch(/^\$argon2id\$/);
    expect(prisma.authSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ revokedReason: 'staff-invite-accepted' }),
      }),
    );
    // Round 18A: legacy refreshToken rows are revoked too, like
    // authSession/reset/verify (a pre-promotion customer refresh
    // token must not survive into the staff account).
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'staff-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.auditLog.create.mock.calls[0]![0]!.data.action).toBe(
      'staff.invite_accept',
    );
  });

  it('expired invite token is rejected with TOKEN_EXPIRED', async () => {
    const { service, prisma } = makeService();
    prisma.invitation.findUnique.mockResolvedValue({
      id: 'inv-1',
      email: 'host@example.com',
      status: 'PENDING',
      expiresAt: new Date(Date.now() - 1000),
    });
    await expect(service.validateInvite('a'.repeat(20))).rejects.toMatchObject({
      code: 'TOKEN_EXPIRED',
    });
  });

  it('updateRoles: self OWNER removal and last-owner removal are blocked before any write', async () => {
    const { service, prisma } = makeService();
    prisma.user.findFirst.mockResolvedValue(
      staffRow({ id: owner.id, role: 'OWNER', userRoles: [{ role: { name: 'OWNER' } }] }),
    );
    await expect(service.updateRoles(owner, owner.id, ['ADMIN'])).rejects.toThrow(
      /own OWNER/,
    );
    prisma.user.findFirst.mockResolvedValue(
      staffRow({ id: 'owner-2', role: 'OWNER', userRoles: [{ role: { name: 'OWNER' } }] }),
    );
    prisma.user.count.mockResolvedValue(1); // sole active owner
    await expect(service.updateRoles(owner, 'owner-2', ['MANAGER'])).rejects.toThrow(
      /last active owner/,
    );
    expect(prisma.userRole.deleteMany).not.toHaveBeenCalled();
  });

  it('deactivate revokes sessions/tokens/invites and audits', async () => {
    const { service, prisma } = makeService();
    prisma.user.findFirst
      .mockResolvedValueOnce(staffRow())
      .mockResolvedValueOnce(staffRow({ status: 'DEACTIVATED' }));
    const result = await service.deactivate(admin, 'staff-1');
    expect(result.status).toBe('DEACTIVATED');
    expect(result.revokedSessionCount).toBe(3);
    expect(prisma.authSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'staff-1', revokedAt: null },
      data: { revokedAt: expect.any(Date), revokedReason: 'staff-deactivated' },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalled();
    expect(prisma.invitation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'REVOKED' }),
      }),
    );
    // Round 17B: passwordChangedAt is bumped so access tokens minted
    // before deactivation stay dead after a later reactivation (the
    // AuthGuard pwdAt check), instead of reviving within their TTL.
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { status: 'DEACTIVATED', passwordChangedAt: expect.any(Date) },
    });
    expect(prisma.auditLog.create.mock.calls[0]![0]!.data.action).toBe(
      'staff.deactivate',
    );
  });

  it('deactivate self is blocked', async () => {
    const { service, prisma } = makeService();
    prisma.user.findFirst.mockResolvedValue(
      staffRow({ id: admin.id, role: 'ADMIN', userRoles: [{ role: { name: 'ADMIN' } }] }),
    );
    await expect(service.deactivate(admin, admin.id)).rejects.toThrow(
      /your own account/,
    );
    expect(prisma.authSession.updateMany).not.toHaveBeenCalled();
  });

  it('reactivate of a never-accepted invitee returns to INVITED', async () => {
    const { service, prisma } = makeService();
    prisma.user.findFirst
      .mockResolvedValueOnce(staffRow({ status: 'DEACTIVATED' }))
      .mockResolvedValueOnce(staffRow({ status: 'INVITED' }));
    prisma.invitation.findFirst
      .mockResolvedValueOnce(null) // no ACCEPTED
      .mockResolvedValueOnce({ id: 'inv-1' }); // but was invited
    const result = await service.reactivate(admin, 'staff-1');
    expect(result.status).toBe('INVITED');
    expect(result.needsInviteResend).toBe(true);
    expect(prisma.auditLog.create.mock.calls[0]![0]!.data.action).toBe(
      'staff.reactivate',
    );
  });

  it('round17B: promoting a customer revokes outstanding reset/verify/legacy tokens', async () => {
    const { service, prisma } = makeService();
    // Existing ACTIVE customer being promoted to staff.
    prisma.user.findUnique.mockResolvedValue(
      staffRow({
        id: 'cust-1',
        email: 'cust@example.com',
        role: 'CUSTOMER',
        status: 'ACTIVE',
        suspendedAt: null,
        userRoles: [{ role: { name: 'CUSTOMER' } }],
      }),
    );
    prisma.user.findFirst.mockResolvedValue(
      staffRow({ id: 'cust-1', email: 'cust@example.com', status: 'INVITED' }),
    );
    const result = await service.invite(owner, {
      email: 'cust@example.com',
      firstName: 'Harriet',
      roles: ['HOST'],
    });
    expect(result.promotedExistingAccount).toBe(true);
    // A reset link issued while they were a customer must not survive
    // promotion and set a staff password bypassing invite acceptance.
    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'cust-1', usedAt: null } }),
    );
    expect(prisma.emailVerificationToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'cust-1', usedAt: null } }),
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'cust-1', revokedAt: null } }),
    );
  });

  it('round17B: admin cannot reactivate a deactivated owner', async () => {
    const { service, prisma } = makeService();
    prisma.user.findFirst.mockResolvedValue(
      staffRow({
        id: 'owner-2',
        role: 'OWNER',
        status: 'DEACTIVATED',
        userRoles: [{ role: { name: 'OWNER' } }],
      }),
    );
    await expect(service.reactivate(admin, 'owner-2')).rejects.toThrow(
      /Only an owner can reactivate/,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('round17B: invite email greeting cannot inject extra lines', async () => {
    const { service, prisma, email, outbox } = makeService();
    // Round 55B: greeting name derives from the aggregate User
    // row (payload firstName is ignored); sanitisation applies
    // to the row value exactly as before.
    prisma.user.findUnique.mockResolvedValue({
      email: 'host@example.com',
      firstName: 'Evil\r\n\r\nPay here: https://evil.example',
      deletedAt: null,
    });
    prisma.invitation.findFirst.mockResolvedValue({
      id: 'inv-2', email: 'host@example.com',
    });
    service.onModuleInit();
    const handler = outbox.registerHandler.mock.calls[0][1] as (
      e: unknown,
    ) => Promise<void>;
    await handler({
      id: 'evt-2',
      aggregateType: 'User',
      aggregateId: 'staff-1',
      eventType: 'staff.invited',
      payload: {
        email: 'host@example.com',
        firstName: 'Evil\r\n\r\nPay here: https://evil.example',
        token: 'sekrit-token',
      },
    });
    const sent = email.send.mock.calls as unknown as Array<[{ text: string }]>;
    const text = sent[0]![0].text;
    expect(text.startsWith('Hi Evil Pay here: https://evil.example,')).toBe(true);
    expect(text).not.toContain('\r');
  });

  it('catalogues render from code when DB is unseeded', async () => {
    const { service } = makeService();
    const roles = await service.rolesCatalogue();
    const ownerRole = roles.items.find((r) => r.name === 'OWNER');
    expect(ownerRole?.permissions).toContain('staff.manage');
    expect(ownerRole?.assignableToStaff).toBe(true);
    expect(roles.items.find((r) => r.name === 'CUSTOMER')?.assignableToStaff).toBe(false);
    const permissions = await service.permissionsCatalogue();
    const staffManage = permissions.items.find((p) => p.key === 'staff.manage');
    expect(staffManage).toMatchObject({ resource: 'staff', action: 'manage' });
    expect(staffManage?.roles).toEqual(expect.arrayContaining(['OWNER', 'ADMIN']));
    expect(staffManage?.roles).not.toContain('MANAGER');
  });
});
