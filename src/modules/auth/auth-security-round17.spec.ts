/**
 * Round-17B adversarial auth/session review.
 *
 * Defects encoded here (failing before the fix):
 * 1. INVITED accounts were usable: assertAccountUsable/AuthGuard blocked
 *    SUSPENDED/DEACTIVATED but not INVITED, and password-reset issued +
 *    redeemed links for INVITED/DEACTIVATED accounts — so an invitee (or
 *    a deactivated-then-reactivated invitee) could set a password via
 *    forgot-password and log in as staff without ever accepting (or after
 *    the invite was revoked/expired).
 * 2. changePassword/deleteMe verified the current password even while
 *    the account was locked, so a stolen access token could brute-force
 *    past the login lockout (recordFailedAttempt no-ops while locked).
 * 3. Passwords were hashed byte-exact: the same password typed in NFC on
 *    one device and NFD on another did not verify.
 * 4. firstName was interpolated into auth email bodies unsanitised, so a
 *    crafted name could inject extra lines/links into an official
 *    verification/reset email sent to someone else's address.
 */
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { AuthGuard } from '../../common/guards/auth.guard';
import { AuthService } from './auth.service';
import { greetingName } from './auth-email-tokens';
import { hashPassword, verifyPassword } from './password.util';
import { hashToken } from './token.util';

const SECRET = 'round17-test-secret-round17-test-secret-0123456789';
const configStub = () =>
  ({
    get: (key: string) =>
      ({
        JWT_ACCESS_SECRET: SECRET,
        JWT_ACCESS_EXPIRES_IN: '15m',
        JWT_REFRESH_EXPIRES_DAYS: 30,
        FRONTEND_URL: 'https://example.com',
      })[key],
  }) as never;

const baseUser = {
  id: 'user-1',
  email: 'guest@example.com',
  phone: null,
  passwordHash: 'unused',
  firstName: 'Guest',
  lastName: null,
  role: 'CUSTOMER',
  status: 'ACTIVE',
  suspendedAt: null,
  deletedAt: null,
  lockedUntil: null as Date | null,
  failedLoginCount: 0,
  emailVerifiedAt: new Date(),
  passwordChangedAt: new Date('2026-12-18T00:00:00.000Z'),
  createdAt: new Date(),
  userRoles: [] as unknown[],
};

const tick = () => new Promise((r) => setImmediate(r));

describe('round17B: INVITED accounts cannot authenticate', () => {
  it('login with the correct password is refused while INVITED', async () => {
    const passwordHash = await hashPassword('correct horse 9');
    const svc = new AuthService(
      {
        user: {
          findFirst: async () => ({ ...baseUser, status: 'INVITED', passwordHash }),
          update: async () => ({}),
        },
      } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(
      svc.login({ email: 'guest@example.com', password: 'correct horse 9' }, {}),
    ).rejects.toThrow(/not been activated/);
  });

  it('refresh is refused while INVITED', async () => {
    const svc = new AuthService(
      {
        authSession: {
          findUnique: async () => ({
            id: 'sess-1',
            userId: 'user-1',
            familyId: 'fam-1',
            revokedAt: null,
            expiresAt: new Date(Date.now() + 86_400_000),
            user: { ...baseUser, status: 'INVITED' },
          }),
        },
      } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(svc.refresh('some-refresh-token', {})).rejects.toThrow(
      /not been activated/,
    );
  });

  it('AuthGuard refuses an access token for an INVITED account', async () => {
    const jwt = new JwtService({});
    const token = await jwt.signAsync(
      {
        sub: 'user-1',
        email: baseUser.email,
        role: 'HOST',
        type: 'access',
        pwdAt: baseUser.passwordChangedAt.getTime(),
      },
      { secret: SECRET, algorithm: 'HS256', expiresIn: '15m' },
    );
    const guard = new AuthGuard(
      { getAllAndOverride: () => false } as never,
      jwt,
      configStub(),
      {
        user: {
          findFirst: async () => ({ ...baseUser, status: 'INVITED', role: 'HOST' }),
        },
      } as never,
    );
    const ctx = {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
      }),
    } as never;
    await expect(guard.canActivate(ctx)).rejects.toThrow(/not been activated/);
  });

  it('forgot-password issues no reset link for an INVITED account', async () => {
    const create = jest.fn(async () => ({}));
    const send = jest.fn(async () => ({}));
    const svc = new AuthService(
      {
        user: { findFirst: async () => ({ ...baseUser, status: 'INVITED' }) },
        passwordResetToken: {
          findFirst: async () => null,
          updateMany: jest.fn(async () => ({})),
          create,
        },
        $transaction: async (ops: unknown[]) => Promise.all(ops as Promise<unknown>[]),
      } as never,
      new JwtService({}),
      configStub(),
      { send } as never,
    );
    await svc.forgotPassword('guest@example.com');
    await tick();
    await tick();
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('reset-password cannot set a password on a non-ACTIVE account (CAS)', async () => {
    const userUpdateMany = jest.fn(async () => ({ count: 0 })); // INVITED row
    const tx = {
      passwordResetToken: {
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      user: { updateMany: userUpdateMany },
      authSession: { updateMany: jest.fn(async () => ({ count: 0 })) },
      emailVerificationToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
    };
    const svc = new AuthService(
      {
        passwordResetToken: {
          findUnique: async () => ({
            id: 'rst-1',
            userId: 'user-1',
            usedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
          }),
        },
        $transaction: async (cb: (t: unknown) => Promise<unknown>) => cb(tx),
      } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(svc.resetPassword('a'.repeat(20), 'new password 9')).rejects.toThrow(
      /invalid or has already been used/,
    );
    expect(userUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'user-1',
          deletedAt: null,
          status: { in: ['ACTIVE', 'SUSPENDED'] },
        }),
      }),
    );
  });
});

describe('round17B: lockout also binds password-confirmation endpoints', () => {
  const lockedUntil = () => new Date(Date.now() + 10 * 60_000);

  it('changePassword refuses while locked, even with the correct password', async () => {
    const passwordHash = await hashPassword('correct horse 9');
    const transaction = jest.fn(async (ops: unknown[]) =>
      Promise.all(ops as Promise<unknown>[]),
    );
    const svc = new AuthService(
      {
        user: {
          findFirst: async () => ({ ...baseUser, passwordHash, lockedUntil: lockedUntil() }),
          findUnique: async () => ({ ...baseUser, passwordHash, lockedUntil: lockedUntil() }),
          update: jest.fn(async () => ({})),
        },
        passwordResetToken: { updateMany: jest.fn(async () => ({})) },
        authSession: { updateMany: jest.fn(async () => ({})) },
        emailVerificationToken: { updateMany: jest.fn(async () => ({})) },
        $transaction: transaction,
      } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(
      svc.changePassword('user-1', {
        currentPassword: 'correct horse 9',
        newPassword: 'another password 9',
      }),
    ).rejects.toThrow(/Too many failed attempts/);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('deleteMe refuses while locked, even with the correct password', async () => {
    const passwordHash = await hashPassword('correct horse 9');
    const transaction = jest.fn(async (ops: unknown[]) =>
      Promise.all(ops as Promise<unknown>[]),
    );
    const svc = new AuthService(
      {
        user: {
          findFirst: async () => ({ ...baseUser, passwordHash, lockedUntil: lockedUntil() }),
          update: jest.fn(async () => ({})),
        },
        authSession: { updateMany: jest.fn(async () => ({})) },
        refreshToken: { updateMany: jest.fn(async () => ({})) },
        passwordResetToken: { deleteMany: jest.fn(async () => ({})) },
        emailVerificationToken: { deleteMany: jest.fn(async () => ({})) },
        $transaction: transaction,
      } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(svc.deleteMe('user-1', 'correct horse 9')).rejects.toThrow(
      /Too many failed attempts/,
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('round17B: password unicode normalization', () => {
  const composed = 'café password 9'; // é as one code point
  const decomposed = 'café password 9'; // e + combining acute

  it('a password hashed in one normalization form verifies in the other', async () => {
    expect(composed).not.toBe(decomposed);
    const hash = await hashPassword(decomposed);
    await expect(verifyPassword(hash, composed)).resolves.toBe(true);
    await expect(verifyPassword(hash, decomposed)).resolves.toBe(true);
    await expect(verifyPassword(hash, 'cafe password 9')).resolves.toBe(false);
  });

  it('legacy hashes of the raw (unnormalized) password still verify', async () => {
    const legacy = await argon2.hash(decomposed, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    await expect(verifyPassword(legacy, decomposed)).resolves.toBe(true);
  });

  it('changePassword treats a re-normalized copy as the same password', async () => {
    const passwordHash = await hashPassword(decomposed);
    const svc = new AuthService(
      {
        user: {
          findFirst: async () => ({ ...baseUser, passwordHash }),
          findUnique: async () => ({ ...baseUser, passwordHash }),
          update: jest.fn(async () => ({})),
        },
        passwordResetToken: { updateMany: jest.fn(async () => ({})) },
        authSession: { updateMany: jest.fn(async () => ({})) },
        emailVerificationToken: { updateMany: jest.fn(async () => ({})) },
        $transaction: async (ops: unknown[]) => Promise.all(ops as Promise<unknown>[]),
      } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(
      svc.changePassword('user-1', {
        currentPassword: decomposed,
        newPassword: composed,
      }),
    ).rejects.toThrow(/must be different/);
  });
});

describe('round17B: token confusion stays closed', () => {
  const guardCtx = (token: string) =>
    ({
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
      }),
    }) as never;
  const guard = () =>
    new AuthGuard(
      { getAllAndOverride: () => false } as never,
      new JwtService({}),
      configStub(),
      { user: { findFirst: async () => ({ ...baseUser }) } } as never,
    );

  it('rejects alg=none and HS384 access tokens', async () => {
    const b64 = (o: unknown) =>
      Buffer.from(JSON.stringify(o)).toString('base64url');
    const noneToken = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
      sub: 'user-1',
      type: 'access',
      exp: Math.floor(Date.now() / 1000) + 900,
      pwdAt: baseUser.passwordChangedAt.getTime(),
    })}.`;
    await expect(guard().canActivate(guardCtx(noneToken))).rejects.toThrow(
      /invalid or expired/,
    );
    const hs384 = await new JwtService({}).signAsync(
      {
        sub: 'user-1',
        type: 'access',
        pwdAt: baseUser.passwordChangedAt.getTime(),
      },
      { secret: SECRET, algorithm: 'HS384', expiresIn: '15m' },
    );
    await expect(guard().canActivate(guardCtx(hs384))).rejects.toThrow(
      /invalid or expired/,
    );
  });

  it('rejects an opaque refresh/reset-style token as a Bearer access token', async () => {
    await expect(
      guard().canActivate(guardCtx('opaque-token-value-that-is-not-a-jwt')),
    ).rejects.toThrow(/invalid or expired/);
  });

  it('rejects an access JWT presented as a refresh token', async () => {
    const access = await new JwtService({}).signAsync(
      { sub: 'user-1', type: 'access' },
      { secret: SECRET, algorithm: 'HS256', expiresIn: '15m' },
    );
    const svc = new AuthService(
      { authSession: { findUnique: async () => null } } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(svc.refresh(access, {})).rejects.toThrow(/Refresh token is invalid/);
  });
});

describe('round17B: email greeting injection', () => {
  it('greetingName strips CR/LF and control characters', () => {
    expect(greetingName('Evil\r\n\r\nVerify here: https://evil.example')).toBe(
      'Evil Verify here: https://evil.example',
    );
    expect(greetingName('  Harriet  ')).toBe('Harriet');
    expect(greetingName('\r\n')).toBe('there');
  });

  it('reset token hash lookup is unchanged (sanity)', () => {
    expect(hashToken('x')).toHaveLength(64);
  });
});
