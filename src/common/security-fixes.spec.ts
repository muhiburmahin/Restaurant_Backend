import { HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { firstValueFrom, of } from 'rxjs';
import { AppError, ErrorCodes } from './errors/app-error';
import { toErrorEnvelope } from './filters/all-exceptions.filter';
import { classifyRoute, PermissionsGuard } from './guards/permissions.guard';
import { PERMISSIONS_KEY } from './decorators/permissions.decorator';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import { AUTHENTICATED_ONLY_KEY } from './decorators/authenticated-only.decorator';
import { actorScope, IdempotencyInterceptor } from './idempotency/idempotency';
import { redact, redactString, stripQuery } from './logging/json-logger';
import { RequestIdMiddleware } from './middleware/request-id.middleware';
import { buildPageMeta, MAX_PAGE } from './dto/pagination.dto';
import { sanitizeOutboxError } from './outbox/outbox.service';
import { RegisterDto } from '../modules/auth/dto/auth.dto';

describe('log redaction (expanded)', () => {
  it('redacts code/dsn/databaseUrl/jwt/session/privateKey keys', () => {
    const out = redact({
      code: '123456',
      dsn: 'https://x@sentry.example/1',
      databaseUrl: 'postgresql://u:p@h/db',
      jwt: 'abc',
      session: 'abc',
      privateKey: 'abc',
      keep: 'yes',
    }) as Record<string, unknown>;
    for (const k of ['code', 'dsn', 'databaseUrl', 'jwt', 'session', 'privateKey']) {
      expect(out[k]).toBe('[REDACTED]');
    }
    expect(out.keep).toBe('yes');
  });

  it('scrubs Bearer tokens, JWTs, key=value and URL credentials/query in strings', () => {
    expect(redactString('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def');
    expect(
      redactString('token=supersecretvalue'),
    ).not.toContain('supersecretvalue');
    expect(redactString('postgresql://user:pass@host/db')).not.toContain('pass@');
    expect(redactString('GET https://x.example/reset?token=abc123')).not.toContain(
      'abc123',
    );
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart';
    expect(redactString(`jwt is ${jwt}`)).not.toContain('eyJ');
  });

  it('caps breadth of objects and arrays', () => {
    const big: Record<string, number> = {};
    for (let i = 0; i < 80; i++) big[`k${i}`] = i;
    const out = redact(big) as Record<string, unknown>;
    expect(Object.keys(out).length).toBeLessThanOrEqual(51);
    const arr = redact(Array.from({ length: 80 }, (_, i) => i)) as unknown[];
    expect(arr.length).toBeLessThanOrEqual(51);
  });

  it('strips query strings from logged paths', () => {
    expect(stripQuery('/api/v1/auth/verify?token=abc')).toBe('/api/v1/auth/verify');
    expect(stripQuery('/health/live')).toBe('/health/live');
  });
});

describe('error filter (5xx / P2002)', () => {
  it('genericises 5xx HttpException and AppError messages', () => {
    const a = toErrorEnvelope(
      new HttpException('db exploded at 10.0.0.5', HttpStatus.INTERNAL_SERVER_ERROR),
      'r',
    );
    expect(a.message).not.toContain('10.0.0.5');
    const b = toErrorEnvelope(
      new AppError(ErrorCodes.INTERNAL_ERROR, 'secret internals', HttpStatus.BAD_GATEWAY),
      'r',
    );
    expect(b.message).not.toContain('secret internals');
    expect(b.statusCode).toBe(502);
  });

  it('P2002 with string target does not crash or leak the column', () => {
    const err = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.0',
      meta: { target: 'email' },
    });
    const env = toErrorEnvelope(err, 'r');
    expect(env.statusCode).toBe(409);
    expect(env.message).not.toContain('email');
  });
});

describe('route classification (deny by default)', () => {
  it('classifies exactly-one-way routes and conflicts', () => {
    expect(classifyRoute({ isPublic: true })).toBe('public');
    expect(classifyRoute({ authenticatedOnly: true })).toBe('authenticated');
    expect(classifyRoute({ required: ['menu.read'] })).toBe('permissions');
    expect(classifyRoute({})).toBe('unclassified');
    expect(classifyRoute({ required: [] })).toBe('unclassified');
    expect(classifyRoute({ isPublic: true, required: ['menu.read'] })).toBe('conflict');
    expect(classifyRoute({ isPublic: true, authenticatedOnly: true })).toBe('conflict');
  });

  const guardWith = (meta: Record<string, unknown>, user?: unknown) => {
    const reflector = {
      getAllAndOverride: (key: string) => meta[key],
    } as never;
    const guard = new PermissionsGuard(reflector);
    const ctx = {
      getHandler: () => function handler() {},
      getClass: () => class Ctrl {},
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as never;
    return () => guard.canActivate(ctx);
  };

  it('fails closed on unclassified and Public+Permissions routes', () => {
    const user = { id: 'u1', permissions: ['menu.read'] };
    expect(guardWith({}, user)).toThrow(/not available/);
    expect(
      guardWith({ [IS_PUBLIC_KEY]: true, [PERMISSIONS_KEY]: ['menu.read'] }, user),
    ).toThrow(/not available/);
  });

  it('allows public, authenticated-only, and permitted routes', () => {
    const user = { id: 'u1', permissions: ['menu.read'] };
    expect(guardWith({ [IS_PUBLIC_KEY]: true })()).toBe(true);
    expect(guardWith({ [AUTHENTICATED_ONLY_KEY]: true }, user)()).toBe(true);
    expect(guardWith({ [PERMISSIONS_KEY]: ['menu.read'] }, user)()).toBe(true);
    expect(guardWith({ [PERMISSIONS_KEY]: ['menu.manage'] }, user)).toThrow(
      /Missing required permission/,
    );
  });
});

describe('idempotency (actor-bound, insert-first)', () => {
  it('binds scope to the actor', () => {
    expect(actorScope('orders.create', 'u1')).toBe('orders.create:user:u1');
    expect(actorScope('orders.create', undefined)).toBe('orders.create:guest');
    expect(actorScope('orders.create', 'u1')).not.toBe(actorScope('orders.create', 'u2'));
  });

  const makeInterceptor = (prisma: unknown) =>
    new IdempotencyInterceptor(
      { get: () => 'orders.create' } as never,
      prisma as never,
    );
  const ctxWith = (userId?: string) =>
    ({
      getHandler: () => function handler() {},
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { 'idempotency-key': 'key-1' },
          body: { a: 1 },
          user: userId ? { id: userId } : undefined,
        }),
        getResponse: () => ({ statusCode: 201, status: jest.fn() }),
      }),
    }) as never;

  it('loser of the insert race gets 409 in-progress and never executes', async () => {
    const prisma = {
      idempotencyRecord: {
        create: jest.fn().mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: '6.19.0',
          }),
        ),
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          requestHash: expect.anything(),
          responseStatus: null,
          responseBody: null,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      },
    };
    // requestHash must match the body hash for the in-progress branch:
    const { hashRequestBody } = await import('./idempotency/idempotency');
    prisma.idempotencyRecord.findUnique.mockResolvedValue({
      id: 'r1',
      requestHash: hashRequestBody({ a: 1 }),
      responseStatus: null,
      responseBody: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const handler = jest.fn(() => of({ ok: true }));
    await expect(
      firstValueFrom(
        makeInterceptor(prisma).intercept(ctxWith('u1'), { handle: handler } as never),
      ),
    ).rejects.toThrow(/still in progress/);
    expect(handler).not.toHaveBeenCalled();
    // Claim was actor-bound (round-11: scope also embeds method+path;
    // this fake request has neither, hence the trailing POST:).
    expect(prisma.idempotencyRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ scope: 'orders.create:user:u1:POST:' }),
      }),
    );
  });

  it('awaits completion before emitting the response', async () => {
    const order: string[] = [];
    const prisma = {
      idempotencyRecord: {
        create: jest.fn().mockResolvedValue({ id: 'r1' }),
        // Round 19C: completion is a fenced updateMany (claim stamp).
        updateMany: jest.fn(async () => {
          await new Promise((r) => setTimeout(r, 10));
          order.push('complete');
          return { count: 1 };
        }),
        deleteMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const result = await firstValueFrom(
      makeInterceptor(prisma).intercept(ctxWith('u1'), {
        handle: () => of({ ok: true }),
      } as never),
    );
    order.push('emitted');
    expect(result).toEqual({ ok: true });
    expect(order).toEqual(['complete', 'emitted']);
  });

  it('rejects over-long idempotency keys', () => {
    const prisma = { idempotencyRecord: { create: jest.fn() } };
    const ctx = {
      getHandler: () => function handler() {},
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { 'idempotency-key': 'x'.repeat(200) },
          body: {},
          user: undefined,
        }),
        getResponse: () => ({ statusCode: 200, status: jest.fn() }),
      }),
    } as never;
    expect(() =>
      makeInterceptor(prisma).intercept(ctx, { handle: () => of(1) } as never),
    ).toThrow(/at most 128/);
  });
});

describe('misc low fixes', () => {
  it('request-id charset validation', () => {
    const mw = new RequestIdMiddleware();
    const run = (incoming: string) => {
      const req = { headers: { 'x-request-id': incoming } } as never;
      const res = { setHeader: jest.fn() } as never;
      mw.use(req, res, jest.fn());
      return (req as { requestId: string }).requestId;
    };
    expect(run('abc-123_X.y')).toBe('abc-123_X.y');
    expect(run('bad id\r\nInjected: 1')).not.toContain('Injected');
    expect(run('x'.repeat(200))).not.toBe('x'.repeat(200));
  });

  it('pagination page is capped', () => {
    expect(buildPageMeta(999_999, 20, 10).page).toBe(MAX_PAGE);
  });

  it('outbox lastError is sanitised', () => {
    const msg = sanitizeOutboxError(new Error('failed Bearer abcdefghij token=xyz'));
    expect(msg).not.toContain('abcdefghij');
    expect(msg).not.toContain('xyz');
  });

  it('auth DTO trims/lowercases and validates phone', async () => {
    const dto = plainToInstance(RegisterDto, {
      email: '  Guest@Example.COM ',
      password: 'goodpass1',
      firstName: '  Alex ',
      phone: '+1 (212) 555-0123',
    });
    expect(dto.email).toBe('guest@example.com');
    expect(dto.firstName).toBe('Alex');
    expect(dto.phone).toBe('+12125550123');
    expect(await validate(dto)).toHaveLength(0);

    const bad = plainToInstance(RegisterDto, {
      email: 'guest@example.com',
      password: 'goodpass1',
      firstName: 'Alex',
      phone: 'call-me-maybe',
    });
    const errors = await validate(bad);
    expect(errors.some((e) => e.property === 'phone')).toBe(true);
  });
});
