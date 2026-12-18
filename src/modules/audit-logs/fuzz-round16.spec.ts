import { request as httpRequest } from 'http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { requestIdHandler } from '../../common/middleware/request-id.middleware';
import { createCompressionMiddleware } from '../../common/middleware/compression.middleware';
import {
  captureRawBody,
  verifyJsonBodyWithRawBody,
} from '../../common/middleware/json-body-guard';
import { setApiGlobalPrefix } from '../../config/swagger';
import { PrismaService } from '../../database/prisma.service';
import { toErrorEnvelope } from '../../common/filters/all-exceptions.filter';

/**
 * Round-16 adversarial fuzz: random malformed JSON bodies / queries /
 * path params / guest headers against EVERY public endpoint, through a
 * real Nest test app wired like src/main.ts (rawBody, bodyParser off,
 * request-id first, compression, capped JSON parser with the duplicate
 * -key/depth verify hook, urlencoded parser, /api/v1 prefix).
 *
 * The database is an empty-DB fake Prisma (reads miss, writes raise
 * Prisma P2025): a malformed request must be rejected by the parser /
 * Zod pipe / service lookup, never reach a write that "succeeds", and
 * never surface as a 500. That isolates the property under test —
 * input handling — from DB availability (round 12 owns DB-down).
 *
 * Contract asserted:
 *  - Strict tier (genuinely malformed body/query/param): status is
 *    exactly one of 400 / 404 / 409 / 429. Never 500, never 401/403
 *    (these routes are @Public), never a success.
 *  - Ignorable-input tier (unknown query params on cacheable public
 *    GETs, junk Authorization on @Public routes — both ignored by
 *    design so utm_* links and stale tokens do not break the menu):
 *    never 5xx.
 *  - No stack leak in any response: no stack frames, file paths,
 *    node_modules, Prisma internals; error bodies keep the standard
 *    envelope with statusCode echoing the HTTP status.
 *  - Deterministic: mulberry32 with a fixed seed, so a failure prints
 *    the exact case index and reproduces byte-for-byte.
 *
 * Defects found & fixed this round:
 *  - Duplicate JSON keys were ACCEPTED (last value wins): Nest's
 *    rawBody:true overwrites the useBodyParser `verify` option, so
 *    the round-11 duplicate-key/depth guard never ran in production.
 *    main.ts now boots rawBody:false with composed verify hooks that
 *    capture req.rawBody (Stripe bytes) and run the guard.
 *  - Schema-valid strings carrying U+0000 / a lone surrogate (contact
 *    message, search term, …) passed every Zod schema and reached
 *    Prisma/PostgreSQL, which cannot store either — an unmapped
 *    Prisma error, i.e. a 500 for client input. ZodValidationPipe now
 *    rejects both characters anywhere in body/query/param input.
 *  - The exception filter mapped only a subset of Prisma known-request
 *    codes; client-input codes (P2000 value too long, P2020 out of
 *    range, P2019 input error, P2023 inconsistent column data, P2029
 *    parameter limit, P2033 number too large, …) fell through to 500.
 *    They now map to 400, referenced-record codes to 404, and
 *    relation-shape codes to 409 (pinned by unit cases below).
 *
 * Two deliberate non-strict statuses are pinned separately, not fuzzed
 * into the strict set: oversized body -> 413 and unsupported
 * Content-Type -> 415 (round-8 contract, docs/api/http-status.md).
 */

const SEED = 0x16f00d;
const STRICT_STATUSES = new Set([400, 404, 409, 429]);
const LEAK =
  /(\bat\s+[\w$.<>]+\s*\(|node_modules|PrismaClient|\/home\/|src\/modules|"stack"\s*:|at\s+Object\.)/;

/** mulberry32: tiny deterministic PRNG (no new dependency). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rec = Record<string, unknown>;

/**
 * Empty-database Prisma fake. Any model access returns a delegate whose
 * reads miss (null / [] / 0) and whose writes raise P2025 (record not
 * found -> 404 in the filter), so a request that slips past validation
 * still cannot produce a success or a 500 from the fake itself.
 */
function emptyDbPrisma(): Rec {
  const notFound = (): never => {
    throw new Prisma.PrismaClientKnownRequestError('record not found', {
      code: 'P2025',
      clientVersion: 'fuzz',
    });
  };
  const delegate: Rec = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        if (prop.startsWith('findUnique') || prop.startsWith('findFirst')) {
          return prop.endsWith('OrThrow')
            ? async () => notFound()
            : async () => null;
        }
        if (prop === 'findMany' || prop === 'groupBy') return async () => [];
        if (prop === 'count') return async () => 0;
        if (prop === 'aggregate') {
          return async () => ({
            _count: { _all: 0 },
            _sum: {},
            _avg: {},
            _min: {},
            _max: {},
          });
        }
        return async () => notFound();
      },
    },
  );
  const prisma: Rec = new Proxy(
    {
      ping: async () => true,
      onModuleInit: async () => undefined,
      onModuleDestroy: async () => undefined,
      $connect: async () => undefined,
      $disconnect: async () => undefined,
      $queryRaw: async () => [{ result: 1 }],
      $executeRaw: async () => 0,
      $transaction: async (arg: unknown) =>
        Array.isArray(arg)
          ? Promise.all(arg)
          : (arg as (tx: Rec) => Promise<unknown>)(prisma),
    },
    {
      get: (target, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        if (prop in target) return target[prop as keyof typeof target];
        return delegate;
      },
    },
  );
  return prisma;
}

/** Every @Public route (health excluded from the /api/v1 prefix). */
const POST_ROUTES = [
  '/api/v1/auth/register',
  '/api/v1/auth/login',
  '/api/v1/auth/refresh',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/reset-password',
  '/api/v1/auth/verify-email',
  '/api/v1/public/careers/resume-upload',
  '/api/v1/public/careers/applications',
  '/api/v1/public/roi/calculate',
  '/api/v1/public/enquiries/estimate',
  '/api/v1/public/enquiries',
  '/api/v1/public/events/:id/bookings',
  '/api/v1/public/events/bookings/:id/confirm-stub',
  '/api/v1/public/events/bookings/:id/cancel',
  '/api/v1/public/events/bookings/:id/payment-intent',
  '/api/v1/public/gift-card-orders',
  '/api/v1/public/gift-card-orders/:id/confirm-stub',
  '/api/v1/public/gift-cards/balance',
  '/api/v1/public/gift-cards/corporate-enquiries',
  '/api/v1/public/orders/quote',
  '/api/v1/public/orders',
  '/api/v1/public/orders/:id/track',
  '/api/v1/public/orders/:id/reorder',
  '/api/v1/public/orders/:id/payment-intent',
  '/api/v1/public/orders/:id/cancel',
  '/api/v1/payments/stripe/webhook',
  '/api/v1/payments/:id/confirm-status',
  '/api/v1/public/promotions/validate',
  '/api/v1/public/contact',
  '/api/v1/public/newsletter',
  '/api/v1/public/newsletter/confirm',
  '/api/v1/public/newsletter/unsubscribe',
  '/api/v1/public/reservations/availability',
  '/api/v1/public/reservations',
  '/api/v1/public/reservations/:id/lookup',
  '/api/v1/public/reservations/:id/resume-payment',
  '/api/v1/public/reservations/:id/cancel',
  '/api/v1/public/reservations/:id/modify',
  '/api/v1/public/reviews',
  '/api/v1/public/reviews/:id/helpful',
  '/api/v1/public/staff-invites/validate',
  '/api/v1/public/staff-invites/accept',
  '/api/v1/public/waitlist',
  '/api/v1/public/waitlist/:id/lookup',
  '/api/v1/public/waitlist/:id/claim',
  '/api/v1/public/waitlist/:id/extend',
  '/api/v1/public/waitlist/:id/leave',
];

/** Public GETs with a strict query schema: bad query -> 400. */
const GET_QUERY_ROUTES = [
  '/api/v1/public/careers',
  '/api/v1/public/events',
  '/api/v1/public/events/past',
  '/api/v1/public/gallery',
  '/api/v1/public/faq',
  '/api/v1/public/menu',
  '/api/v1/public/newsletter/confirm',
  '/api/v1/public/newsletter/unsubscribe',
  '/api/v1/public/reviews',
];

/** Public GETs keyed by a path param: junk param -> 400/404. */
const GET_PARAM_ROUTES = [
  '/api/v1/public/careers/:id',
  '/api/v1/public/events/:id',
  '/api/v1/public/media/:id/file',
  '/api/v1/public/menu/items/:id',
  '/api/v1/public/content/:id',
  '/api/v1/payments/:id/status',
  '/api/v1/public/reservations/:id',
  '/api/v1/public/waitlist/:id',
];

/** Cacheable public GETs: unknown query params are ignored by design. */
const GET_IGNORABLE_ROUTES = [
  '/health/live',
  // /health/ready is excluded: 503 DATABASE_UNAVAILABLE on an empty /
  // unmigrated DB is its designed answer (pinned separately below).
  '/api/v1/public/private-dining',
  '/api/v1/public/catering',
  '/api/v1/public/gift-cards/catalog',
  '/api/v1/public/loyalty/rules',
  '/api/v1/public/story',
  '/api/v1/public/press',
  '/api/v1/public/restaurant',
  '/api/v1/public/theme',
  ...GET_QUERY_ROUTES,
];

const JUNK_PARAMS = [
  '%00',
  '%E0%A4%A', // invalid UTF-8 percent-encoding
  '%ED%A0%80', // lone surrogate, percent-encoded
  '..%2f..%2fetc%2fpasswd',
  '%2e%2e%5cwindows',
  "'%20OR%201=1--",
  '<script>alert(1)</script>',
  'null',
  'undefined',
  '[]',
  '{}',
  '-1',
  '1e999',
  'a'.repeat(500),
  '%F0%9F%98%80'.repeat(20), // emoji run
  'EO-0000',
  'x%20y%09z',
];

const JUNK_STRINGS = [
  '',
  ' ',
  '\u0000',
  'a\u0000b',
  '\ud800', // lone surrogate
  '2026-02-30',
  '9999-12-31T99:99:99Z',
  '25:99',
  'not-an-email',
  'a@',
  '@b.com',
  "' OR 1=1 --",
  '<script>alert(1)</script>',
  '../../etc/passwd',
  'x'.repeat(5000),
  '😀'.repeat(200),
  'NaN',
  'Infinity',
  '-0',
  '0x10',
  '1e999',
  '\r\nSet-Cookie: evil=1',
  '${7*7}',
  '{{constructor}}',
];

/** Field names public schemas actually use; values are type-confused. */
const FIELD_POOL = [
  'email', 'password', 'name', 'firstName', 'lastName', 'phone', 'token',
  'code', 'date', 'time', 'guests', 'partySize', 'amount', 'amountCents',
  'items', 'quantity', 'price', 'priceCents', 'totalCents', 'subtotalCents',
  'type', 'status', 'message', 'subject', 'notes', 'address', 'city',
  'zip', 'country', 'currency', 'paymentId', 'orderId', 'reservationId',
  'eventId', 'menuItemId', 'variantId', 'modifierIds', 'promoCode',
  'giftCardCode', 'pin', 'designId', 'recipientEmail', 'senderName',
  'coverLetter', 'resumeUrl', 'roleId', 'rating', 'comment', 'title',
  'locationId', 'tableId', 'diningAreaId', 'durationMinutes', 'startsAt',
  'endsAt', 'fulfilmentType', 'tipCents', 'discountCents', 'seats',
  'ticketCount', 'company', 'website', 'budgetCents', 'headcount',
  'newPassword', 'currentPassword', 'refreshToken', 'inviteToken',
  'idempotencyKey', 'page', 'limit', 'sort', 'search', 'category',
];

interface FuzzCase {
  method: string;
  path: string;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  strict: boolean;
  label: string;
}

function pick<T>(rand: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rand() * arr.length)]!;
}

function junkValue(rand: () => number, depth = 0): unknown {
  const r = rand();
  if (depth < 2 && r < 0.18) {
    return [junkValue(rand, depth + 1), junkValue(rand, depth + 1)];
  }
  if (depth < 2 && r < 0.32) {
    return { nested: junkValue(rand, depth + 1), __fuzz: true };
  }
  if (r < 0.45) return pick(rand, JUNK_STRINGS);
  if (r < 0.58) {
    return pick(rand, [
      -1, -0.5, 0, 1.5, 1e21, Number.MAX_SAFE_INTEGER + 1, 2 ** 53, 0.1 + 0.2,
    ]);
  }
  if (r < 0.7) return pick(rand, [true, false, null]);
  if (r < 0.85) return pick(rand, JUNK_STRINGS);
  return { $gt: '' }; // NoSQL-operator shape
}

/**
 * One malformed body. Valid-JSON kinds always carry an unknown key plus
 * type-confused known fields, so a strict schema 400s on the unknown
 * key and a non-strict one 400s on the confused known field; action
 * endpoints with no body schema fall through to the empty-DB 404.
 */
function malformedBody(rand: () => number): string {
  const kind = Math.floor(rand() * 12);
  switch (kind) {
    case 0: // truncated / syntactically broken JSON
      return pick(rand, [
        '{"email":',
        '{"a":1,}',
        "{'a':1}",
        '{a:1}',
        '{"a":NaN}',
        '{"a":Infinity}',
        '{"a":undefined}',
        '[{"a":1}]extra',
        '\uFEFF{"a":1}',
        '{"a":"raw\ttab"}',
        '{"a":01}',
        '{"a":+1}',
        '{"a":.5}',
        '',
        '   ',
        '\u0000{"a":1}',
      ]);
    case 1: // duplicate keys (incl. unicode-escaped alias)
      return pick(rand, [
        '{"email":"a@b.com","email":"c@d.com"}',
        '{"amount":1,"amount":999999}',
        '{"a":1,"\\u0061":2}',
        '{"x":{"y":1,"y":2}}',
      ]);
    case 2: // excessive nesting
      return `${'{"a":'.repeat(80)}1${'}'.repeat(80)}`;
    case 3: // top-level non-object
      return pick(rand, [
        '[]', '[1,2,3]', '"hello"', '123', '-1', 'true', 'null',
        '[{"email":"a@b.com"}]', '[null]', '[[[[[[[[[[]]]]]]]]]]',
      ]);
    case 4: // prototype-pollution keys
      return pick(rand, [
        '{"__proto__":{"polluted":true}}',
        '{"constructor":{"prototype":{"polluted":true}}}',
        '{"a":{"__proto__":{"polluted":true}}}',
        '{"prototype":1,"__fuzz_unknown__":1}',
      ]);
    case 5: { // huge / non-finite numbers in known fields (raw: 1e999)
      const field = pick(rand, FIELD_POOL);
      return `{"${field}":1e999,"__fuzz_unknown__":1}`;
    }
    case 6: { // lone surrogate / null byte inside strings (raw escapes)
      const field = pick(rand, FIELD_POOL);
      return `{"${field}":"\\ud800\\u0000\\udfff","__fuzz_unknown__":1}`;
    }
    default: { // type-confused object with unknown key
      const obj: Rec = { __fuzz_unknown__: junkValue(rand) };
      const n = 3 + Math.floor(rand() * 8);
      for (let i = 0; i < n; i += 1) {
        obj[pick(rand, FIELD_POOL)] = junkValue(rand);
      }
      return JSON.stringify(obj);
    }
  }
}

function malformedQuery(rand: () => number): string {
  // Numeric keys (page/limit) reject scalar junk; string keys
  // (search/sort/status/…) legitimately accept any short string, so
  // they only get shape violations: array/object/duplicate/overlong.
  const numeric = pick(rand, ['page', 'limit']);
  const textual = pick(rand, [
    'sort', 'search', 'token', 'category', 'status', 'date',
    'locationId', 'phone', 'code',
  ]);
  const forms = [
    `${numeric}[]=1&${numeric}[]=2`,
    `${numeric}[__proto__]=polluted`,
    `${numeric}[nested][deep]=1`,
    `${numeric}=1&${numeric}=2`,
    `${numeric}=`,
    `${numeric}=%00`,
    `${numeric}=${'9'.repeat(1000)}`,
    `${numeric}=-1`,
    `${numeric}=1e999`,
    `${numeric}=99999999999999999999`,
    `${numeric}=%E0%A4%A`,
    `${numeric}=1.5`,
    `${numeric}=0x10`,
    `${textual}[]=1&${textual}[]=2`,
    `${textual}[nested][deep]=1`,
    `${textual}[__proto__]=polluted`,
    `${textual}=${'x'.repeat(1000)}`,
    `__fuzz_unknown__=${pick(rand, ['%00', '%ED%A0%80', 'x'.repeat(500), '%3Cscript%3E'])}`,
    `page=abc&limit=-5&sort[]=x`,
    `page=0&limit=0`,
    `page=100000000&limit=100000000`,
    `page=true&limit=false`,
    `token[]=a&token[]=b`,
    `token=${'t'.repeat(2000)}`,
  ];
  return pick(rand, forms);
}

function fillParam(route: string, rand: () => number): string {
  return route.replace(':id', pick(rand, JUNK_PARAMS));
}

function buildCases(): FuzzCase[] {
  const rand = rng(SEED);
  const cases: FuzzCase[] = [];

  // POST bodies: every public POST x 20 malformed bodies.
  for (const route of POST_ROUTES) {
    for (let i = 0; i < 20; i += 1) {
      cases.push({
        method: 'POST',
        path: fillParam(route, rand),
        body: malformedBody(rand),
        contentType: 'application/json',
        strict: true,
        label: `POST ${route} body#${i}`,
      });
    }
    // urlencoded confusion (qs nesting / pollution / duplicates).
    for (let i = 0; i < 3; i += 1) {
      cases.push({
        method: 'POST',
        path: fillParam(route, rand),
        body: pick(rand, [
          '__proto__[polluted]=1&email[]=a&email[]=b',
          'a[b][c][d][e][f][g][h][i][j][k]=1&__fuzz_unknown__=1',
          'email=a@b.com&email=c@d.com&password[]=x',
          `${'x=1&'.repeat(60)}__fuzz_unknown__=1`,
          'items[0][quantity]=-5&items[0][menuItemId][]=x',
        ]),
        contentType: 'application/x-www-form-urlencoded',
        strict: true,
        label: `POST ${route} urlencoded#${i}`,
      });
    }
    // Junk guest/idempotency headers with a malformed body.
    cases.push({
      method: 'POST',
      path: fillParam(route, rand),
      body: malformedBody(rand),
      contentType: 'application/json',
      headers: {
        'x-reservation-phone': pick(rand, ['x', '0'.repeat(200), '+', 'abc']),
        'x-waitlist-phone': pick(rand, ['x', '9'.repeat(200), '']),
        'idempotency-key': pick(rand, ['k'.repeat(500), 'a b c', '\\'.repeat(50)]),
      },
      strict: true,
      label: `POST ${route} headers`,
    });
  }

  // GET strict query routes x malformed queries.
  for (const route of GET_QUERY_ROUTES) {
    for (let i = 0; i < 16; i += 1) {
      cases.push({
        method: 'GET',
        path: `${route}?${malformedQuery(rand)}`,
        strict: true,
        label: `GET ${route} query#${i}`,
      });
    }
  }

  // GET param routes: every junk param shape, plus junk query on top.
  for (const route of GET_PARAM_ROUTES) {
    for (const param of JUNK_PARAMS) {
      cases.push({
        method: 'GET',
        path: `${route.replace(':id', param)}?${malformedQuery(rand)}`,
        headers: { 'x-reservation-phone': 'x', 'x-waitlist-phone': 'x' },
        strict: true,
        label: `GET ${route} param=${param.slice(0, 24)}`,
      });
    }
  }

  // Ignorable-input tier: never 5xx (200 allowed by design).
  for (const route of GET_IGNORABLE_ROUTES) {
    for (let i = 0; i < 4; i += 1) {
      cases.push({
        method: 'GET',
        path: `${route}?utm_source=fuzz&__fuzz_unknown__=${i}`,
        headers: { authorization: `Bearer ${pick(rand, ['junk', 'a.b.c', 'x'.repeat(300)])}` },
        strict: false,
        label: `GET ${route} ignorable#${i}`,
      });
    }
  }

  // Unknown / malformed routes themselves.
  for (const path of [
    '/api/v1/public/%E0%A4%A',
    '/api/v1/%00',
    '/api/v1/public/menu/%00',
    '/api/v1/does-not-exist?x[]=1',
    '/api/v1/auth/login/extra',
    `/${'a/'.repeat(100)}`,
  ]) {
    cases.push({
      method: 'POST',
      path,
      body: malformedBody(rand),
      contentType: 'application/json',
      strict: true,
      label: `POST unknown ${path.slice(0, 40)}`,
    });
  }

  return cases;
}

interface RawResponse {
  status: number;
  text: string;
}

describe('round16 fuzz: public endpoints never 500 on malformed input', () => {
  let app: NestExpressApplication;
  let moduleRef: TestingModule;
  let port: number;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    const env: Record<string, string> = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://fuzz:fuzz@127.0.0.1:5432/fuzz',
      JWT_ACCESS_SECRET: 'fuzz-test-secret-at-least-32-characters-long',
      JOBS_ENABLED: 'false',
      SWAGGER_ENABLED: 'false',
      // Throttling is not under test here (429 stays in the allowed
      // set); raise limits so ~1000 fuzz requests are all exercised.
      THROTTLE_LIMIT: '100000',
      AUTH_THROTTLE_LIMIT: '1000',
      BODY_LIMIT_KB: '64',
      LOG_LEVEL: 'error',
      // So the webhook test can prove req.rawBody capture still works.
      STRIPE_WEBHOOK_SECRET: 'whsec_fuzz_round16_test_secret',
    };
    for (const [k, v] of Object.entries(env)) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    // Dynamic import: env must exist before ConfigModule validates.
    const { AppModule } = await import('../../app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(emptyDbPrisma())
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      // Mirrors main.ts round 16: rawBody:false, composed verify hooks
      // (Nest rawBody:true would overwrite verify and kill the guard).
      rawBody: false,
      bodyParser: false,
      logger: false,
    });
    // Mirror src/main.ts wiring order.
    app.use(requestIdHandler);
    app.use(
      createCompressionMiddleware({ enabled: true, thresholdBytes: 1024 }),
    );
    app.useBodyParser('json', { limit: '64kb', verify: verifyJsonBodyWithRawBody });
    app.useBodyParser('urlencoded', {
      limit: '64kb',
      extended: true,
      parameterLimit: 200,
      verify: captureRawBody,
    });
    setApiGlobalPrefix(app);
    await app.listen(0);
    port = (app.getHttpServer().address() as { port: number }).port;
  }, 60_000);

  afterAll(async () => {
    const server = app?.getHttpServer();
    if (server?.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
    await app?.close();
    await moduleRef?.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function raw(c: FuzzCase): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method: c.method,
          path: c.path,
          headers: {
            connection: 'close',
            ...(c.body !== undefined
              ? {
                  'content-type': c.contentType ?? 'application/json',
                  'content-length': String(Buffer.byteLength(c.body)),
                }
              : {}),
            ...c.headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.setTimeout(10_000, () => req.destroy(new Error('fuzz timeout')));
      req.on('error', reject);
      if (c.body !== undefined) req.write(c.body);
      req.end();
    });
  }

  // Runs before the strict tier: contact/newsletter throttle at
  // 5/min, which the strict tier legitimately exhausts (429).
  it('DEFECT (round16): schema-valid NUL / lone-surrogate strings are 400, not 500', async () => {
    const validContact = {
      name: 'Alex',
      email: 'alex@example.com',
      message: 'Hello, I have a question.',
    };
    const bodies = [
      // Raw escapes: JSON.parse yields the actual control/surrogate
      // code units in an otherwise schema-valid body.
      JSON.stringify(validContact).replace('Alex', 'Al\\u0000ex'),
      JSON.stringify(validContact).replace('question', 'quest\\ud800ion'),
      JSON.stringify({ email: 'alex@example.com' }).replace(
        'alex',
        'al\\u0000ex',
      ),
    ];
    for (const [path, body] of [
      ['/api/v1/public/contact', bodies[0]!],
      ['/api/v1/public/contact', bodies[1]!],
      ['/api/v1/public/newsletter', bodies[2]!],
    ] as const) {
      const res = await raw({
        method: 'POST',
        path,
        body,
        contentType: 'application/json',
        strict: true,
        label: 'nul/surrogate body',
      });
      expect([path, res.status]).toEqual([path, 400]);
      expect(LEAK.test(res.text)).toBe(false);
    }
    // NUL arriving as a search query (percent-encoded). A percent-
    // encoded lone surrogate decodes to U+FFFD, never a surrogate, so
    // only the JSON-escape form above can reach the pipe as one.
    for (const q of ['search=a%00b']) {
      const res = await raw({
        method: 'GET',
        path: `/api/v1/public/reviews?${q}`,
        strict: true,
        label: 'nul/surrogate query',
      });
      expect([q, res.status]).toEqual([q, 400]);
    }
  });


  it('DEFECT (round16): duplicate JSON keys rejected; webhook rawBody still captured', async () => {
    const dup = await raw({
      method: 'POST',
      path: '/api/v1/auth/forgot-password',
      body: '{"email":"a@b.com","email":"c@d.com"}',
      contentType: 'application/json',
      strict: true,
      label: 'duplicate keys',
    });
    expect(dup.status).toBe(400);
    expect(dup.text).toContain('duplicate JSON key');

    // Guard also covers the webhook body, and a well-formed webhook
    // with a bad signature fails signature verification — not
    // "raw body is missing" — proving the composed verify hook still
    // captures req.rawBody after the rawBody:false change.
    const dupHook = await raw({
      method: 'POST',
      path: '/api/v1/payments/stripe/webhook',
      body: '{"id":"evt_1","id":"evt_2","type":"x","data":{"object":{}}}',
      contentType: 'application/json',
      headers: { 'stripe-signature': 't=1,v1=bad' },
      strict: true,
      label: 'webhook duplicate keys',
    });
    expect(dupHook.status).toBe(400);
    expect(dupHook.text).toContain('duplicate JSON key');

    const badSig = await raw({
      method: 'POST',
      path: '/api/v1/payments/stripe/webhook',
      body: '{"id":"evt_1","type":"x","data":{"object":{}}}',
      contentType: 'application/json',
      headers: { 'stripe-signature': 't=1,v1=bad' },
      strict: true,
      label: 'webhook bad signature',
    });
    expect(badSig.status).toBe(400);
    expect(badSig.text).toContain('signature verification failed');
    expect(badSig.text).not.toContain('raw body is missing');
  });

  it('strict tier: only 400/404/409/429, no stack leak, envelope intact', async () => {
    const cases = buildCases().filter((c) => c.strict);
    expect(cases.length).toBeGreaterThan(1100);
    const failures: string[] = [];
    for (const [index, c] of cases.entries()) {
      const res = await raw(c);
      const problems: string[] = [];
      if (!STRICT_STATUSES.has(res.status)) {
        problems.push(`status ${res.status} not in 400/404/409/429`);
      }
      if (LEAK.test(res.text)) problems.push('stack/internal leak');
      let parsed: Rec | undefined;
      try {
        parsed = JSON.parse(res.text) as Rec;
      } catch {
        problems.push('non-JSON error body');
      }
      if (parsed) {
        if (parsed.success !== false) problems.push('success !== false');
        if (parsed.statusCode !== res.status) {
          problems.push(`envelope statusCode ${String(parsed.statusCode)}`);
        }
        if (typeof parsed.code !== 'string' || !parsed.code) {
          problems.push('missing error code');
        }
        if (typeof parsed.requestId !== 'string' || !parsed.requestId) {
          problems.push('missing requestId');
        }
      }
      if (problems.length > 0) {
        failures.push(
          `#${index} ${c.label} ${c.method} ${c.path.slice(0, 120)} -> ` +
            `${problems.join('; ')} body=${(c.body ?? '').slice(0, 200)} :: ${res.text.slice(0, 300)}`,
        );
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('ignorable-input tier: unknown query / junk bearer never 5xx', async () => {
    const cases = buildCases().filter((c) => !c.strict);
    const failures: string[] = [];
    for (const c of cases) {
      const res = await raw(c);
      if (res.status >= 500 || LEAK.test(res.text)) {
        failures.push(
          `${c.label} -> ${res.status} :: ${res.text.slice(0, 300)}`,
        );
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('prototype pollution attempts do not pollute Object.prototype', async () => {
    for (const body of [
      '{"__proto__":{"polluted16":true}}',
      '{"constructor":{"prototype":{"polluted16":true}}}',
    ]) {
      const res = await raw({
        method: 'POST',
        path: '/api/v1/public/contact',
        body,
        contentType: 'application/json',
        strict: true,
        label: 'pollution',
      });
      expect(STRICT_STATUSES.has(res.status)).toBe(true);
    }
    const res = await raw({
      method: 'GET',
      path: '/api/v1/public/menu?__proto__[polluted16]=1&page[__proto__]=x',
      strict: true,
      label: 'pollution query',
    });
    expect(STRICT_STATUSES.has(res.status)).toBe(true);
    expect(({} as Rec).polluted16).toBeUndefined();
    expect((Object.prototype as Rec).polluted16).toBeUndefined();
  });


  it('DEFECT (round16): client-input Prisma codes map to 400/404/409, never 500', () => {
    const known = (code: string) =>
      new Prisma.PrismaClientKnownRequestError(`db detail ${code} host=secret`, {
        code,
        clientVersion: 'fuzz',
      });
    for (const code of [
      'P2000', 'P2004', 'P2006', 'P2007', 'P2011', 'P2012', 'P2013',
      'P2019', 'P2020', 'P2023', 'P2029', 'P2033',
    ]) {
      const env = toErrorEnvelope(known(code), 'r');
      expect([code, env.statusCode, env.code]).toEqual([
        code, 400, 'VALIDATION_ERROR',
      ]);
      expect(env.message).not.toContain('secret');
    }
    for (const code of ['P2001', 'P2015', 'P2018']) {
      expect(toErrorEnvelope(known(code), 'r').statusCode).toBe(404);
    }
    for (const code of ['P2014', 'P2017', 'P2035']) {
      expect(toErrorEnvelope(known(code), 'r').statusCode).toBe(409);
    }
  });

  it('/health/ready on an empty DB is its designed 503, no leak', async () => {
    const res = await raw({
      method: 'GET',
      path: '/health/ready?__fuzz_unknown__=1',
      strict: false,
      label: 'ready',
    });
    expect([200, 503]).toContain(res.status);
    expect(LEAK.test(res.text)).toBe(false);
  });

  it('pinned non-strict statuses: oversized 413, wrong media type 415', async () => {
    const big = await raw({
      method: 'POST',
      path: '/api/v1/public/contact',
      body: `{"message":"${'x'.repeat(70_000)}"}`,
      contentType: 'application/json',
      strict: false,
      label: 'oversized',
    });
    expect(big.status).toBe(413);
    expect(LEAK.test(big.text)).toBe(false);

    const wrongType = await raw({
      method: 'POST',
      path: '/api/v1/public/contact',
      body: '<xml>not json</xml>',
      contentType: 'text/xml',
      strict: false,
      label: 'wrong content type',
    });
    expect(wrongType.status).toBe(415);
    expect(LEAK.test(wrongType.text)).toBe(false);
  });
});
