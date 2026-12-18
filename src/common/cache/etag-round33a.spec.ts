import {
  Controller,
  Get,
  Post,
  Res,
  StreamableFile,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import { readFileSync } from 'fs';
import { request as httpRequest } from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { PublicCache } from './public-cache.decorator';
import { PublicCacheInterceptor } from './public-cache.interceptor';
import { PublicCacheService } from './public-cache.service';
import { ResponseInterceptor } from '../interceptors/response.interceptor';

/**
 * Round 33A: credentialed public-cache responses carried Express's
 * default weak W/ ETag even though the OpenAPI contract says
 * "no ETag/X-Cache" on bypass (main.ts never disabled Express etag
 * generation, which happens at res.json() send time — after the
 * cache interceptor). Fix: main.ts sets `etag: false` globally
 * (nothing relied on the weak validator: the public cache sets its
 * own strong ETag, downloads are StreamableFile pipes), and the
 * interceptor strips handler-set validators + conditional request
 * headers on bypass/private paths so Express's `fresh` check cannot
 * answer `If-None-Match: *` with a bodiless 304.
 *
 * Round 34C: that phantom 304 also existed on every non-cache
 * route (no validator emitted, envelope requestId differs per
 * request, so no valid cached copy can exist). The global cache
 * interceptor now strips conditional headers on every path except
 * anonymous public-cache GETs; the tests below pin both halves —
 * full bodies off-cache, the documented 304 flow on-cache.
 *
 * This app is wired like main.ts for the etag setting; the source
 * pin below keeps the two from drifting apart.
 */

let menuCalls = 0;
let handlerPrivate = false;

@Controller('public/menu')
class FakePublicMenuController {
  @PublicCache({ namespace: 'menu', maxTtlSeconds: 30 })
  @Get()
  getMenu(@Res({ passthrough: true }) res: Response) {
    menuCalls += 1;
    if (handlerPrivate) {
      // A handler that marks its own response private and (wrongly)
      // sets validators: the interceptor must not let them survive.
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('ETag', 'W/"handler-set"');
      res.setHeader('X-Cache', 'HIT');
    }
    return { version: 1 };
  }
}

class RejectGuard implements CanActivate {
  canActivate(): never {
    throw new UnauthorizedException('nope');
  }
}

@Controller('plain')
class FakePlainController {
  @Get()
  getPlain() {
    return { ok: true };
  }

  @Post()
  createPlain() {
    return { ok: true };
  }

  // Guard rejections never reach the interceptor (round 34C pin:
  // Express `fresh` only converts 2xx/304, so this stays a 401).
  @UseGuards(RejectGuard)
  @Get('guarded')
  getGuarded() {
    return { ok: true };
  }

  @Get('download')
  download() {
    return new StreamableFile(Buffer.from('a,b\n1,2'), {
      type: 'text/csv',
      disposition: 'attachment; filename="export.csv"',
    });
  }

  @Get('boom')
  boom(): never {
    throw new Error('boom');
  }
}

describe('round33A ETag correctness (HTTP, wired like main.ts)', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FakePublicMenuController, FakePlainController],
      providers: [
        PublicCacheService,
        { provide: ConfigService, useValue: { get: () => 60 } },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
        { provide: APP_INTERCEPTOR, useClass: PublicCacheInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // Mirrors main.ts round 33A (pinned by source below).
    const expressApp = app.getHttpAdapter().getInstance() as {
      set: (key: string, value: unknown) => void;
    };
    expressApp.set('etag', false);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  // Raw http for conditional requests: undici fetch adds
  // `Cache-Control: no-cache` alongside If-None-Match, which makes
  // Express's `fresh` check return false and would mask exactly the
  // 304-conversion these tests exist to pin. Browsers/curl do not.
  const raw = (
    method: string,
    path: string,
    headers: Record<string, string>,
  ): Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }> =>
    new Promise((resolve, reject) => {
      const { port } = app.getHttpServer().address() as AddressInfo;
      const req = httpRequest(
        { host: '127.0.0.1', port, method, path, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('error', reject);
      req.end();
    });
  const rawGet = (path: string, headers: Record<string, string>) =>
    raw('GET', path, headers);

  it('main.ts disables Express etag generation', () => {
    const main = readFileSync(join(__dirname, '..', '..', 'main.ts'), 'utf8');
    expect(main).toContain("expressApp.set('etag', false)");
  });

  it('anonymous cache flow unchanged: MISS/HIT, strong ETag, 304', async () => {
    const first = await fetch(`${base}/public/menu`);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-cache')).toBe('MISS');
    expect(first.headers.get('cache-control')).toBe(
      'public, max-age=30, must-revalidate',
    );
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"[^"]+"$/); // strong, never W/
    await first.text();

    const second = await fetch(`${base}/public/menu`);
    expect(second.headers.get('x-cache')).toBe('HIT');
    expect(second.headers.get('etag')).toBe(etag);
    await second.text();
    expect(menuCalls).toBe(1);

    const conditional = await fetch(`${base}/public/menu`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(conditional.status).toBe(304);
    expect(await conditional.text()).toBe('');
    expect(conditional.headers.get('etag')).toBe(etag);
    expect(conditional.headers.get('x-cache')).toBe('HIT');
    expect(conditional.headers.get('cache-control')).toContain('max-age=30');
  });

  it.each([
    ['Authorization', { Authorization: 'Bearer some-token' }],
    ['Cookie', { Cookie: 'session=abc' }],
  ])(
    'credentialed (%s) bypass: full body, no ETag/X-Cache, handler re-runs',
    async (_label, headers) => {
      const before = menuCalls;
      const res = await fetch(`${base}/public/menu`, { headers });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('etag')).toBeNull();
      expect(res.headers.get('x-cache')).toBeNull();
      expect(((await res.json()) as { data: unknown }).data).toEqual({
        version: 1,
      });
      expect(menuCalls).toBe(before + 1);
    },
  );

  it('credentialed conditional headers are ignored, never a 304', async () => {
    const anonymous = await fetch(`${base}/public/menu`);
    const etag = anonymous.headers.get('etag')!;
    await anonymous.text();

    const conditionals: Record<string, string>[] = [
      { 'If-None-Match': '*' },
      { 'If-None-Match': etag },
      { 'If-Modified-Since': new Date(Date.now() + 60_000).toUTCString() },
    ];
    for (const conditional of conditionals) {
      const before = menuCalls;
      const res = await rawGet('/public/menu', {
        Authorization: 'Bearer some-token',
        ...conditional,
      });
      expect(res.status).toBe(200);
      expect(res.headers.etag).toBeUndefined();
      expect(
        (JSON.parse(res.body) as { data: unknown }).data,
      ).toEqual({ version: 1 });
      expect(menuCalls).toBe(before + 1);
    }
  });

  it('handler-private cached route: handler validators stripped, no 304', async () => {
    handlerPrivate = true;
    try {
      const res = await rawGet('/public/menu?private=1', {
        'If-None-Match': '*',
      });
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers.etag).toBeUndefined();
      expect(res.headers['x-cache']).toBeUndefined();
      expect(res.body).toContain('"version":1');
    } finally {
      handlerPrivate = false;
    }
  });

  it('non-cache route: no ETag (Express weak validator is gone)', async () => {
    const res = await fetch(`${base}/plain`);
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('x-cache')).toBeNull();
    await res.text();
  });

  it('round34C: non-cache route conditional headers are ignored, never a 304', async () => {
    // No validator is emitted off-cache and the envelope requestId
    // differs per request, so no cached copy can be valid: every
    // conditional shape must get the full 200 body.
    const conditionals: Record<string, string>[] = [
      { 'If-None-Match': '*' },
      { 'If-None-Match': '"some-tag"' },
      { 'If-Modified-Since': new Date(Date.now() + 60_000).toUTCString() },
      {
        'If-None-Match': '*',
        'If-Modified-Since': new Date(Date.now() + 60_000).toUTCString(),
      },
    ];
    for (const conditional of conditionals) {
      const res = await rawGet('/plain', conditional);
      expect(res.status).toBe(200);
      expect(res.headers.etag).toBeUndefined();
      expect((JSON.parse(res.body) as { data: unknown }).data).toEqual({
        ok: true,
      });
    }
  });

  it('round34C: HEAD and POST conditional headers never 304 either', async () => {
    const head = await raw('HEAD', '/plain', { 'If-None-Match': '*' });
    expect(head.status).toBe(200);
    expect(head.headers.etag).toBeUndefined();
    expect(head.body).toBe(''); // HEAD: headers only, by definition

    // HEAD on a cache route is not the documented conditional GET.
    const before = menuCalls;
    const cacheHead = await raw('HEAD', '/public/menu', {
      'If-None-Match': '*',
    });
    expect(cacheHead.status).toBe(200);
    expect(cacheHead.headers.etag).toBeUndefined();
    expect(menuCalls).toBe(before + 1);

    const post = await raw('POST', '/plain', { 'If-None-Match': '*' });
    expect(post.status).toBe(201);
    expect((JSON.parse(post.body) as { data: unknown }).data).toEqual({
      ok: true,
    });
  });

  it('round34C: anonymous cache If-None-Match * still 304s with the ETag', async () => {
    const first = await rawGet('/public/menu?star=1', {});
    expect(first.status).toBe(200);
    const etag = first.headers.etag;
    expect(etag).toMatch(/^"[^"]+"$/);

    const star = await rawGet('/public/menu?star=1', {
      'If-None-Match': '*',
    });
    expect(star.status).toBe(304);
    expect(star.headers.etag).toBe(etag);
    expect(star.body).toBe('');
  });

  it('round34C: If-Modified-Since is not a validator even on cache routes', async () => {
    const future = new Date(Date.now() + 60_000).toUTCString();
    const imsOnly = await rawGet('/public/menu?ims=1', {
      'If-Modified-Since': future,
    });
    expect(imsOnly.status).toBe(200);
    expect(imsOnly.body).toContain('"version":1');
    expect(imsOnly.headers['last-modified']).toBeUndefined();

    // A non-matching tag plus a future date is still a full 200:
    // If-None-Match decides, the date must not override it.
    const mismatch = await rawGet('/public/menu?ims=1', {
      'If-None-Match': '"not-the-etag"',
      'If-Modified-Since': future,
    });
    expect(mismatch.status).toBe(200);
    expect(mismatch.body).toContain('"version":1');
  });

  it('download (StreamableFile) and error responses carry no ETag', async () => {
    const download = await fetch(`${base}/plain/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get('etag')).toBeNull();
    expect(await download.text()).toContain('a,b');

    const error = await fetch(`${base}/plain/boom`);
    expect(error.status).toBe(500);
    expect(error.headers.get('etag')).toBeNull();
    await error.text();
  });

  it('round34C: conditional headers never swallow downloads or errors', async () => {
    const download = await rawGet('/plain/download', {
      'If-None-Match': '*',
      'If-Modified-Since': new Date(Date.now() + 60_000).toUTCString(),
    });
    expect(download.status).toBe(200);
    expect(download.headers.etag).toBeUndefined();
    expect(download.body).toContain('a,b');

    // Handler error (interceptor ran, stripped) and guard/404
    // rejections (interceptor never ran): Express `fresh` only
    // converts 2xx/304, so all keep their status and body.
    const boom = await rawGet('/plain/boom', { 'If-None-Match': '*' });
    expect(boom.status).toBe(500);
    expect(boom.body).toContain('Internal server error');

    const guarded = await rawGet('/plain/guarded', {
      'If-None-Match': '*',
    });
    expect(guarded.status).toBe(401);
    expect(guarded.body).toContain('nope');

    const missing = await rawGet('/no-such-route', {
      'If-None-Match': '*',
    });
    expect(missing.status).toBe(404);
    expect(missing.body).toContain('404');
  });
});
