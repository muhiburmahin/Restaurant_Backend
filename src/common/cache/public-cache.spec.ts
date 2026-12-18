import { Controller, Get, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'net';
import {
  InvalidatePublicCache,
  PublicCache,
} from './public-cache.decorator';
import { PublicCacheInterceptor } from './public-cache.interceptor';
import {
  PublicCacheService,
  computeETag,
  ifNoneMatchMatches,
} from './public-cache.service';
import { ResponseInterceptor } from '../interceptors/response.interceptor';
import {
  buildSlowQueryLog,
  parseSlowQueryMs,
  sanitizeQueryForLog,
} from '../../database/prisma.service';

/**
 * Round 9 part 2: public menu/content/theme cache (TTL + ETag/304 +
 * invalidation on admin writes) and structured slow-query logging.
 */

describe('PublicCacheService', () => {
  it('serves within TTL and expires after it', () => {
    const cache = new PublicCacheService();
    cache.set('menu:/api/v1/public/menu', { items: [1] }, 30, 1_000);
    expect(cache.get('menu:/api/v1/public/menu', 30_999)?.data).toEqual({
      items: [1],
    });
    expect(cache.get('menu:/api/v1/public/menu', 31_001)).toBeNull();
  });

  it('invalidates a whole namespace and only that namespace', () => {
    const cache = new PublicCacheService();
    cache.set('menu:/a', 1, 60);
    cache.set('menu:/b', 2, 60);
    cache.set('theme:/c', 3, 60);
    expect(cache.invalidateNamespace('menu')).toBe(2);
    expect(cache.get('menu:/a')).toBeNull();
    expect(cache.get('theme:/c')?.data).toBe(3);
  });

  it('clones payloads so callers cannot poison the cached copy', () => {
    const cache = new PublicCacheService();
    const original = { items: [{ name: 'Soup' }] };
    cache.set('content:/x', original, 60);
    original.items[0]!.name = 'Mutated';
    const first = cache.get<{ items: { name: string }[] }>('content:/x');
    expect(first?.data.items[0]!.name).toBe('Soup');
    first!.data.items[0]!.name = 'Mutated again';
    expect(
      cache.get<{ items: { name: string }[] }>('content:/x')?.data.items[0]!
        .name,
    ).toBe('Soup');
  });

  it('bounds memory: oldest entries evict past the cap', () => {
    const cache = new PublicCacheService(3);
    for (let i = 0; i < 5; i += 1) cache.set(`menu:/${i}`, i, 60);
    expect(cache.size).toBe(3);
    expect(cache.get('menu:/0')).toBeNull();
    expect(cache.get('menu:/4')?.data).toBe(4);
  });
});

describe('ETag helpers', () => {
  it('is stable for equal payloads and changes with the payload', () => {
    expect(computeETag({ a: 1 })).toBe(computeETag({ a: 1 }));
    expect(computeETag({ a: 1 })).not.toBe(computeETag({ a: 2 }));
    expect(computeETag({ a: 1 })).toMatch(/^"[^"]+"$/);
  });

  it('matches If-None-Match: exact, list, weak and *', () => {
    const etag = computeETag({ a: 1 });
    expect(ifNoneMatchMatches(etag, etag)).toBe(true);
    expect(ifNoneMatchMatches(`"other", ${etag}`, etag)).toBe(true);
    expect(ifNoneMatchMatches(`W/${etag}`, etag)).toBe(true);
    expect(ifNoneMatchMatches('*', etag)).toBe(true);
    expect(ifNoneMatchMatches('"other"', etag)).toBe(false);
    expect(ifNoneMatchMatches(undefined, etag)).toBe(false);
  });
});

describe('slow-query logging helpers', () => {
  it('defaults to 500ms and rejects invalid thresholds', () => {
    expect(parseSlowQueryMs(undefined)).toBe(500);
    expect(parseSlowQueryMs('250')).toBe(250);
    expect(parseSlowQueryMs('nonsense')).toBe(500);
    expect(parseSlowQueryMs('0')).toBe(500);
    expect(parseSlowQueryMs('-5')).toBe(500);
  });

  it('logs structured entries only at/above the threshold', () => {
    expect(
      buildSlowQueryLog({ duration: 499, query: 'SELECT 1' }, 500),
    ).toBeNull();
    expect(
      buildSlowQueryLog(
        { duration: 750, query: 'SELECT * FROM "Order" WHERE id = $1', target: 'quaint' },
        500,
      ),
    ).toEqual({
      event: 'db.slow_query',
      durationMs: 750,
      thresholdMs: 500,
      target: 'quaint',
      query: 'SELECT * FROM "Order" WHERE id = $1',
    });
  });

  it('scrubs literals (no params/PII) from logged SQL', () => {
    const scrubbed = sanitizeQueryForLog(
      "SELECT * FROM \"Customer\" WHERE email = 'guest@example.com' AND phone = 15551234567",
    );
    expect(scrubbed).not.toContain('guest@example.com');
    expect(scrubbed).not.toContain('15551234567');
    expect(scrubbed).toContain('"Customer"');
  });
});

// --- End-to-end through a real Nest app (envelope interceptor included) ---

let menuCalls = 0;
let menuVersion = 1;

@Controller('public/menu')
class FakePublicMenuController {
  @PublicCache({ namespace: 'menu', maxTtlSeconds: 30 })
  @Get()
  getMenu() {
    menuCalls += 1;
    return { version: menuVersion };
  }
}

@Controller('admin/menu')
class FakeAdminMenuController {
  @InvalidatePublicCache('menu')
  @Post('items')
  createItem() {
    menuVersion += 1;
    return { ok: true };
  }

  @InvalidatePublicCache('menu')
  @Post('broken')
  broken(): never {
    throw new Error('write failed');
  }
}

describe('PublicCacheInterceptor (HTTP)', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FakePublicMenuController, FakeAdminMenuController],
      providers: [
        PublicCacheService,
        { provide: ConfigService, useValue: { get: () => 60 } },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
        { provide: APP_INTERCEPTOR, useClass: PublicCacheInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // Round 33A: mirror main.ts — no Express-generated weak ETag.
    (
      app.getHttpAdapter().getInstance() as {
        set: (key: string, value: unknown) => void;
      }
    ).set('etag', false);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('caches the second GET (handler runs once) with ETag + max-age', async () => {
    const first = await fetch(`${base}/public/menu`);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-cache')).toBe('MISS');
    expect(first.headers.get('cache-control')).toContain('max-age=30');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(((await first.json()) as { data: unknown }).data).toEqual({ version: 1 });

    const second = await fetch(`${base}/public/menu`);
    expect(second.headers.get('x-cache')).toBe('HIT');
    expect(second.headers.get('etag')).toBe(etag);
    expect(((await second.json()) as { data: unknown }).data).toEqual({ version: 1 });
    expect(menuCalls).toBe(1);
  });

  it('answers If-None-Match with a bodiless 304', async () => {
    const first = await fetch(`${base}/public/menu`);
    const etag = first.headers.get('etag')!;
    await first.text();
    const conditional = await fetch(`${base}/public/menu`, {
      headers: { 'If-None-Match': etag },
    });
    expect(conditional.status).toBe(304);
    expect(await conditional.text()).toBe('');
    expect(conditional.headers.get('etag')).toBe(etag);
  });

  it('never serves the shared cache to an authenticated request', async () => {
    const before = menuCalls;
    const res = await fetch(`${base}/public/menu`, {
      headers: { Authorization: 'Bearer some-token' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    // Round 33A: documented no-validator bypass (etag-round33a.spec).
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('x-cache')).toBeNull();
    expect(menuCalls).toBe(before + 1);
    await res.text();
  });

  it('a failed admin write does not invalidate; a successful one does', async () => {
    const failed = await fetch(`${base}/admin/menu/broken`, { method: 'POST' });
    expect(failed.status).toBe(500);
    await failed.text();
    const stillCached = await fetch(`${base}/public/menu`);
    expect(stillCached.headers.get('x-cache')).toBe('HIT');
    await stillCached.text();

    const write = await fetch(`${base}/admin/menu/items`, { method: 'POST' });
    expect(write.status).toBe(201);
    await write.text();
    const fresh = await fetch(`${base}/public/menu`);
    expect(fresh.headers.get('x-cache')).toBe('MISS');
    expect(((await fresh.json()) as { data: unknown }).data).toEqual({ version: 2 });
  });
});
