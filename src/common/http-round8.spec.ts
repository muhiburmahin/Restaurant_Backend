import { HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import { createServer, request as httpRequest } from 'http';
import type { IncomingMessage, Server, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { gunzipSync } from 'zlib';
import { firstValueFrom, of } from 'rxjs';
import { AppError, ErrorCodes } from './errors/app-error';
import { toErrorEnvelope } from './filters/all-exceptions.filter';
import { IdempotencyInterceptor } from './idempotency/idempotency';
import { createCompressionMiddleware } from './middleware/compression.middleware';
import {
  ContentTypeMiddleware,
  isSupportedContentType,
  requestHasBody,
} from './middleware/content-type.middleware';
import { createRequestTimeoutMiddleware } from './middleware/request-timeout.middleware';
import type { RequestWithId } from './middleware/request-id.middleware';
import {
  isValidIdempotencyKey,
  validateGuestPhoneHeader,
} from './validation/header-validation';

/**
 * Round-8 checklist gap audit part 1: error-envelope fields
 * (path/timestamp/errorCode), HTTP status consistency
 * (405/413/415/422/502/504), response compression, per-request
 * timeout, and header validation. Middleware is exercised over a
 * real HTTP server (no supertest dependency), the filter as a pure
 * function. Contract: docs/api/http-status.md.
 */

type Middleware = (
  req: RequestWithId,
  res: ServerResponse,
  next: () => void,
) => void;

interface TestServer {
  port: number;
  close: () => Promise<void>;
}

async function startServer(
  middleware: Middleware,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<TestServer> {
  const server: Server = createServer((req, res) => {
    // Simulate RequestIdMiddleware + the bits of Express the
    // middleware uses (res.status().json()).
    const request = req as RequestWithId;
    request.requestId = 'req-round8';
    const response = res as ServerResponse & {
      status: (code: number) => typeof response;
      json: (body: unknown) => void;
      getHeader: (name: string) => string | number | string[] | undefined;
    };
    response.status = (code: number) => {
      response.statusCode = code;
      return response;
    };
    response.json = (body: unknown) => {
      if (!response.headersSent) {
        response.setHeader('Content-Type', 'application/json');
      }
      response.end(JSON.stringify(body));
    };
    middleware(request, response, () => handler(req, res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

interface RawResponse {
  status: number;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

function rawRequest(
  port: number,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: options.path ?? '/',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe('round8: error envelope path/timestamp/errorCode', () => {
  it('adds path, timestamp and errorCode, keeping every legacy field', () => {
    const env = toErrorEnvelope(
      new AppError(ErrorCodes.CONFLICT, 'Already exists.', HttpStatus.CONFLICT, {
        field: 'email',
      }),
      'req-1',
      { path: '/api/v1/auth/register', timestamp: '2026-12-18T00:00:00.000Z' },
    );
    expect(env).toEqual({
      success: false,
      statusCode: 409,
      code: 'CONFLICT',
      errorCode: 'CONFLICT',
      message: 'Already exists.',
      details: { field: 'email' },
      requestId: 'req-1',
      path: '/api/v1/auth/register',
      timestamp: '2026-12-18T00:00:00.000Z',
    });
  });

  it('defaults path to unknown and timestamp to a fresh ISO instant', () => {
    const before = Date.now();
    const env = toErrorEnvelope(new Error('boom'), 'req-2');
    expect(env.path).toBe('unknown');
    expect(env.errorCode).toBe(env.code);
    const parsed = Date.parse(env.timestamp);
    expect(Number.isNaN(parsed)).toBe(false);
    expect(parsed).toBeGreaterThanOrEqual(before - 1000);
    expect(env.timestamp).toMatch(/Z$/);
  });

  it('every mapping carries the new fields (validation, 404, 500)', () => {
    for (const err of [
      new AppError(ErrorCodes.VALIDATION_ERROR, 'bad', 400, { field: 'x' }),
      AppError.notFound('Menu item'),
      new Error('secret internals'),
    ]) {
      const env = toErrorEnvelope(err, 'r', { path: '/api/v1/x' });
      expect(env.errorCode).toBe(env.code);
      expect(env.path).toBe('/api/v1/x');
      expect(typeof env.timestamp).toBe('string');
      expect(env.message).not.toContain('secret');
    }
  });
});

describe('round8: HTTP status mapping (405/413/415/422/502/504)', () => {
  it('maps a thrown 405 to METHOD_NOT_ALLOWED and 422 to VALIDATION_ERROR', () => {
    const mna = toErrorEnvelope(
      new HttpException('nope', HttpStatus.METHOD_NOT_ALLOWED),
      'r',
    );
    expect([mna.statusCode, mna.code]).toEqual([405, 'METHOD_NOT_ALLOWED']);
    const unprocessable = toErrorEnvelope(
      new HttpException('semantic', HttpStatus.UNPROCESSABLE_ENTITY),
      'r',
    );
    expect([unprocessable.statusCode, unprocessable.code]).toEqual([
      422,
      'VALIDATION_ERROR',
    ]);
  });

  it('rewrites the throttler 429 class-name message (round 29C)', () => {
    const env = toErrorEnvelope(
      new HttpException(
        'ThrottlerException: Too Many Requests',
        HttpStatus.TOO_MANY_REQUESTS,
      ),
      'r',
    );
    expect([env.statusCode, env.code, env.message]).toEqual([
      429,
      'RATE_LIMITED',
      'Too many requests. Please try again later.',
    ]);
    // A custom 429 message from our own code is preserved.
    const custom = toErrorEnvelope(
      new HttpException('Slow down.', HttpStatus.TOO_MANY_REQUESTS),
      'r',
    );
    expect(custom.message).toBe('Slow down.');
  });

  it('maps body-parser entity.too.large (type field) to 413', () => {
    const err = Object.assign(new Error('request entity too large'), {
      type: 'entity.too.large',
      status: 413,
    });
    const env = toErrorEnvelope(err, 'r');
    expect([env.statusCode, env.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
  });

  it('maps unsupported charset/encoding to 415 and other multer limits to 400', () => {
    for (const type of ['charset.unsupported', 'encoding.unsupported']) {
      const env = toErrorEnvelope(Object.assign(new Error('x'), { type }), 'r');
      expect([env.statusCode, env.code]).toEqual([
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      ]);
    }
    const multer = toErrorEnvelope(
      Object.assign(new Error('x'), { code: 'LIMIT_UNEXPECTED_FILE' }),
      'r',
    );
    expect([multer.statusCode, multer.code]).toEqual([
      400,
      'VALIDATION_ERROR',
    ]);
  });

  it('provider failures are 502, provider timeouts are 504', () => {
    const stripeApi = toErrorEnvelope(
      Object.assign(new Error('boom'), { name: 'StripeAPIError' }),
      'r',
    );
    expect([stripeApi.statusCode, stripeApi.code]).toEqual([
      502,
      'PAYMENT_PROVIDER_ERROR',
    ]);
    const stripeConn = toErrorEnvelope(
      Object.assign(new Error('boom'), { name: 'StripeConnectionError' }),
      'r',
    );
    expect([stripeConn.statusCode, stripeConn.code]).toEqual([
      504,
      'GATEWAY_TIMEOUT',
    ]);
    const refused = toErrorEnvelope(
      Object.assign(new Error('connect ECONNREFUSED 10.0.0.9'), {
        code: 'ECONNREFUSED',
      }),
      'r',
    );
    expect([refused.statusCode, refused.code]).toEqual([
      502,
      'THIRD_PARTY_ERROR',
    ]);
    expect(refused.message).not.toContain('10.0.0.9');
    for (const err of [
      Object.assign(new Error('x'), { code: 'ETIMEDOUT' }),
      Object.assign(new Error('x'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
      Object.assign(new Error('x'), { name: 'TimeoutError' }),
    ]) {
      const env = toErrorEnvelope(err, 'r');
      expect([env.statusCode, env.code]).toEqual([504, 'GATEWAY_TIMEOUT']);
    }
  });

  it('thrown 502/503/504 HttpExceptions keep status and get their own code', () => {
    const cases: Array<[number, string]> = [
      [502, 'BAD_GATEWAY'],
      [503, 'SERVICE_UNAVAILABLE'],
      [504, 'GATEWAY_TIMEOUT'],
      [500, 'INTERNAL_ERROR'],
    ];
    for (const [status, code] of cases) {
      const env = toErrorEnvelope(
        new HttpException('internal detail at 10.0.0.5', status),
        'r',
      );
      expect([env.statusCode, env.code]).toEqual([status, code]);
      expect(env.message).not.toContain('10.0.0.5');
    }
  });

  it('never echoes the raw URL in Nest route-not-found messages', () => {
    const env = toErrorEnvelope(
      new NotFoundException('Cannot GET /api/v1/nope?token=secret'),
      'r',
      { path: '/api/v1/nope' },
    );
    expect(env.message).toBe('The requested route was not found.');
    expect(env.message).not.toContain('secret');
    const guest = toErrorEnvelope(
      new NotFoundException('Cannot DELETE /api/v1/public/reservations/EO-RES-SECRET'),
      'r',
    );
    expect(guest.message).not.toContain('EO-RES-SECRET');
  });

  it('normalises wrapped body-parser JSON errors', () => {
    const env = toErrorEnvelope(
      new HttpException(
        "Expected property name or '}' in JSON at position 1 (line 1 column 2)",
        HttpStatus.BAD_REQUEST,
      ),
      'r',
    );
    expect(env.message).toBe('Request body is not valid JSON.');
    expect(env.code).toBe('VALIDATION_ERROR');
  });

  it('AppError 502/504 keeps its code with a generic message', () => {
    const gateway = toErrorEnvelope(
      new AppError(ErrorCodes.THIRD_PARTY_ERROR, 'twilio said no', 502),
      'r',
    );
    expect([gateway.statusCode, gateway.code]).toEqual([
      502,
      'THIRD_PARTY_ERROR',
    ]);
    expect(gateway.message).not.toContain('twilio');
    const timeout = toErrorEnvelope(
      new AppError(ErrorCodes.GATEWAY_TIMEOUT, 'slow provider', 504),
      'r',
    );
    expect(timeout.message).toContain('timed out');
  });
});

describe('round8: 415 content-type middleware', () => {
  it('classifies supported media types (params and +json suffix allowed)', () => {
    for (const ok of [
      'application/json',
      'application/json; charset=utf-8',
      'application/vnd.api+json',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=----x',
    ]) {
      expect(isSupportedContentType(ok)).toBe(true);
    }
    for (const bad of ['text/plain', 'text/html', 'application/xml', '', undefined]) {
      expect(isSupportedContentType(bad)).toBe(false);
    }
    expect(requestHasBody({ headers: { 'content-length': '0' } })).toBe(false);
    expect(requestHasBody({ headers: { 'content-length': '12' } })).toBe(true);
    expect(requestHasBody({ headers: { 'transfer-encoding': 'chunked' } })).toBe(true);
    expect(requestHasBody({ headers: {} })).toBe(false);
  });

  it('rejects a text/plain body with the 415 envelope, passes json/no-body/GET', async () => {
    const middleware = new ContentTypeMiddleware();
    const server = await startServer(
      (req, res, next) => middleware.use(req, res as never, next),
      (req, res) => {
        req.resume();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      },
    );
    try {
      const rejected = await rawRequest(server.port, {
        method: 'POST',
        path: '/api/v1/public/orders?token=secret',
        headers: { 'Content-Type': 'text/plain' },
        body: 'hello',
      });
      expect(rejected.status).toBe(415);
      const envelope = JSON.parse(rejected.body.toString('utf8')) as Record<
        string,
        unknown
      >;
      expect(envelope).toMatchObject({
        success: false,
        statusCode: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        errorCode: 'UNSUPPORTED_MEDIA_TYPE',
        requestId: 'req-round8',
        path: '/api/v1/public/orders',
      });
      expect(typeof envelope.timestamp).toBe('string');
      expect(String(envelope.message)).toContain('application/json');

      const json = await rawRequest(server.port, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: '{"a":1}',
      });
      expect(json.status).toBe(200);

      const noBody = await rawRequest(server.port, { method: 'POST' });
      expect(noBody.status).toBe(200);

      const get = await rawRequest(server.port, {
        headers: { 'Content-Type': 'text/plain' },
      });
      expect(get.status).toBe(200);

      const missingType = await rawRequest(server.port, {
        method: 'POST',
        headers: { 'Content-Length': '5' },
        body: 'hello',
      });
      expect(missingType.status).toBe(415);
    } finally {
      await server.close();
    }
  });
});

describe('round8: per-request timeout middleware (504 envelope)', () => {
  it('sends 504 GATEWAY_TIMEOUT when the handler overruns', async () => {
    const middleware = createRequestTimeoutMiddleware(50);
    const server = await startServer(
      middleware as Middleware,
      (_req, res) => {
        setTimeout(() => {
          if (!res.writableEnded) res.end('too late');
        }, 250);
      },
    );
    try {
      const res = await rawRequest(server.port, { path: '/api/v1/slow' });
      expect(res.status).toBe(504);
      const envelope = JSON.parse(res.body.toString('utf8')) as Record<
        string,
        unknown
      >;
      expect(envelope).toMatchObject({
        success: false,
        statusCode: 504,
        code: 'GATEWAY_TIMEOUT',
        errorCode: 'GATEWAY_TIMEOUT',
        requestId: 'req-round8',
        path: '/api/v1/slow',
      });
      expect(typeof envelope.timestamp).toBe('string');
    } finally {
      await server.close();
    }
  });

  it('passes fast handlers and never cuts a started stream', async () => {
    const middleware = createRequestTimeoutMiddleware(80);
    const server = await startServer(middleware as Middleware, (req, res) => {
      if (req.url === '/stream') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('first-');
        setTimeout(() => res.end('second'), 160);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    try {
      const fast = await rawRequest(server.port);
      expect(fast.status).toBe(200);
      const stream = await rawRequest(server.port, { path: '/stream' });
      expect(stream.status).toBe(200);
      expect(stream.body.toString('utf8')).toBe('first-second');
    } finally {
      await server.close();
    }
  });
});

describe('round8: response compression', () => {
  const bigJson = JSON.stringify({ items: 'x'.repeat(4096) });

  async function withCompressionServer(
    enabled: boolean,
    run: (port: number) => Promise<void>,
  ): Promise<void> {
    const middleware = createCompressionMiddleware({
      enabled,
      thresholdBytes: 1024,
    });
    const server = await startServer(middleware as Middleware, (req, res) => {
      if (req.url === '/small') {
        // Express res.json()/res.send() always sets Content-Length,
        // which is what the compression threshold compares against.
        const body = '{"ok":true}';
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
      } else if (req.url === '/download') {
        res.writeHead(200, {
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename="export.csv"',
        });
        res.end(`a,b\n${'1,2\n'.repeat(2048)}`);
      } else if (req.url === '/image') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.alloc(8192, 7));
      } else if (req.url === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${'x'.repeat(4096)}\n\n`);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(bigJson);
      }
    });
    try {
      await run(server.port);
    } finally {
      await server.close();
    }
  }

  it('gzips large JSON when the client accepts it', async () => {
    await withCompressionServer(true, async (port) => {
      const res = await rawRequest(port, {
        headers: { 'Accept-Encoding': 'gzip' },
      });
      expect(res.status).toBe(200);
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(res.headers.vary).toContain('Accept-Encoding');
      expect(gunzipSync(res.body).toString('utf8')).toBe(bigJson);
      expect(res.body.length).toBeLessThan(bigJson.length);
    });
  });

  it('does not compress small bodies, downloads, images, SSE, or opt-outs', async () => {
    await withCompressionServer(true, async (port) => {
      for (const path of ['/small', '/download', '/image', '/events']) {
        const res = await rawRequest(port, {
          path,
          headers: { 'Accept-Encoding': 'gzip' },
        });
        expect(res.headers['content-encoding']).toBeUndefined();
      }
      const optOut = await rawRequest(port, {
        headers: { 'Accept-Encoding': 'gzip', 'x-no-compression': '1' },
      });
      expect(optOut.headers['content-encoding']).toBeUndefined();
      const noAccept = await rawRequest(port);
      expect(noAccept.headers['content-encoding']).toBeUndefined();
    });
  });

  it('COMPRESSION_ENABLED=false passes everything through', async () => {
    await withCompressionServer(false, async (port) => {
      const res = await rawRequest(port, {
        headers: { 'Accept-Encoding': 'gzip' },
      });
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.body.toString('utf8')).toBe(bigJson);
    });
  });
});

describe('round8: header validation', () => {
  it('accepts UUID/ULID/prefixed idempotency keys, rejects soup', () => {
    for (const ok of [
      '550e8400-e29b-41d4-a716-446655440000',
      '01J9ZQ8K7M6N5P4Q3R2S1T0VWX',
      'order-2026:retry_2.final~v1',
      'k1',
    ]) {
      expect(isValidIdempotencyKey(ok)).toBe(true);
    }
    for (const bad of ['', ' has space', 'key with spaces', '-leading', 'a/b', 'a?b', 'é'.repeat(4), 'x'.repeat(129)]) {
      expect(isValidIdempotencyKey(bad)).toBe(false);
    }
  });

  it('interceptor rejects malformed and repeated Idempotency-Key headers', async () => {
    const prisma = {
      idempotencyRecord: {
        create: jest.fn().mockResolvedValue({ id: 'r1' }),
        update: jest.fn().mockResolvedValue({}),
        delete: jest.fn(),
      },
    };
    const interceptor = new IdempotencyInterceptor(
      { get: () => 'orders.create' } as never,
      prisma as never,
    );
    const ctxWith = (headers: Record<string, unknown>) =>
      ({
        getHandler: () => function handler() {},
        switchToHttp: () => ({
          getRequest: () => ({ headers, body: {}, user: undefined }),
          getResponse: () => ({ statusCode: 201, status: jest.fn() }),
        }),
      }) as never;

    expect(() =>
      interceptor.intercept(
        ctxWith({ 'idempotency-key': 'bad key!' }),
        { handle: () => of(1) } as never,
      ),
    ).toThrow(/Idempotency-Key must start/);
    expect(() =>
      interceptor.intercept(
        ctxWith({ 'idempotency-key': ['a', 'b'] }),
        { handle: () => of(1) } as never,
      ),
    ).toThrow(/exactly one Idempotency-Key/);
    const ok = await firstValueFrom(
      interceptor.intercept(
        ctxWith({
          'idempotency-key': '550e8400-e29b-41d4-a716-446655440000',
        }),
        { handle: () => of({ ok: true }) } as never,
      ),
    );
    expect(ok).toEqual({ ok: true });
  });

  it('validates guest phone headers without echoing the number', () => {
    expect(validateGuestPhoneHeader(undefined, 'x-reservation-phone')).toBeUndefined();
    expect(validateGuestPhoneHeader('  ', 'x-waitlist-phone')).toBeUndefined();
    expect(
      validateGuestPhoneHeader(' (212) 555-0100 ', 'x-reservation-phone'),
    ).toBe('(212) 555-0100');
    expect(validateGuestPhoneHeader('+44 20 7946 0958', 'x-waitlist-phone')).toBe(
      '+44 20 7946 0958',
    );
    for (const bad of ['abc', '123', '1'.repeat(16), '+1-800-FLOWERS', 'x'.repeat(40)]) {
      let caught: unknown;
      try {
        validateGuestPhoneHeader(bad, 'x-reservation-phone');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AppError);
      const env = toErrorEnvelope(caught, 'r');
      expect(env.statusCode).toBe(400);
      expect(env.code).toBe('VALIDATION_ERROR');
      expect(env.message).toContain('x-reservation-phone');
      expect(env.message).not.toContain(bad);
      expect(env.details).toEqual([
        { field: 'x-reservation-phone', messages: [env.message] },
      ]);
    }
  });
});
