/**
 * DELETE auth/me (round-4 S1): password confirmation, anonymize via the
 * shared customer scrub (which revokes every session), staff refused,
 * and the no-CustomersModule fallback still revokes sessions/tokens.
 */
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { hashPassword } from './password.util';

const configStub = () =>
  ({ get: (key: string) => (key === 'JWT_ACCESS_SECRET' ? 'x'.repeat(40) : undefined) }) as never;

async function makeService(opts: {
  role?: string;
  roleRows?: string[];
  withCustomers?: boolean;
}) {
  const passwordHash = await hashPassword('correct horse 9');
  const user = {
    id: 'user-a',
    email: 'alex@example.com',
    phone: '+12125550123',
    firstName: 'Alex',
    lastName: 'Morgan',
    role: opts.role ?? 'CUSTOMER',
    status: 'ACTIVE',
    passwordHash,
    deletedAt: null,
    userRoles: (opts.roleRows ?? ['CUSTOMER']).map((name) => ({ role: { name } })),
  };
  const prisma = {
    user: {
      findFirst: jest.fn(async () => user),
      findUnique: jest.fn(async () => ({ failedLoginCount: 1, lockedUntil: null })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    authSession: { updateMany: jest.fn(async () => ({ count: 2 })) },
    refreshToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
    passwordResetToken: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    emailVerificationToken: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    $transaction: jest.fn(async (ops: unknown[]) =>
      Promise.all(ops as Promise<unknown>[]),
    ),
  };
  const customers = {
    adminAnonymize: jest.fn(async () => ({
      id: 'user-a',
      anonymized: true,
      resumed: false,
      scrubbedCounts: {},
    })),
  };
  const service = new AuthService(
    prisma as never,
    new JwtService({}),
    configStub(),
    { send: async () => ({}) } as never,
    opts.withCustomers === false ? undefined : (customers as never),
  );
  return { service, prisma, customers };
}

describe('deleteMe', () => {
  it('correct password anonymizes via the shared scrub (sessions revoked there)', async () => {
    const { service, customers } = await makeService({});
    const out = await service.deleteMe('user-a', 'correct horse 9');
    expect(out).toEqual({
      deleted: true,
      anonymized: true,
      message:
        'Your account has been deleted and you have been signed out everywhere.',
    });
    expect(customers.adminAnonymize).toHaveBeenCalledWith(
      'user-a',
      'Self-service account deletion',
      'user-a',
    );
  });

  it('wrong password deletes nothing and counts toward lockout', async () => {
    const { service, prisma, customers } = await makeService({});
    await expect(service.deleteMe('user-a', 'wrong horse 9')).rejects.toThrow(
      /Password is incorrect/,
    );
    expect(customers.adminAnonymize).not.toHaveBeenCalled();
    // recordFailedAttempt ran (conditional increment).
    expect(prisma.user.updateMany).toHaveBeenCalled();
  });

  it('staff accounts are refused even with the correct password', async () => {
    const { service, customers } = await makeService({
      role: 'ADMIN',
      roleRows: ['ADMIN'],
    });
    await expect(service.deleteMe('user-a', 'correct horse 9')).rejects.toThrow(
      /Staff accounts cannot be deleted/,
    );
    expect(customers.adminAnonymize).not.toHaveBeenCalled();
  });

  it('fallback without CustomersModule scrubs identity and revokes sessions/tokens', async () => {
    const { service, prisma } = await makeService({ withCustomers: false });
    const out = await service.deleteMe('user-a', 'correct horse 9');
    expect(out.deleted).toBe(true);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-a' },
        data: expect.objectContaining({
          email: 'deleted-user-a@anonymized.emberandoak.local',
          phone: null,
          passwordHash: '!',
          status: 'DEACTIVATED',
        }),
      }),
    );
    expect(prisma.authSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-a', revokedAt: null },
      data: expect.objectContaining({ revokedReason: 'account-deleted' }),
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    expect(prisma.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-a' },
    });
    expect(prisma.emailVerificationToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-a' },
    });
  });
});
