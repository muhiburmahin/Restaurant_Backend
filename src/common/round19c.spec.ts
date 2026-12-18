import { Prisma } from '@prisma/client';
import { lastValueFrom, of, throwError } from 'rxjs';
import { z } from 'zod';
import {
  PublicCacheService,
  canonicalizeCacheUrl,
} from './cache/public-cache.service';
import { PublicCacheInterceptor } from './cache/public-cache.interceptor';
import { buildPageMeta } from './dto/pagination.dto';
import { parseSort } from './dto/list-query.dto';
import { toErrorEnvelope } from './filters/all-exceptions.filter';
import { AuthGuard } from './guards/auth.guard';
import { IdempotencyInterceptor } from './idempotency/idempotency';
import {
  JsonLogger,
  redact,
  redactString,
  safePath,
} from './logging/json-logger';
import { shouldCompress } from './middleware/compression.middleware';
import { isSupportedContentType } from './middleware/content-type.middleware';
import { assertSafeJsonBody } from './middleware/json-body-guard';
import { OutboxService } from './outbox/outbox.service';
import { splitOutboxPayload } from './utils/request-context.util';
import {
  assertPublicHttpUrl,
  isNonPublicIp,
} from './utils/security.util';
import { ZodValidationPipe } from './validation/zod-validation.pipe';

/**
 * Round 19C: common-infrastructure adversarial pass. Each test names a
 * defect found by auditing cache / idempotency / outbox / logging /
 * middleware / filters / guards against edge inputs the earlier
 * rounds did not cover.
 */

describe('round19c: log redaction gaps', () => {
  it('redacts redemptionCode and pickupCode (live credentials), keeps operational codes', () => {
    const out = redact({
      redemptionCode: 'GIFT-SECRET-VALUE',
      pickupCode: '4821',
      statusCode: 200,
      postalCode: '10001',
      employeeCode: 'E-7',
      dressCode: 'smart casual',
    }) as Record<string, unknown>;
    expect(out.redemptionCode).toBe('[REDACTED]');
    expect(out.pickupCode).toBe('[REDACTED]');
    expect(out.statusCode).toBe(200);
    expect(out.postalCode).toBe('10001');
    expect(out.employeeCode).toBe('E-7');
    expect(out.dressCode).toBe('smart casual');
  });

  it('safePath masks guest codes regardless of path casing (Express routing is case-insensitive)', () => {
    expect(safePath('/API/V1/Public/Reservations/EO-RES-9999/cancel')).toBe(
      '/API/V1/Public/Reservations/[code-redacted]/cancel',
    );
    expect(safePath('/public/WAITLIST/WL-123/claim')).toBe(
      '/public/WAITLIST/[code-redacted]/claim',
    );
    expect(safePath('/public/Orders/ORD-123/track')).toBe(
      '/public/Orders/[code-redacted]/track',
    );
  });

  it('redactString scrubs Stripe client secrets, relative-URL queries and international phones', () => {
    expect(
      redactString('confirm pi_3AbCdEf_secret_XyZ98765 failed'),
    ).not.toContain('XyZ98765');
    expect(
      redactString('GET /public/reservations?code=EO-RES-9999&x=1'),
    ).not.toContain('EO-RES-9999');
    expect(redactString('call +44 20 7946 0958 today')).not.toContain(
      '7946',
    );
  });

  it('redact survives BigInt values and PII object keys; the logger never throws on them', () => {
    const out = redact({ 'guest@example.com': 1, total: 10n }) as Record<
      string,
      unknown
    >;
    expect(Object.keys(out)).not.toContain('guest@example.com');
    expect(out.total).toBe('10');
    const write = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      expect(() =>
        new JsonLogger().log({ event: 'x', total: 10n }),
      ).not.toThrow();
    } finally {
      write.mockRestore();
    }
  });
});

describe('round19c: public cache key canonicalization', () => {
  it('query order, encoding and trailing slash do not fragment the cache', () => {
    const a = canonicalizeCacheUrl('/api/v1/public/menu/?b=2&a=%41');
    expect(a).toBe(canonicalizeCacheUrl('/api/v1/public/menu?a=A&b=2'));
    expect(canonicalizeCacheUrl('/x?search=a+b')).toBe(
      canonicalizeCacheUrl('/x?search=a%20b'),
    );
    expect(canonicalizeCacheUrl('/x?')).toBe(canonicalizeCacheUrl('/x'));
    expect(canonicalizeCacheUrl('/x?a')).toBe(canonicalizeCacheUrl('/x?a='));
    expect(canonicalizeCacheUrl('/items/%73oup')).toBe(
      canonicalizeCacheUrl('/items/soup'),
    );
  });

  it('semantically different requests never collide', () => {
    // Repeated-param order is semantic (array order).
    expect(canonicalizeCacheUrl('/x?a=1&a=2')).not.toBe(
      canonicalizeCacheUrl('/x?a=2&a=1'),
    );
    // Slug case is semantic.
    expect(canonicalizeCacheUrl('/items/Soup')).not.toBe(
      canonicalizeCacheUrl('/items/soup'),
    );
    expect(canonicalizeCacheUrl('/x?a=1')).not.toBe(
      canonicalizeCacheUrl('/x?a=2'),
    );
    // Encoded slash stays inside its segment.
    expect(canonicalizeCacheUrl('/items/a%2Fb')).not.toBe(
      canonicalizeCacheUrl('/items/a/b'),
    );
  });

  it('clear() bumps the generation even for a namespace never invalidated before', () => {
    const cache = new PublicCacheService();
    const before = cache.generation('menu');
    cache.clear();
    expect(cache.generation('menu')).not.toBe(before);
  });
});

describe('round19c: public cache interceptor store rules', () => {
  function run(
    cache: PublicCacheService,
    url: string,
    handler: () => unknown,
    presetHeaders: Record<string, string> = {},
    statusCode = 200,
  ) {
    const headers = new Map<string, string>(Object.entries(presetHeaders));
    const response = {
      statusCode,
      setHeader: (k: string, v: string) => headers.set(k, v),
      getHeader: (k: string) => headers.get(k),
      status: jest.fn(),
      end: jest.fn(),
    };
    const interceptor = new PublicCacheInterceptor(
      cache,
      {
        getAllAndOverride: (key: string) =>
          key === 'public-cache'
            ? { namespace: 'menu', maxTtlSeconds: 30 }
            : undefined,
      } as never,
      { get: () => 60 } as never,
    );
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          originalUrl: url,
          url,
          headers: {},
        }),
        getResponse: () => response,
      }),
    } as never;
    return lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of(handler()) } as never),
    ).then((data) => ({ data, headers }));
  }

  it('a generation change mid-read is not re-marked public for downstream caches', async () => {
    const cache = new PublicCacheService();
    const { headers } = await run(cache, '/menu', () => {
      cache.invalidateNamespace('menu'); // admin write landed mid-read
      return { v: 1 };
    });
    expect(headers.get('Cache-Control')).toContain('max-age=0');
    expect(cache.size).toBe(0);
  });

  it('handler Cache-Control: no-cache is honoured, never stored or re-marked public', async () => {
    const cache = new PublicCacheService();
    let calls = 0;
    const handler = () => ({ v: ++calls });
    const first = await run(cache, '/menu', handler, {
      'Cache-Control': 'no-cache',
    });
    expect(first.headers.get('Cache-Control')).not.toContain('public');
    await run(cache, '/menu', handler, { 'Cache-Control': 'no-cache' });
    expect(calls).toBe(2);
  });

  it('redirect / non-200 handler responses are never stored', async () => {
    const cache = new PublicCacheService();
    let calls = 0;
    const handler = () => ({ v: ++calls });
    await run(cache, '/menu', handler, { Location: '/elsewhere' }, 302);
    await run(cache, '/menu', handler, { Location: '/elsewhere' }, 302);
    expect(calls).toBe(2);
    expect(cache.size).toBe(0);
  });
});

describe('round19c: idempotency fencing and query scoping', () => {
  const stamp = new Date('2026-12-18T00:00:00.000Z');
  function setup() {
    const prisma = {
      idempotencyRecord: {
        create: jest.fn(async (_arg: unknown) => ({ id: 'r1', updatedAt: stamp })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        deleteMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const interceptor = new IdempotencyInterceptor(
      { get: () => 'orders.create' } as never,
      prisma as never,
    );
    const ctx = (url: string) =>
      ({
        getHandler: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'POST',
            path: url.split('?')[0],
            originalUrl: url,
            url,
            headers: { 'idempotency-key': 'key-1' },
            body: { a: 1 },
            user: undefined,
          }),
          getResponse: () => ({ statusCode: 201, status: jest.fn() }),
        }),
      }) as never;
    return { prisma, interceptor, ctx };
  }

  it('complete/release are fenced on the claim stamp so a reclaimed record cannot be overwritten or deleted', async () => {
    const { prisma, interceptor, ctx } = setup();
    await lastValueFrom(
      interceptor.intercept(ctx('/orders'), {
        handle: () => of({ ok: true }),
      } as never),
    );
    expect(prisma.idempotencyRecord.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1', responseStatus: null, updatedAt: stamp },
      }),
    );

    const failing = setup();
    await expect(
      lastValueFrom(
        failing.interceptor.intercept(failing.ctx('/orders'), {
          handle: () => throwError(() => new Error('boom')),
        } as never),
      ),
    ).rejects.toThrow('boom');
    expect(failing.prisma.idempotencyRecord.deleteMany).toHaveBeenCalledWith({
      where: { id: 'r1', responseStatus: null, updatedAt: stamp },
    });
  });

  it('query string is part of the operation identity (order-insensitive)', async () => {
    const scopes: string[] = [];
    for (const url of ['/orders?b=2&a=1', '/orders?a=1&b=2', '/orders?a=9']) {
      const { prisma, interceptor, ctx } = setup();
      await lastValueFrom(
        interceptor.intercept(ctx(url), {
          handle: () => of({ ok: true }),
        } as never),
      );
      scopes.push(
        (prisma.idempotencyRecord.create.mock.calls[0]![0] as never as {
          data: { scope: string };
        }).data.scope,
      );
    }
    expect(scopes[0]).toBe(scopes[1]);
    expect(scopes[2]).not.toBe(scopes[0]);
  });

  it('a transient complete() failure is retried instead of stranding the record in-progress', async () => {
    const { prisma, interceptor, ctx } = setup();
    prisma.idempotencyRecord.updateMany
      .mockRejectedValueOnce(new Error('db blip'))
      .mockResolvedValueOnce({ count: 1 });
    await expect(
      lastValueFrom(
        interceptor.intercept(ctx('/orders'), {
          handle: () => of({ ok: true }),
        } as never),
      ),
    ).resolves.toEqual({ ok: true });
    expect(prisma.idempotencyRecord.updateMany).toHaveBeenCalledTimes(2);
  });
});

describe('round19c: outbox payload and clock edges', () => {
  it('splitOutboxPayload always strips the reserved key and only trusts well-formed request ids', () => {
    expect(splitOutboxPayload({ a: 1, _requestId: '' })).toEqual({
      payload: { a: 1 },
    });
    expect(
      splitOutboxPayload({ a: 1, _requestId: 'bad id with spaces!!' }),
    ).toEqual({ payload: { a: 1 } });
    expect(splitOutboxPayload({ a: 1, _requestId: 'req-123' })).toEqual({
      payload: { a: 1 },
      requestId: 'req-123',
    });
  });

  it('enqueue strips a caller-supplied _requestId when no request context exists', async () => {
    const create = jest.fn(async (_arg: unknown) => ({}));
    const service = new OutboxService({} as never);
    await service.enqueue({ outboxEvent: { create } } as never, {
      aggregateType: 'Order',
      aggregateId: 'o1',
      eventType: 'order.created',
      payload: { _requestId: 'spoofed', a: 1 },
    });
    const data = (create.mock.calls[0]![0] as never as {
      data: { payload: Record<string, unknown> };
    }).data;
    expect(data.payload).toEqual({ a: 1 });
  });

  it('listDeadLetters tolerates a NaN limit', async () => {
    const findMany = jest.fn(async (_arg: unknown) => []);
    const service = new OutboxService({
      outboxEvent: {
        findMany,
        count: jest.fn(async () => 0),
      },
    } as never);
    await service.listDeadLetters(Number.NaN);
    const take = (findMany.mock.calls[0]![0] as never as { take: number })
      .take;
    expect(Number.isFinite(take)).toBe(true);
  });

  it('retry backoff is anchored to the DB claim stamp, not a skewed instance clock', async () => {
    const dbNow = new Date(Date.now() + 5 * 60_000); // DB clock 5m ahead
    const failureUpdate = jest.fn(async (_arg: unknown) => ({ count: 1 }));
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: 'e1', dbNow }]),
      outboxEvent: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [
          {
            id: 'e1',
            eventType: 'x.y',
            aggregateType: 'A',
            aggregateId: 'a1',
            payload: {},
            attempts: 0,
            updatedAt: dbNow,
          },
        ]),
      },
    };
    const service = new OutboxService({
      $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
      outboxEvent: { updateMany: failureUpdate },
    } as never);
    service.registerHandler('x.y', async () => {
      throw new Error('nope');
    });
    await service.drain(1);
    const data = (failureUpdate.mock.calls[0]![0] as never as {
      data: { availableAt: Date };
    }).data;
    // At least the 60s first backoff past the DB claim time.
    expect(data.availableAt.getTime()).toBeGreaterThanOrEqual(
      dbNow.getTime() + 60_000,
    );
  });

  it('total delivery time across handlers is bounded inside the claim stale window', async () => {
    const dbNow = new Date();
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: 'e1', dbNow }]),
      outboxEvent: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [
          {
            id: 'e1',
            eventType: 'x.y',
            aggregateType: 'A',
            aggregateId: 'a1',
            payload: {},
            attempts: 0,
            updatedAt: dbNow,
          },
        ]),
      },
    };
    const service = new OutboxService({
      $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
      outboxEvent: { updateMany: jest.fn(async () => ({ count: 1 })) },
    } as never);
    const internals = service as unknown as Record<string, number>;
    internals.handlerTimeoutMs = 1_000;
    internals.deliverBudgetMs = 70;
    let ran = 0;
    for (let i = 0; i < 3; i += 1) {
      service.registerHandler('x.y', async () => {
        ran += 1;
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    const result = await service.drain(1);
    expect(ran).toBeLessThan(3);
    expect(result.failed).toBe(1);
  });
});

describe('round19c: JSON body guard encodings', () => {
  it('duplicate keys are rejected in UTF-16LE bodies too (charset bypass)', () => {
    const body = Buffer.from('{"a":1,"a":2}', 'utf16le');
    const withBom = Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
    expect(() => assertSafeJsonBody(body)).toThrow(/duplicate/);
    expect(() => assertSafeJsonBody(withBom)).toThrow(/duplicate/);
    expect(() =>
      assertSafeJsonBody(Buffer.from('{"a":1}', 'utf16le')),
    ).not.toThrow();
  });
});

describe('round19c: auth guard header parsing', () => {
  function guard(payload: Record<string, unknown>) {
    return new AuthGuard(
      { getAllAndOverride: () => false } as never,
      { verifyAsync: jest.fn(async () => payload) } as never,
      { get: () => 'secret' } as never,
      {
        user: {
          findFirst: jest.fn(async () => ({
            id: 'u1',
            email: 'a@b.c',
            firstName: 'A',
            lastName: null,
            role: 'CUSTOMER',
            status: 'ACTIVE',
            suspendedAt: null,
            passwordChangedAt: null,
            userRoles: [],
          })),
        },
      } as never,
    );
  }
  const ctx = (authorization: string) =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization } }),
      }),
    }) as never;

  it('accepts a lowercase bearer scheme (RFC 7235 schemes are case-insensitive)', async () => {
    const g = guard({
      sub: 'u1',
      email: 'a@b.c',
      role: 'CUSTOMER',
      type: 'access',
      iat: 1,
      exp: 9_999_999_999,
    });
    await expect(g.canActivate(ctx('bearer token-value'))).resolves.toBe(
      true,
    );
  });

  it('rejects a non-string sub as TOKEN_INVALID, not a Prisma 400', async () => {
    const g = guard({
      sub: 123,
      email: 'a@b.c',
      role: 'CUSTOMER',
      type: 'access',
      iat: 1,
      exp: 9_999_999_999,
    });
    await expect(g.canActivate(ctx('Bearer token-value'))).rejects.toMatchObject(
      { code: 'TOKEN_INVALID' },
    );
  });
});

describe('round19c: error filter mappings', () => {
  const prismaErr = (code: string, meta?: Record<string, unknown>) =>
    new Prisma.PrismaClientKnownRequestError('x', {
      code,
      clientVersion: 'test',
      meta,
    });

  it('maps raw-query failures (P2010) by the underlying Postgres code', () => {
    expect(
      toErrorEnvelope(prismaErr('P2010', { code: '23505' }), 'r').statusCode,
    ).toBe(409);
    expect(
      toErrorEnvelope(prismaErr('P2010', { code: '23503' }), 'r').statusCode,
    ).toBe(409);
    expect(
      toErrorEnvelope(prismaErr('P2010', { code: '23514' }), 'r').statusCode,
    ).toBe(400);
    expect(toErrorEnvelope(prismaErr('P2010'), 'r').statusCode).toBe(503);
  });

  it('maps schema/connector Prisma codes to 503, not 500', () => {
    for (const code of ['P2026', 'P2027', 'P2030', 'P2031', 'P2036']) {
      expect(toErrorEnvelope(prismaErr(code), 'r').statusCode).toBe(503);
    }
  });

  it('maps aborted requests and malformed multipart to 400, not 500', () => {
    const aborted = Object.assign(new Error('aborted'), {
      type: 'request.aborted',
    });
    expect(toErrorEnvelope(aborted, 'r').statusCode).toBe(400);
    expect(
      toErrorEnvelope(new Error('Unexpected end of form'), 'r').statusCode,
    ).toBe(400);
  });
});

describe('round19c: misc common edges', () => {
  it('SSRF guard: multiple trailing dots do not bypass localhost/.local checks', () => {
    expect(() => assertPublicHttpUrl('http://localhost../admin')).toThrow(
      /not allowed/,
    );
    expect(() => assertPublicHttpUrl('http://foo.local../x')).toThrow(
      /not allowed/,
    );
    expect(isNonPublicIp('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isNonPublicIp('0:0:0:0:0:0:0:0')).toBe(true);
  });

  it('buildPageMeta never emits NaN', () => {
    const meta = buildPageMeta(Number.NaN, Number.NaN, Number.NaN);
    expect(Number.isFinite(meta.page)).toBe(true);
    expect(Number.isFinite(meta.limit)).toBe(true);
    expect(Number.isFinite(meta.totalPages)).toBe(true);
  });

  it('parseSort rejects malformed extra segments and duplicate fields', () => {
    expect(() => parseSort('name:asc:extra', ['name'])).toThrow();
    expect(() => parseSort('name:asc,name:desc', ['name'])).toThrow();
  });

  it('content-type: only application/*+json suffix types are JSON', () => {
    expect(isSupportedContentType('application/vnd.api+json')).toBe(true);
    expect(isSupportedContentType('text/foo+json')).toBe(false);
    expect(isSupportedContentType('+json')).toBe(false);
  });

  it('compression never touches 304 or range (206) responses', () => {
    const mk = (statusCode: number, reqHeaders: Record<string, string>) =>
      shouldCompress(
        { headers: { 'accept-encoding': 'gzip', ...reqHeaders } } as never,
        {
          statusCode,
          getHeader: (k: string) =>
            k === 'Content-Type' ? 'application/json' : undefined,
        } as never,
      );
    expect(mk(200, {})).toBe(true);
    expect(mk(304, {})).toBe(false);
    expect(mk(206, { range: 'bytes=0-99' })).toBe(false);
  });

  it('zod pipe node cap counts scalar array items, not just objects', () => {
    const pipe = new ZodValidationPipe(z.array(z.string()));
    expect(() =>
      pipe.transform(Array.from({ length: 20_001 }, () => 'x'), {
        type: 'body',
      } as never),
    ).toThrow(/too large/);
  });
});
