import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { lastValueFrom, of, Subject } from 'rxjs';
import { z } from 'zod';
import { PublicCacheInterceptor } from '../../common/cache/public-cache.interceptor';
import { PublicCacheService } from '../../common/cache/public-cache.service';
import { IdempotencyInterceptor } from '../../common/idempotency/idempotency';
import { shouldCompress } from '../../common/middleware/compression.middleware';
import { assertSafeJsonBody } from '../../common/middleware/json-body-guard';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { ExportsService } from '../exports/exports.service';
import { RestaurantConfigService } from '../restaurant-config/restaurant-config.service';
import { StaffService } from '../staff/staff.service';
import { themeSchema } from '../theme/theme.validation';

/**
 * Round-11 security re-review (post Zod/theme/cache).
 * Adversarial: Zod bypasses (prototype-pollution keys, duplicate JSON
 * keys, huge nesting, coercion via global-pipe order), public-cache
 * poisoning, theme CSS injection, compression BREACH, idempotency
 * header scoping, staff invite, export authorisation.
 */

type Rec = Record<string, unknown>;
const bodyMeta = { type: 'body', metatype: Object, data: undefined } as never;
const queryMeta = { type: 'query', metatype: Object, data: undefined } as never;

// --------------------------------------------------------------- Zod pipe
describe('round11: Zod pipe adversarial inputs', () => {
  const pipe = new ZodValidationPipe(
    z.object({ value: z.unknown() }).strict(),
  );

  it('rejects __proto__ / constructor / prototype keys at any depth', () => {
    for (const payload of [
      '{"value":{"__proto__":{"polluted11":1}}}',
      '{"value":{"a":{"constructor":{"prototype":{"polluted11":1}}}}}',
      '{"value":[{"prototype":1}]}',
      '{"__proto__":{"polluted11":1},"value":1}',
    ]) {
      expect(() => pipe.transform(JSON.parse(payload), bodyMeta)).toThrow(
        /not allowed|Validation failed|is not a recognized field/,
      );
    }
    expect(({} as Rec).polluted11).toBeUndefined();
  });

  it('rejects huge nesting with a 400 instead of recursing to a stack overflow', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 500; i += 1) deep = { a: deep };
    expect(() => pipe.transform({ value: deep }, bodyMeta)).toThrow(
      /nested too deeply/,
    );
    let deepArray: unknown = 1;
    for (let i = 0; i < 500; i += 1) deepArray = [deepArray];
    expect(() => pipe.transform({ value: deepArray }, bodyMeta)).toThrow(
      /nested too deeply/,
    );
  });

  it('still accepts ordinary nested JSON (settings value)', () => {
    expect(
      pipe.transform({ value: { a: { b: [1, { c: 'x' }] } } }, bodyMeta),
    ).toEqual({ value: { a: { b: [1, { c: 'x' }] } } });
  });

  it('query coercion holes stay closed (no 0x/1e/array page)', () => {
    const { paginationQuerySchema } = jest.requireActual(
      '../../common/validation/zod-helpers',
    ) as typeof import('../../common/validation/zod-helpers');
    const q = new ZodValidationPipe(paginationQuerySchema);
    for (const bad of ['0x10', '1e3', '+2', ['1'], true, '']) {
      expect(() => q.transform({ page: bad }, queryMeta)).toThrow();
    }
    expect(q.transform({ page: '2' }, queryMeta)).toMatchObject({ page: 2 });
  });
});

describe('round11: global pipe order cannot coerce before Zod', () => {
  const srcRoot = join(__dirname, '..', '..');

  it('main.ts does not register the class-validator pipe globally', () => {
    // Nest runs global pipes BEFORE parameter pipes, so the global
    // class-validator pipe's @Type(() => Number)/@Transform coercions
    // (page "0x10" -> 16, true -> 1) and its recursive plainToInstance
    // (RangeError on deep nesting) ran before the strict Zod pipe ever
    // saw the raw input. Every @Body/@Query parameter is Zod-piped
    // (asserted below), so the global pipe is pure attack surface.
    const main = readFileSync(join(srcRoot, 'main.ts'), 'utf8');
    expect(main).not.toContain('useGlobalPipes');
  });

  it('every @Body/@Query parameter in src carries a ZodValidationPipe', () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) {
          const text = readFileSync(path, 'utf8');
          for (const line of text.split('\n')) {
            if (
              /@(Body|Query)\(/.test(line) &&
              !line.includes('ZodValidationPipe') &&
              !line.trimStart().startsWith('*') &&
              !line.trimStart().startsWith('//') &&
              !line.includes("@Query('limit')") // observability, parsed+clamped manually
            ) {
              offenders.push(`${path}: ${line.trim()}`);
            }
          }
        }
      }
    };
    walk(srcRoot);
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------- duplicate keys
describe('round11: duplicate JSON keys / deep bodies at the parser', () => {
  it('rejects duplicate keys, incl. unicode-escaped aliases and nested', () => {
    for (const raw of [
      '{"amount":1,"amount":999}',
      '{"a":1,"\\u0061":2}',
      '{"outer":{"x":1,"x":2}}',
      '{"items":[{"id":1,"id":2}]}',
    ]) {
      expect(() => assertSafeJsonBody(Buffer.from(raw))).toThrow(/duplicate/i);
    }
  });

  it('accepts ordinary JSON incl. braces/quotes inside strings', () => {
    for (const raw of [
      '{"a":"} , { \\"a\\": 1 }","b":[1,{"c":null}],"d":true}',
      '[]',
      '{"a":1}',
      '',
    ]) {
      expect(() => assertSafeJsonBody(Buffer.from(raw))).not.toThrow();
    }
  });

  it('rejects nesting deeper than the body cap before JSON.parse recurses', () => {
    const deep = `${'{"a":'.repeat(200)}1${'}'.repeat(200)}`;
    expect(() => assertSafeJsonBody(Buffer.from(deep))).toThrow(/nested/i);
  });
});

// ------------------------------------------------------------ public cache
describe('round11: public cache poisoning', () => {
  function harness(headers: Rec = {}, handlerData: unknown = { v: 1 }) {
    const cache = new PublicCacheService();
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'public-cache'
          ? { namespace: 'menu', maxTtlSeconds: 30 }
          : undefined,
      ),
    };
    const interceptor = new PublicCacheInterceptor(
      cache,
      reflector as never,
      { get: () => 60 } as never,
    );
    const responseHeaders = new Map<string, string>();
    const response = {
      setHeader: (k: string, v: string) => responseHeaders.set(k.toLowerCase(), v),
      getHeader: (k: string) => responseHeaders.get(k.toLowerCase()),
      status: jest.fn(),
      end: jest.fn(),
    };
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          originalUrl: '/api/v1/public/menu',
          url: '/api/v1/public/menu',
          headers,
        }),
        getResponse: () => response,
      }),
    } as never;
    const next = { handle: jest.fn(() => of(handlerData)) };
    return { cache, interceptor, ctx, next, responseHeaders, response };
  }

  it('empty Authorization/Cookie headers still bypass the shared cache', async () => {
    for (const headers of [{ authorization: '' }, { cookie: '' }]) {
      const h = harness(headers);
      h.cache.set('menu:/api/v1/public/menu', { v: 'cached' }, 30);
      const out = await lastValueFrom(h.interceptor.intercept(h.ctx, h.next as never));
      expect(out).toEqual({ v: 1 }); // handler ran, cache not served
      expect(h.responseHeaders.get('cache-control')).toContain('no-store');
    }
  });

  it('public responses Vary on Origin/Authorization/Cookie (CDN poisoning)', async () => {
    const h = harness();
    await lastValueFrom(h.interceptor.intercept(h.ctx, h.next as never));
    const vary = h.responseHeaders.get('vary') ?? '';
    expect(vary).toMatch(/Origin/i);
    expect(vary).toMatch(/Authorization/i);
    expect(vary).toMatch(/Cookie/i);
    expect(h.responseHeaders.get('cache-control')).toContain('public');
  });

  it('a handler Set-Cookie / no-store response is never stored or marked public', async () => {
    const h = harness();
    h.responseHeaders.set('set-cookie', 'session=abc');
    await lastValueFrom(h.interceptor.intercept(h.ctx, h.next as never));
    expect(h.cache.get('menu:/api/v1/public/menu')).toBeNull();
    expect(h.responseHeaders.get('cache-control')).toContain('no-store');
  });

  it('invalidation during an in-flight miss cannot be undone by the stale store', async () => {
    const cache = new PublicCacheService();
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'public-cache' ? { namespace: 'menu', maxTtlSeconds: 30 } : undefined,
      ),
    };
    const interceptor = new PublicCacheInterceptor(
      cache, reflector as never, { get: () => 60 } as never,
    );
    const response = { setHeader: jest.fn(), getHeader: () => undefined, status: jest.fn(), end: jest.fn() };
    const ctx = {
      getHandler: () => ({}), getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET', originalUrl: '/api/v1/public/menu',
          url: '/api/v1/public/menu', headers: {},
        }),
        getResponse: () => response,
      }),
    } as never;
    const subject = new Subject<unknown>();
    const pending = lastValueFrom(
      interceptor.intercept(ctx, { handle: () => subject } as never),
    );
    // Admin write lands while the public read is still computing.
    cache.invalidateNamespace('menu');
    subject.next({ v: 'stale' });
    subject.complete();
    await pending;
    expect(cache.get('menu:/api/v1/public/menu')).toBeNull();
  });
});

// ------------------------------------------------------------------- theme
describe('round11: theme CSS injection', () => {
  const valid = {
    primary: '#112233', secondary: '#445566', accent: '#778899',
    background: '#FFFFFF', surface: '#EEEEEE', text: '#111111',
    mutedText: '#666666', headingFont: 'Lora', bodyFont: 'Inter',
  };

  it('colour/font fields reject CSS break-out payloads', () => {
    for (const bad of [
      { ...valid, primary: '#112233; } body{display:none' },
      { ...valid, primary: 'red' },
      { ...valid, primary: '#11223' },
      { ...valid, headingFont: 'Lora; } @import url(evil)' },
      { ...valid, bodyFont: 'Inter",sans-serif' },
    ]) {
      expect(themeSchema.safeParse(bad).success).toBe(false);
    }
    expect(themeSchema.safeParse(valid).success).toBe(true);
  });

  it('generic settings endpoints cannot write/delete the reserved site.theme key', async () => {
    const prisma: Rec = {
      siteSetting: {
        create: jest.fn(async () => ({})),
        findUnique: jest.fn(async () => ({ key: 'site.theme', value: valid })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        delete: jest.fn(async () => ({})),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const service = new RestaurantConfigService(prisma as never);
    const evil = { ...valid, primary: '#000000; } *{background:url(evil)' };
    await expect(
      service.createSetting(
        { key: 'site.theme', group: 'site', label: 'x', value: evil, isPublic: true } as never,
        'admin-1',
      ),
    ).rejects.toThrow(/site\.theme|theme/i);
    await expect(
      service.updateSetting('site.theme', { value: evil, isPublic: true } as never, 'admin-1'),
    ).rejects.toThrow(/site\.theme|theme/i);
    await expect(service.deleteSetting('site.theme', 'admin-1')).rejects.toThrow(
      /site\.theme|theme/i,
    );
    expect((prisma.siteSetting as Rec).create).not.toHaveBeenCalled();
    expect((prisma.siteSetting as Rec).updateMany).not.toHaveBeenCalled();
    expect((prisma.siteSetting as Rec).delete).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------------- compression
describe('round11: compression BREACH surface', () => {
  function reqRes(headers: Rec, resHeaders: Rec = {}) {
    const req = { headers } as never;
    const res = {
      getHeader: (k: string) =>
        resHeaders[k] ?? (k === 'Content-Type' ? 'application/json' : undefined),
    } as never;
    return shouldCompress(req, res);
  }

  it('never compresses credentialed or no-store/private responses', () => {
    expect(reqRes({ authorization: 'Bearer x', 'accept-encoding': 'gzip' })).toBe(false);
    expect(reqRes({ cookie: 's=1', 'accept-encoding': 'gzip' })).toBe(false);
    expect(
      reqRes({ 'accept-encoding': 'gzip' }, { 'Cache-Control': 'private, no-store' }),
    ).toBe(false);
  });

  it('still compresses anonymous public JSON', () => {
    expect(reqRes({ 'accept-encoding': 'gzip' })).toBe(true);
  });
});

// -------------------------------------------------------------- idempotency
describe('round11: idempotency header scoping', () => {
  function run(path: string) {
    const scopes: string[] = [];
    const prisma: Rec = {
      idempotencyRecord: {
        create: jest.fn(async ({ data }: { data: { scope: string } }) => {
          scopes.push(data.scope);
          return { id: 'r1' };
        }),
        update: jest.fn(async () => ({})),
        delete: jest.fn(async () => ({})),
      },
    };
    const interceptor = new IdempotencyInterceptor(
      { get: () => 'payments.refund' } as never,
      prisma as never,
    );
    const ctx = {
      getHandler: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          path,
          originalUrl: path,
          url: path,
          headers: { 'idempotency-key': '550e8400-e29b-41d4-a716-446655440000' },
          body: { amountCents: 500 },
          user: { id: 'admin-1' },
        }),
        getResponse: () => ({ status: jest.fn(), statusCode: 200 }),
      }),
    } as never;
    return lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of({ ok: true }) } as never),
    ).then(() => scopes[0]);
  }

  it('same key+body on a different path param is a different operation', async () => {
    const a = await run('/api/v1/admin/payments/pay-A/refund');
    const b = await run('/api/v1/admin/payments/pay-B/refund');
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
    expect(a).toContain('pay-A');
  });
});

// -------------------------------------------------------------- staff invite
describe('round11: staff invite', () => {
  function staffPrisma(overrides: Rec = {}) {
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (tx: Rec) => unknown) => cb(prisma)),
      invitation: {
        findUnique: jest.fn(async () => ({
          id: 'inv-1', email: 'host@example.com', status: 'PENDING',
          expiresAt: new Date(Date.now() + 60_000),
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        create: jest.fn(async () => ({ id: 'inv-2' })),
      },
      user: {
        findFirst: jest.fn(async () => ({
          id: 'staff-1', email: 'host@example.com', firstName: 'Harriet',
          lastName: 'Host', role: 'HOST', status: 'INVITED',
          suspendedAt: null, deletedAt: null, emailVerifiedAt: null,
          userRoles: [{ role: { name: 'HOST' } }],
        })),
        findUnique: jest.fn(async () => null),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
        create: jest.fn(async () => ({ id: 'staff-2' })),
      },
      userRole: {
        deleteMany: jest.fn(async () => ({ count: 1 })),
        createMany: jest.fn(async () => ({ count: 1 })),
      },
      authSession: { updateMany: jest.fn(async () => ({ count: 0 })) },
      refreshToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
      passwordResetToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
      emailVerificationToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
      staffProfile: {
        findUnique: jest.fn(async () => null),
        upsert: jest.fn(async () => ({})),
      },
      location: { findFirst: jest.fn(async () => ({ id: 'loc-1' })) },
      role: { upsert: jest.fn(async () => ({ id: 'role-1' })) },
      permission: { upsert: jest.fn(async () => ({ id: 'perm-1' })) },
      rolePermission: { upsert: jest.fn(async () => ({})) },
      auditLog: { create: jest.fn(async () => ({})) },
      outboxEvent: { create: jest.fn(async () => ({ id: 'evt-1' })), update: jest.fn(async () => ({})) },
      ...overrides,
    };
    return prisma;
  }
  function staffService(prisma: Rec) {
    return new StaffService(
      prisma as never,
      { send: jest.fn(async () => ({})) } as never,
      { get: () => 'https://example.com' } as never,
      { registerHandler: jest.fn(), enqueue: jest.fn(async () => ({})) } as never,
    );
  }
  const actor = {
    id: 'admin-1', email: 'a@example.com', firstName: 'A', lastName: 'B',
    role: 'ADMIN', roles: ['ADMIN'], permissions: [], status: 'ACTIVE',
  } as never;

  it('accept requires the account to still be INVITED (no resurrecting ACTIVE/SUSPENDED)', async () => {
    for (const status of ['ACTIVE', 'SUSPENDED', 'DEACTIVATED']) {
      const prisma = staffPrisma();
      (prisma.user as Rec).findFirst = jest.fn(async () => ({
        id: 'staff-1', email: 'host@example.com', firstName: 'H', lastName: 'H',
        role: 'HOST', status, suspendedAt: null, deletedAt: null,
        emailVerifiedAt: null, userRoles: [{ role: { name: 'HOST' } }],
      }));
      await expect(
        staffService(prisma).acceptInvite({
          token: 'a'.repeat(20), password: 'Password1',
        } as never),
      ).rejects.toThrow(/invalid|already been used/i);
      expect((prisma.user as Rec).update).not.toHaveBeenCalled();
      expect((prisma.user as Rec).updateMany).not.toHaveBeenCalled();
    }
  });

  it('accept CAS-guards the user row and tolerates null optional names', async () => {
    const prisma = staffPrisma();
    const result = await staffService(prisma).acceptInvite({
      token: 'a'.repeat(20), password: 'Password1',
      firstName: null, lastName: null,
    } as never);
    expect(result.email).toBe('host@example.com');
    const updateMany = (prisma.user as Rec).updateMany as jest.Mock;
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'staff-1', status: 'INVITED' }),
      }),
    );
  });

  it('inviting a DEACTIVATED existing account is refused, not resurrected', async () => {
    const prisma = staffPrisma();
    (prisma.user as Rec).findUnique = jest.fn(async () => ({
      id: 'cust-1', email: 'gone@example.com', status: 'DEACTIVATED',
      suspendedAt: null, deletedAt: null, role: 'CUSTOMER',
      userRoles: [{ role: { name: 'CUSTOMER' } }],
    }));
    await expect(
      staffService(prisma).invite(actor, {
        email: 'gone@example.com', firstName: 'G', roles: ['HOST'],
      } as never),
    ).rejects.toThrow(/deactivated/i);
  });
});

// -------------------------------------------------------------------- export
describe('round11: export authorisation', () => {
  function exportService(job: Rec) {
    const prisma: Rec = {
      exportJob: {
        findUnique: jest.fn(async () => job),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const storage = {
      get: jest.fn(async () => Buffer.from('a,b\r\n1,2\r\n')),
      delete: jest.fn(async () => undefined),
      put: jest.fn(async () => ({ key: 'k' })),
    };
    return { service: new ExportsService(prisma as never, storage as never), storage };
  }
  const job = {
    id: 'job-1', type: 'payments', format: 'CSV', status: 'COMPLETED',
    fileUrl: 'exports/job-1.csv', rowCount: 2, requestedById: 'user-1',
    expiresAt: new Date(Date.now() + 60_000),
  };

  it('download re-checks the per-type permission (revoked since creation)', async () => {
    const { service, storage } = exportService(job);
    await expect(
      service.download('job-1', { id: 'user-1', permissions: ['reports.export'] }),
    ).rejects.toThrow(/payments\.read|permission/i);
    expect(storage.get).not.toHaveBeenCalled();
  });

  it('download still works with the per-type permission', async () => {
    const { service } = exportService(job);
    const file = await service.download('job-1', {
      id: 'user-1', permissions: ['reports.export', 'payments.read'],
    });
    expect(file).toBeTruthy();
  });

  it('detail does not confirm a job whose type permission was revoked', async () => {
    const { service } = exportService(job);
    await expect(
      service.detail('job-1', { id: 'user-1', permissions: ['reports.export'] }),
    ).rejects.toThrow(/not found|permission/i);
  });
});
