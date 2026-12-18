/**
 * Round-3 adversarial security review invariants (2026-12-18), plus the
 * round-4 fixes for the eight defects round 3 encoded as
 * `test.failing` (orders/reservations limiters, menu 86 permission +
 * imageUrl scheme, orders optional-auth, careers availability cap, SMS
 * stub logging, reviews phone proof). All are now ordinary passing
 * tests in the final describe block.
 */
import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { validate } from 'class-validator';
import { AuthGuard } from '../../common/guards/auth.guard';
import { canonicalStringify } from '../../common/idempotency/idempotency';
import { redactString } from '../../common/logging/json-logger';
import {
  assertPublicHttpUrl,
  csvSafeCell,
  isNonPublicIp,
} from '../../common/utils/security.util';
import { parseCorsOrigins, validateEnv } from '../../config/env.schema';
import { SmsService } from '../../integrations/sms/sms.service';
import { AuthService } from '../auth/auth.service';
import { hashPassword } from '../auth/password.util';
import { ROLE_PERMISSIONS } from '../auth/permissions';
import { ApplyDto } from '../careers/careers.service';
import {
  MediaService,
  isPrivateAsset,
  stripImageMetadata,
} from '../media/media.service';
import { AdminMenuController } from '../menu/menu.controller';
import { CreateMenuItemDto } from '../menu/dto';
import { OrdersService } from '../orders/orders.service';
import { resolveOptionalAuthUserId } from '../orders/optional-auth';
import { ReviewsService } from '../reviews/reviews.service';
import { CodeAttemptLimiter } from '../reservations/code-attempt-limiter';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';

const SECRET = 'round3-test-secret-round3-test-secret-0123456789';
const configStub = (values: Record<string, unknown> = {}) =>
  ({
    get: (key: string) =>
      ({
        JWT_ACCESS_SECRET: SECRET,
        JWT_ACCESS_EXPIRES_IN: '15m',
        JWT_REFRESH_EXPIRES_DAYS: 30,
        MAX_UPLOAD_MB: 10,
        FRONTEND_URL: 'https://example.com',
        ...values,
      })[key],
  }) as never;

const baseUser = {
  id: 'user-1',
  email: 'guest@example.com',
  phone: '+12125550123',
  passwordHash: 'unused',
  firstName: 'Guest',
  lastName: null,
  role: 'CUSTOMER',
  status: 'ACTIVE',
  suspendedAt: null,
  deletedAt: null,
  lockedUntil: null,
  failedLoginCount: 0,
  emailVerifiedAt: new Date(),
  passwordChangedAt: new Date('2026-12-18T00:00:00.000Z'),
  createdAt: new Date(),
  userRoles: [],
};

// ------------------------------------------------------------ JWT / pwdAt
describe('round3: access-token password-change invalidation', () => {
  const jwt = new JwtService({});
  const guardWith = () =>
    new AuthGuard(
      { getAllAndOverride: () => false } as never,
      jwt,
      configStub(),
      { user: { findFirst: async () => ({ ...baseUser }) } } as never,
    );
  const ctx = (token: string) =>
    ({
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
      }),
    }) as never;
  const sign = (extra: Record<string, unknown>) =>
    jwt.signAsync(
      { sub: 'user-1', email: baseUser.email, role: 'CUSTOMER', type: 'access', ...extra },
      { secret: SECRET, algorithm: 'HS256', expiresIn: '15m' },
    );

  it('accepts a token whose pwdAt matches the account stamp', async () => {
    const token = await sign({ pwdAt: baseUser.passwordChangedAt.getTime() });
    await expect(guardWith().canActivate(ctx(token))).resolves.toBe(true);
  });

  it('rejects a token minted 500ms before the password change (no iat slack)', async () => {
    const token = await sign({ pwdAt: baseUser.passwordChangedAt.getTime() - 500 });
    await expect(guardWith().canActivate(ctx(token))).rejects.toThrow(/password changed/);
  });

  it('rejects legacy tokens without pwdAt when a stamp exists', async () => {
    const token = await sign({});
    await expect(guardWith().canActivate(ctx(token))).rejects.toThrow(/password changed/);
  });
});

// ------------------------------------------------------- login timing/lock
describe('round3: login failure timing + lockout', () => {
  it('unknown email and wrong password both pay the constant failure delay', async () => {
    const passwordHash = await hashPassword('correct horse 9');
    const mk = (user: unknown) =>
      new AuthService(
        {
          user: {
            findFirst: async () => user,
            updateMany: async () => ({ count: 1 }),
            findUnique: async () => ({ failedLoginCount: 1, lockedUntil: null }),
            update: async () => ({}),
          },
        } as never,
        new JwtService({}),
        configStub(),
        { send: async () => ({}) } as never,
      );
    for (const svc of [mk(null), mk({ ...baseUser, passwordHash })]) {
      const started = Date.now();
      await expect(
        svc.login({ email: 'guest@example.com', password: 'wrong horse 9' }, {}),
      ).rejects.toThrow(/incorrect/);
      // Previously only the existing-account path delayed (existence oracle).
      expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    }
  });

  it('wrong guesses while locked do not extend the lock', async () => {
    const passwordHash = await hashPassword('correct horse 9');
    const lockedUntil = new Date(Date.now() + 10 * 60_000);
    const update = jest.fn(async () => ({}));
    const svc = new AuthService(
      {
        user: {
          findFirst: async () => ({ ...baseUser, passwordHash, lockedUntil }),
          updateMany: async () => ({ count: 0 }), // conditional increment refused
          findUnique: async () => ({ failedLoginCount: 5, lockedUntil }),
          update,
        },
      } as never,
      new JwtService({}),
      configStub(),
      { send: async () => ({}) } as never,
    );
    await expect(
      svc.login({ email: 'guest@example.com', password: 'wrong horse 9' }, {}),
    ).rejects.toThrow(/incorrect/);
    expect(update).not.toHaveBeenCalled(); // no lockedUntil re-extension
  });
});

// ------------------------------------------------- reset/verify email abuse
describe('round3: token-email cooldown', () => {
  const tick = () => new Promise((r) => setImmediate(r));
  it('forgot-password does not re-issue/invalidate within the cooldown', async () => {
    const create = jest.fn(async () => ({}));
    const send = jest.fn(async () => ({}));
    const svc = new AuthService(
      {
        user: { findFirst: async () => ({ ...baseUser }) },
        passwordResetToken: {
          findFirst: async () => ({ id: 'recent' }),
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
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('forgot-password still issues when no recent token exists', async () => {
    const create = jest.fn(async () => ({}));
    const send = jest.fn(async () => ({}));
    const svc = new AuthService(
      {
        user: { findFirst: async () => ({ ...baseUser }) },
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
    expect(create).toHaveBeenCalled();
    expect(send).toHaveBeenCalled();
  });
});

// ------------------------------------------------------- refresh family cap
describe('round3: refresh-token absolute family lifetime', () => {
  const session = {
    id: 'sess-1',
    userId: 'user-1',
    familyId: 'fam-1',
    revokedAt: null,
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
    user: { ...baseUser },
  };
  const mk = (familyStart: Date, created: Array<Record<string, unknown>>) => {
    const familyRevoke = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      authSession: {
        findUnique: async () => ({ ...session }),
        updateMany: familyRevoke,
      },
      $transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          authSession: {
            aggregate: async () => ({ _min: { createdAt: familyStart } }),
            updateMany: async () => ({ count: 1 }),
            create: async ({ data }: { data: Record<string, unknown> }) => {
              created.push(data);
              return data;
            },
          },
        }),
    };
    return {
      svc: new AuthService(
        prisma as never,
        new JwtService({}),
        configStub(),
        { send: async () => ({}) } as never,
      ),
      familyRevoke,
    };
  };

  it('a family older than 90 days cannot rotate, however fresh the token', async () => {
    const { svc, familyRevoke } = mk(new Date(Date.now() - 91 * 86_400_000), []);
    await expect(svc.refresh('x'.repeat(40), {})).rejects.toThrow(/expired/);
    expect(familyRevoke).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ revokedReason: 'family-lifetime-exceeded' }),
      }),
    );
  });

  it('rotation near the cap does not extend past the family deadline', async () => {
    const created: Array<Record<string, unknown>> = [];
    const start = new Date(Date.now() - 89 * 86_400_000);
    const { svc } = mk(start, created);
    await svc.refresh('x'.repeat(40), {});
    const deadline = start.getTime() + 90 * 86_400_000;
    expect((created[0]!.expiresAt as Date).getTime()).toBeLessThanOrEqual(deadline);
  });
});

// ------------------------------------------------------------------- RBAC
describe('round3: RBAC least privilege', () => {
  it('KITCHEN holds the 86-board permission, not full menu CRUD', () => {
    expect(ROLE_PERMISSIONS.KITCHEN).toContain('menu.availability');
    expect(ROLE_PERMISSIONS.KITCHEN).not.toContain('menu.manage');
  });
});

// ------------------------------------------------------------ SSRF / CSV
describe('round3: SSRF guard + CSV', () => {
  it.each([
    'https://[::ffff:7f00:1]/', // IPv4-mapped loopback
    'https://[::ffff:127.0.0.1]/',
    'https://[fe80::1]/',
    'https://[fd00::1]/',
    'https://[::1]/',
    'https://100.64.0.1/', // CGNAT
    'https://198.18.0.1/', // benchmarking
    'https://224.0.0.1/', // multicast
    'https://localhost./',
    'https://foo.localhost/',
    'https://metadata.google.internal/',
    'https://user:pass@example.com/', // embedded credentials
    'https://0x7f000001/',
    'https://2130706433/',
  ])('blocks %s', (url) => {
    expect(() => assertPublicHttpUrl(url)).toThrow(/not allowed/);
  });

  it('allows ordinary public https URLs', () => {
    expect(assertPublicHttpUrl('https://example.com/resume.pdf').hostname).toBe('example.com');
    expect(isNonPublicIp('8.8.8.8')).toBe(false);
  });

  it('neutralises formulas after leading whitespace and quotes bare CR', () => {
    expect(csvSafeCell(' =2+5')).toBe("' =2+5");
    expect(csvSafeCell('\t@SUM(A1)')).toBe("'\t@SUM(A1)");
    expect(csvSafeCell('a\rb')).toBe('"a\rb"');
  });
});

// ------------------------------------------------------------------- logs
describe('round3: log redaction', () => {
  it('redacts JSON-style and provider secrets in free text', () => {
    const line = redactString(
      '{"refreshToken":"abc123secret","clientSecret":"shh"} ' +
        'key sk_live_1234567890abcdef whsec_1234567890abcdef ' +
        'Authorization: Basic dXNlcjpwYXNz',
    );
    expect(line).not.toContain('abc123secret');
    expect(line).not.toContain('shh');
    expect(line).not.toContain('sk_live_');
    expect(line).not.toContain('whsec_');
    expect(line).not.toContain('dXNlcjpwYXNz');
  });
});

// ------------------------------------------------------------- idempotency
describe('round3: idempotency body hashing', () => {
  it('rejects absurdly nested bodies instead of overflowing the stack', () => {
    const deep: Record<string, unknown> = {};
    let cursor = deep;
    for (let i = 0; i < 200; i++) {
      cursor.next = {};
      cursor = cursor.next as Record<string, unknown>;
    }
    expect(() => canonicalStringify(deep)).toThrow(/nested too deeply/);
    expect(canonicalStringify({ a: { b: [1, 2] } })).toBe('{"a":{"b":[1,2]}}');
  });
});

// -------------------------------------------------------------------- env
describe('round3: production env hardening', () => {
  const prod = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@db.example.com:5432/db',
    JWT_ACCESS_SECRET: 'kX9$mQ2!vR7#zL4&pW8@nB5%tY3^hJ6*',
    GIFT_CARD_HMAC_SECRET: 'aB3$dF6!hJ9#kL2&mN5@pQ8%rS4^tV7*',
    // Round 34A: valid prod also needs public https FRONTEND_URL/CORS.
    FRONTEND_URL: 'https://app.example.com',
    CORS_ORIGINS: 'https://app.example.com',
  };
  it('rejects TRUST_PROXY=true in production (spoofable rate-limit IP)', () => {
    expect(() => validateEnv({ ...prod, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
    expect(validateEnv({ ...prod, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
  });
  it('rejects http FRONTEND_URL / CORS origins in production', () => {
    expect(() => validateEnv({ ...prod, FRONTEND_URL: 'http://example.com' })).toThrow(
      /FRONTEND_URL/,
    );
    expect(() =>
      validateEnv({ ...prod, CORS_ORIGINS: 'http://app.example.com' }),
    ).toThrow(/CORS_ORIGINS/);
    expect(validateEnv({ ...prod, FRONTEND_URL: 'https://example.com' })).toBeTruthy();
  });
  it('normalises trailing slashes in CORS origins', () => {
    expect(parseCorsOrigins('https://example.com/, https://app.example.com')).toEqual([
      'https://example.com',
      'https://app.example.com',
    ]);
  });
});

// ------------------------------------------------------------------ media
describe('round3: media metadata stripping + private assets', () => {
  it('strips JPEG EXIF even when a standalone RST marker precedes APP1', () => {
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xd0]), // SOI + RST0 (no length)
      Buffer.from([0xff, 0xe1, 0x00, 0x08]),
      Buffer.from('Exif\0\0', 'ascii'),
      Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22]),
    ]);
    const out = stripImageMetadata(jpeg, 'image/jpeg');
    expect(out.includes(Buffer.from('Exif'))).toBe(false);
    expect(out.includes(Buffer.from([0xff, 0xd0]))).toBe(true);
  });

  it('strips GIF comment extensions, keeps graphic control', () => {
    const gif = Buffer.concat([
      Buffer.from('GIF89a', 'ascii'),
      Buffer.from([1, 0, 1, 0, 0, 0, 0]), // LSD, no global colour table
      Buffer.from([0x21, 0xf9, 4, 0, 0, 0, 0, 0]), // graphic control
      Buffer.from([0x21, 0xfe, 5]),
      Buffer.from('HELLO', 'ascii'),
      Buffer.from([0, 0x3b]),
    ]);
    const out = stripImageMetadata(gif, 'image/gif');
    expect(out.includes(Buffer.from('HELLO'))).toBe(false);
    expect(out.includes(Buffer.from([0x21, 0xf9]))).toBe(true);
    expect(out[out.length - 1]).toBe(0x3b);
  });

  it('removes WebP EXIF chunk and clears the VP8X feature flags', () => {
    const vp8x = Buffer.concat([
      Buffer.from('VP8X', 'ascii'),
      Buffer.from([10, 0, 0, 0, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ]);
    const exif = Buffer.concat([
      Buffer.from('EXIF', 'ascii'),
      Buffer.from([4, 0, 0, 0]),
      Buffer.from('GPS!', 'ascii'),
    ]);
    const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8x, exif]);
    const webp = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([body.length, 0, 0, 0]),
      body,
    ]);
    const out = stripImageMetadata(webp, 'image/webp');
    expect(out.includes(Buffer.from('GPS!'))).toBe(false);
    expect(out[20]! & 0x0c).toBe(0);
  });

  it('private marker detection is case-insensitive and URL-aware', () => {
    expect(isPrivateAsset({ credit: 'Private:resume', url: '/x' })).toBe(true);
    expect(isPrivateAsset({ credit: null, url: 'private://resume/1' })).toBe(true);
    expect(isPrivateAsset({ credit: 'Jane Doe', url: '/api/v1/public/media/1/file' })).toBe(false);
  });

  it('media list excludes private assets; delete/public-serve refuse them', async () => {
    const findMany = jest.fn(async () => []);
    const prisma = {
      uploadAsset: {
        findMany,
        count: async () => 0,
        findFirst: async () => ({
          id: 'a1',
          credit: 'private:resume',
          url: 'private://resume/a1',
          publicId: 'resumes/a1.pdf',
          fileName: 'cv.pdf',
          mimeType: 'application/pdf',
          deletedAt: null,
        }),
      },
    };
    const svc = new MediaService(prisma as never, {} as never, configStub());
    await svc.list({ page: 1, limit: 20, skip: 0, take: 20 } as never);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: { credit: { startsWith: 'private:', mode: 'insensitive' } },
        }),
      }),
    );
    await expect(svc.delete('a1', 'actor')).rejects.toThrow(/not found/i);
    await expect(svc.getPublicFile('a1')).rejects.toThrow(/not found/i);
  });

  it('public upload cannot spoof the private: credit marker', async () => {
    const svc = new MediaService({} as never, {} as never, configStub());
    const png = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(32),
    ]);
    await expect(
      svc.upload(
        { buffer: png, originalname: 'x.png', mimetype: 'image/png', size: png.length },
        { credit: 'private:resume' },
        'actor',
      ),
    ).rejects.toThrow(/private:/);
  });
});

// ====================================================== ROUND-4 FIXES
// The eight defects below were `test.failing` in round 3 (outside that
// round's ownership). Round 4 fixed each in its owning module; these
// are now ordinary tests. Limiter tests use a stateful in-memory fake
// honouring the same upsert semantics as the SQL (see
// code-attempt-limiter.spec.ts) instead of a discarding mock.
function makeAttemptLimiterPrisma(extra: Record<string, unknown> = {}) {
  const rows = new Map<string, { count: number; resetAt: Date }>();
  return {
    ...extra,
    codeVerificationAttempt: {
      findUnique: async ({ where }: { where: { codeHash: string } }) =>
        rows.get(where.codeHash) ?? null,
      deleteMany: async ({
        where,
      }: {
        where: { codeHash?: string | { not: string }; resetAt?: { lte: Date } };
      }) => {
        let count = 0;
        for (const [hash, row] of rows) {
          const matchHash =
            where.codeHash === undefined ||
            (typeof where.codeHash === 'string'
              ? hash === where.codeHash
              : hash !== where.codeHash.not);
          const matchReset =
            where.resetAt === undefined ||
            row.resetAt.getTime() <= where.resetAt.lte.getTime();
          if (matchHash && matchReset) {
            rows.delete(hash);
            count += 1;
          }
        }
        return { count };
      },
    },
    // Tagged-template raw upsert: values are
    // (id, codeHash, resetAt, now, now, now, resetAt, now).
    $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const [, codeHash, resetAt, now] = values as [string, string, Date, Date];
      const existing = rows.get(codeHash);
      if (!existing || existing.resetAt.getTime() <= now.getTime()) {
        rows.set(codeHash, { count: 1, resetAt });
      } else {
        existing.count += 1;
      }
      return 1;
    },
  };
}

describe('round4: former round-3 defects, now fixed', () => {
  test(
    'orders: sequential EO-ORD code + known phone has a per-code attempt limiter',
    async () => {
      // orders.service.ts findByCodeVerified now shares the DB-backed
      // limiter with reservations (bucketed by code sequence + phone),
      // and new order codes carry an unguessable suffix.
      const svc = new OrdersService(
        makeAttemptLimiterPrisma({
          order: {
            findUnique: async () => ({
              code: 'EO-ORD-1042',
              guestPhone: '+12125550123',
              items: [],
            }),
          },
        }) as never,
        {} as never,
        configStub(),
      );
      let lastError: unknown;
      for (let i = 0; i < 15; i++) {
        lastError = await svc
          .getByCode('EO-ORD-1042', '+19999999999')
          .catch((e: unknown) => e);
      }
      expect((lastError as { getStatus?: () => number }).getStatus?.()).toBe(429);
    },
  );

  test(
    'reservations: code limiter buckets by sequence, not the full guessed code',
    async () => {
      // Guessing the 4-char suffix must share one bucket per sequence:
      // varying the suffix no longer resets the allowance.
      const limiter = new CodeAttemptLimiter(makeAttemptLimiterPrisma() as never);
      for (let i = 0; i < 15; i++) {
        await limiter.recordFailure(`EO-RES-1042-AAA${i % 10}`);
      }
      await expect(limiter.assertNotLimited('EO-RES-1042-ZZZZ')).rejects.toThrow(
        /Too many attempts/,
      );
      // A different sequence is unaffected.
      await limiter.assertNotLimited('EO-RES-1043-ZZZZ');
    },
  );

  test('menu: 86-board toggle requires menu.availability', () => {
    const required = Reflect.getMetadata(
      PERMISSIONS_KEY,
      AdminMenuController.prototype.toggle86,
    ) as string[];
    expect(required).toEqual(['menu.availability']);
  });

  test(
    'orders optional-auth: pre-password-change/suspended tokens cannot spend points',
    async () => {
      // resolveOptionalAuthUserId mirrors AuthGuard: pwdAt stamp
      // equality, suspension/deactivation/deletion all resolve to
      // guest (null), so loyaltyPreview refuses redemption.
      const jwt = new JwtService({});
      const stamp = new Date('2026-12-18T00:00:00.000Z');
      const account = (over: Record<string, unknown> = {}) =>
        async () =>
          ({
            status: 'ACTIVE',
            suspendedAt: null,
            deletedAt: null,
            passwordChangedAt: stamp,
            ...over,
          }) as never;
      const bearer = async (extra: Record<string, unknown>) =>
        `Bearer ${await jwt.signAsync(
          { sub: 'user-1', type: 'access', ...extra },
          { secret: SECRET, algorithm: 'HS256', expiresIn: '15m' },
        )}`;
      const current = await bearer({ pwdAt: stamp.getTime() });
      await expect(resolveOptionalAuthUserId(current, SECRET, account())).resolves.toBe(
        'user-1',
      );
      // Minted before the password change.
      const stale = await bearer({ pwdAt: stamp.getTime() - 500 });
      await expect(resolveOptionalAuthUserId(stale, SECRET, account())).resolves.toBeNull();
      // Legacy token without pwdAt.
      const legacy = await bearer({});
      await expect(resolveOptionalAuthUserId(legacy, SECRET, account())).resolves.toBeNull();
      // Suspended / deactivated / deleted since issuance.
      await expect(
        resolveOptionalAuthUserId(current, SECRET, account({ status: 'SUSPENDED' })),
      ).resolves.toBeNull();
      await expect(
        resolveOptionalAuthUserId(current, SECRET, account({ suspendedAt: new Date() })),
      ).resolves.toBeNull();
      await expect(
        resolveOptionalAuthUserId(current, SECRET, account({ status: 'DEACTIVATED' })),
      ).resolves.toBeNull();
      await expect(
        resolveOptionalAuthUserId(current, SECRET, account({ deletedAt: new Date() })),
      ).resolves.toBeNull();
      await expect(
        resolveOptionalAuthUserId(current, SECRET, async () => null),
      ).resolves.toBeNull();
      // No token at all: plain guest checkout, unchanged.
      await expect(resolveOptionalAuthUserId(undefined, SECRET, account())).resolves.toBeNull();
    },
  );

  test('careers: public availability array is size-capped', async () => {
    const dto = Object.assign(new ApplyDto(), {
      fullName: 'A B',
      email: 'a@example.com',
      phone: '+12125550123',
      consent: true,
      availability: Array.from({ length: 500 }, () => 'weekends'),
    });
    const errors = await validate(dto);
    expect(errors.map((e) => e.property)).toContain('availability');
    // A realistic availability list still validates clean.
    const ok = Object.assign(new ApplyDto(), {
      fullName: 'A B',
      email: 'a@example.com',
      phone: '+12125550123',
      consent: true,
      availability: ['weekdays', 'weekends', 'evenings'],
    });
    expect((await validate(ok)).map((e) => e.property)).not.toContain('availability');
  });

  test('sms: stub mode never logs the message body', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const svc = new SmsService(configStub());
      await svc.send('+12125550123', 'Your table is ready, code EO-RES-1042-K7QX');
      const logged = warn.mock.calls.flat().join(' ');
      expect(logged).not.toContain('EO-RES-1042-K7QX');
      expect(logged).not.toContain('+12125550123');
    } finally {
      warn.mockRestore();
    }
  });

  test(
    'reviews: verified badge requires phone proof, not the code alone',
    async () => {
      const mk = () =>
        new ReviewsService({
          $transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
            cb({
              $queryRaw: async () => [],
              reservation: {
                findUnique: async () => ({
                  id: 'r1',
                  status: 'COMPLETED',
                  userId: null,
                  guestPhone: '+12125550123',
                }),
              },
              review: {
                count: async () => 0,
                create: async ({ data }: { data: Record<string, unknown> }) => ({
                  id: 'rev-1',
                  ...data,
                }),
              },
            }),
        } as never);
      const base = {
        authorName: 'Guest',
        rating: 5,
        body: 'Lovely dinner, would come back again soon.',
        reservationCode: 'EO-RES-1042-K7QX',
      };
      // Code alone: posts, but unverified (and does not burn the slot).
      await expect(mk().create({ ...base } as never)).resolves.toMatchObject({
        isVerified: false,
      });
      // Wrong phone: still unverified, no code-validity oracle.
      await expect(
        mk().create({ ...base, reservationPhone: '+19999999999' } as never),
      ).resolves.toMatchObject({ isVerified: false });
      // Code + matching reservation phone: verified.
      await expect(
        mk().create({ ...base, reservationPhone: '212-555-0123' } as never),
      ).resolves.toMatchObject({ isVerified: true });
    },
  );

  test('menu: imageUrl rejects javascript: and other unsafe schemes', async () => {
    const mk = (imageUrl: string) =>
      Object.assign(new CreateMenuItemDto(), {
        categoryId: 'cat-1',
        name: 'Dish',
        priceCents: 100,
        imageUrl,
      });
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      '//evil.example/dish.jpg',
      ' javascript:alert(1)',
      'https://user:pass@example.com/dish.jpg',
    ]) {
      const errors = await validate(mk(bad));
      expect(errors.map((e) => e.property)).toContain('imageUrl');
    }
    for (const good of ['https://example.com/dish.jpg', '/images/dish.jpg']) {
      const errors = await validate(mk(good));
      expect(errors.map((e) => e.property)).not.toContain('imageUrl');
    }
  });
});
