import { readFileSync } from 'fs';
import { join } from 'path';
import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';

/**
 * Round-12 frontend-contract readiness: the OpenAPI document generated
 * from the app (same builder main.ts serves at /api/docs) must be a
 * complete contract, and the committed snapshot docs/api/openapi.json
 * must match it exactly — regenerate with `npm run docs:openapi`.
 *
 * Preview mode instantiates no providers: no database, jobs or HTTP
 * listener starts, so this runs anywhere the unit suite runs.
 */

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface OperationLike {
  summary?: string;
  operationId?: string;
  responses?: Record<string, ResponseLike>;
  requestBody?: { content?: Record<string, { schema?: SchemaLike }> };
  parameters?: Array<{
    name: string;
    in?: string;
    required?: boolean;
    schema?: SchemaLike;
  }>;
}
interface ResponseLike {
  headers?: Record<string, { $ref?: string; schema?: SchemaLike }>;
  content?: Record<
    string,
    {
      schema?: SchemaLike;
      example?: Record<string, unknown>;
      examples?: Record<string, { $ref?: string }>;
    }
  >;
}
interface SchemaLike {
  $ref?: string;
  title?: string;
  type?: string;
  properties?: Record<string, SchemaLike>;
  required?: string[];
  items?: SchemaLike;
  additionalProperties?: boolean;
  not?: { required?: string[] };
  example?: unknown;
  allOf?: SchemaLike[];
  oneOf?: SchemaLike[];
  enum?: unknown[];
}

function operations(doc: OpenAPIObject): Array<[string, OperationLike]> {
  const found: Array<[string, OperationLike]> = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = (item as Record<string, unknown>)[method] as
        | OperationLike
        | undefined;
      if (operation) found.push([`${method.toUpperCase()} ${path}`, operation]);
    }
  }
  return found;
}

/** Mirror of the stable serialisation in scripts/export-openapi.mjs. */
function serialise(doc: OpenAPIObject): string {
  const sorted: Record<string, unknown> = { ...(doc as unknown as Record<string, unknown>) };
  sorted.paths = Object.fromEntries(
    Object.entries(doc.paths).sort(([a], [b]) => a.localeCompare(b)),
  );
  if (doc.components) {
    const components: Record<string, unknown> = { ...doc.components };
    for (const section of ['schemas', 'examples'] as const) {
      const entries = doc.components[section];
      if (entries) {
        components[section] = Object.fromEntries(
          Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)),
        );
      }
    }
    sorted.components = components;
  }
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

describe('OpenAPI frontend contract (round 12)', () => {
  let app: INestApplication;
  let document: OpenAPIObject;

  beforeAll(async () => {
    process.env.DATABASE_URL ??=
      'postgresql://openapi:openapi@localhost:5432/openapi_snapshot';
    process.env.JWT_ACCESS_SECRET ??= 'openapi-snapshot-placeholder-secret-0000';
    // Snapshot title is pinned to the demo brand (see export script).
    process.env.RESTAURANT_NAME = 'Ember & Oak';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../app.module');
    const { buildOpenApiDocument, setApiGlobalPrefix } = await import(
      '../config/swagger'
    );
    app = await NestFactory.create(AppModule, { preview: true, logger: false });
    setApiGlobalPrefix(app);
    document = buildOpenApiDocument(app);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it('every operation has a summary, responses, a 2xx and a unique operationId', () => {
    const ops = operations(document);
    expect(ops.length).toBeGreaterThan(300);
    const ids = new Set<string>();
    for (const [label, operation] of ops) {
      expect([label, operation.summary?.trim()]).toEqual([
        label,
        expect.any(String),
      ]);
      expect(operation.summary?.trim().length).toBeGreaterThan(0);
      const statuses = Object.keys(operation.responses ?? {});
      expect(statuses.length).toBeGreaterThan(0);
      expect(statuses.some((status) => status.startsWith('2'))).toBe(true);
      expect(operation.operationId).toBeTruthy();
      expect(ids.has(operation.operationId as string)).toBe(false);
      ids.add(operation.operationId as string);
    }
  });

  it('every component DTO schema is non-empty (no Object/Function placeholders)', () => {
    const schemas = (document.components?.schemas ?? {}) as Record<string, SchemaLike>;
    expect(Object.keys(schemas).length).toBeGreaterThan(100);
    expect(schemas).not.toHaveProperty('Object');
    expect(schemas).not.toHaveProperty('Function');
    for (const [name, schema] of Object.entries(schemas)) {
      const nonEmpty =
        (schema.properties && Object.keys(schema.properties).length > 0) ||
        (schema.allOf && schema.allOf.length > 0) ||
        (schema.oneOf && schema.oneOf.length > 0) ||
        (schema.enum && schema.enum.length > 0) ||
        (schema.type !== undefined && schema.type !== 'object');
      expect([name, nonEmpty]).toEqual([name, true]);
    }
  });

  it('error responses carry the ErrorEnvelopeDto schema and a matching example', () => {
    const examples = (document.components?.examples ?? {}) as Record<
      string,
      { value?: Record<string, unknown> }
    >;
    let checked = 0;
    for (const [label, operation] of operations(document)) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (Number(status) < 400) continue;
        const media = response.content?.['application/json'];
        expect([label, status, media?.schema?.$ref]).toEqual([
          label,
          status,
          '#/components/schemas/ErrorEnvelopeDto',
        ]);
        const ref = media?.examples?.envelope?.$ref ?? '';
        const example =
          media?.example ??
          examples[ref.replace('#/components/examples/', '')]?.value;
        expect(example).toMatchObject({
          success: false,
          statusCode: Number(status),
          requestId: expect.any(String),
          path: expect.any(String),
          timestamp: expect.any(String),
        });
        expect(example?.code).toBeTruthy();
        expect(example?.errorCode).toBe(example?.code);
        expect(example?.message).toBeTruthy();
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(4000);
    // The 400 example documents the field-level validation details shape.
    expect(examples.ErrorEnvelope400?.value?.details).toEqual([
      { field: 'partySize', messages: ['partySize must be at least 1'] },
    ]);
    // The 404 example documents the field-object details shape.
    expect(examples.ErrorEnvelope404?.value?.details).toEqual({
      field: 'code',
    });
  });

  it('error details is a oneOf of the three real shapes, with examples (round 25B)', () => {
    const schemas = (document.components?.schemas ?? {}) as Record<
      string,
      SchemaLike
    >;
    const details = schemas.ErrorEnvelopeDto?.properties?.details;
    const branches = details?.oneOf ?? [];
    expect(branches.map((branch) => branch.title)).toEqual([
      'ValidationErrorDetails',
      'FieldErrorDetail',
      'ConflictErrorDetail',
    ]);
    // Shape 1: validation array of named ValidationErrorDetailDto.
    expect(branches[0]?.type).toBe('array');
    expect(branches[0]?.items?.$ref).toBe(
      '#/components/schemas/ValidationErrorDetailDto',
    );
    expect(branches[0]?.example).toEqual([
      { field: 'partySize', messages: ['partySize must be at least 1'] },
    ]);
    expect(schemas.ValidationErrorDetailDto?.required).toEqual([
      'field',
      'messages',
    ]);
    // Shape 2: field object (non-validation), extra context allowed.
    expect(branches[1]?.allOf?.[0]?.$ref).toBe(
      '#/components/schemas/FieldErrorDetailDto',
    );
    expect(branches[1]?.allOf?.[1]?.additionalProperties).toBe(true);
    expect(branches[1]?.example).toEqual({
      field: 'status',
      status: 'COMPLETED',
    });
    expect(schemas.FieldErrorDetailDto?.required).toEqual(['field']);
    expect(schemas.FieldErrorDetailDto?.properties?.field?.type).toBe(
      'string',
    );
    // Shape 3: field-less conflict/context object; `not field` keeps
    // the oneOf unambiguous against shape 2.
    expect(branches[2]?.allOf?.[0]?.$ref).toBe(
      '#/components/schemas/ConflictErrorDetailDto',
    );
    expect(branches[2]?.allOf?.[1]?.additionalProperties).toBe(true);
    expect(branches[2]?.allOf?.[1]?.not?.required).toEqual(['field']);
    expect(branches[2]?.example).toEqual({
      entity: 'Reservation',
      from: 'COMPLETED',
      to: 'CONFIRMED',
    });
    expect(
      Object.keys(schemas.ConflictErrorDetailDto?.properties ?? {}).sort(),
    ).toEqual(['currentVersion', 'entity', 'expectedVersion', 'from', 'to']);
    expect(schemas.ConflictErrorDetailDto?.required).toBeUndefined();
  });

  it('every error response declares the x-request-id header (round 25B)', () => {
    const headers = (
      document.components as
        | { headers?: Record<string, { schema?: SchemaLike }> }
        | undefined
    )?.headers;
    expect(headers?.XRequestId?.schema?.type).toBe('string');
    expect(headers?.XRequestId?.schema?.example).toEqual(expect.any(String));
    let checked = 0;
    let cacheHeaders200 = 0;
    for (const [label, operation] of operations(document)) {
      for (const [status, response] of Object.entries(
        operation.responses ?? {},
      )) {
        if (status === '200' && response.headers?.ETag) {
          cacheHeaders200 += 1;
          // Success-envelope header declaration must not clobber the
          // public-cache validators (Nest replaces, not merges).
          expect(response.headers?.['X-Cache']).toBeTruthy();
          expect(response.headers?.['Cache-Control']).toBeTruthy();
        }
        if (Number(status) < 400) continue;
        expect([label, status, response.headers?.['x-request-id']?.$ref]).toEqual(
          [label, status, '#/components/headers/XRequestId'],
        );
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(4000);
    expect(cacheHeaders200).toBe(12); // round-32C: + private-dining/catering/gift-cards catalog
  });

  // Round 27A: success x-request-id via document post-processing
  // (hoistRequestIdHeader merges the $ref, so cache headers survive
  // — a decorator would clobber them, round 25B). Runtime sends it
  // on every response: requestIdHandler first in main.ts +
  // RequestIdMiddleware on all routes preset it on the Express
  // response, so 304s and StreamableFile downloads carry it too.
  it('every 2xx and 304 declares x-request-id, cache headers intact (round 27A)', () => {
    let success = 0;
    let notModified = 0;
    let downloads = 0;
    let cacheIntact = 0;
    let errors = 0;
    for (const [label, operation] of operations(document)) {
      for (const [status, response] of Object.entries(
        operation.responses ?? {},
      )) {
        const ref = response.headers?.['x-request-id']?.$ref;
        if (Number(status) >= 400) {
          // Error declarations unchanged from round 25B.
          expect([label, status, ref]).toEqual([
            label,
            status,
            '#/components/headers/XRequestId',
          ]);
          errors += 1;
          continue;
        }
        expect([label, status, ref]).toEqual([
          label,
          status,
          '#/components/headers/XRequestId',
        ]);
        if (status === '304') notModified += 1;
        else success += 1;
        if (!response.content?.['application/json'] && status !== '304') {
          downloads += 1; // StreamableFile: no envelope, header preset
        }
        if (response.headers?.ETag) {
          // Merged, not replaced: all three cache validators remain.
          expect(response.headers?.['X-Cache']).toBeTruthy();
          expect(response.headers?.['Cache-Control']).toBeTruthy();
          cacheIntact += 1;
        }
      }
    }
    expect(success).toBe(379);
    expect(notModified).toBe(12); // round-32C: + private-dining/catering/gift-cards catalog
    expect(downloads).toBe(4);
    // 12 public-cache routes x (200 + 304), cache headers 12/12 routes.
    expect(cacheIntact).toBe(24);
    expect(errors).toBe(4525);
  });

  it('success responses carry the SuccessEnvelopeDto schema', () => {
    let checked = 0;
    for (const [, operation] of operations(document)) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (!status.startsWith('2')) continue;
        const media = response.content?.['application/json'];
        if (!media) continue; // file downloads stream without the envelope
        // Plain envelope, or typed-data allOf wrapping the envelope
        // (round 21 typed auth/payment responses).
        const schema = media.schema as
          | { $ref?: string; allOf?: Array<{ $ref?: string }> }
          | undefined;
        const envelopeRef = '#/components/schemas/SuccessEnvelopeDto';
        expect(
          schema?.$ref === envelopeRef ||
            (schema?.allOf ?? []).some((part) => part.$ref === envelopeRef),
        ).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  // Round 25A: the last 15 generic success responses were typed, so
  // NO JSON 2xx response may fall back to the plain SuccessEnvelopeDto
  // (data: unknown) — every one pins data to a real DTO via the
  // typed-envelope allOf. File downloads carry no JSON content and
  // are the only 2xx responses without a typed data schema.
  it('zero generic JSON success responses: every 2xx data is a typed DTO (round 25A)', () => {
    const envelopeRef = '#/components/schemas/SuccessEnvelopeDto';
    const generic: string[] = [];
    let typed = 0;
    for (const [label, operation] of operations(document)) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (!status.startsWith('2')) continue;
        const media = response.content?.['application/json'];
        if (!media) continue; // file download: streams, no envelope
        const schema = media.schema as
          | {
              $ref?: string;
              allOf?: Array<{
                $ref?: string;
                properties?: { data?: { $ref?: string } };
              }>;
            }
          | undefined;
        const dataRef = (schema?.allOf ?? []).find(
          (part) => part.properties?.data?.$ref,
        )?.properties?.data?.$ref;
        if (schema?.$ref === envelopeRef || !dataRef) {
          generic.push(`${label} ${status}`);
        } else {
          // The pinned data DTO must be a real component schema.
          expect(
            document.components?.schemas?.[
              dataRef.replace('#/components/schemas/', '')
            ],
          ).toBeDefined();
          typed += 1;
        }
      }
    }
    expect(generic).toEqual([]);
    expect(typed).toBeGreaterThan(300);
  });

  it('previously-empty schemas are real DTOs (enquiries, pagination, menu filters)', () => {
    const enquiries = document.paths['/api/v1/public/enquiries']?.post as
      | OperationLike
      | undefined;
    expect(
      enquiries?.requestBody?.content?.['application/json']?.schema?.$ref,
    ).toBe('#/components/schemas/CreateEnquiryDto');
    const customers = document.paths['/api/v1/admin/customers']?.get as
      | OperationLike
      | undefined;
    const page = customers?.parameters?.find((parameter) => parameter.name === 'page');
    expect(page?.schema?.type).toBe('integer');
    const menu = document.paths['/api/v1/public/menu']?.get as
      | OperationLike
      | undefined;
    const dietary = menu?.parameters?.find(
      (parameter) => parameter.name === 'dietary',
    );
    expect(dietary?.schema?.type).toBe('string');
  });

  // Round 21A header-contract fixes (FRONTEND-INTEGRATION gaps 9-10).
  it('declares a relative same-origin server without double-prefixing /api/v1', () => {
    expect(document.servers).toEqual([
      expect.objectContaining({ url: '/' }),
    ]);
    // Paths already carry the global prefix; an /api/v1 server URL
    // would make generated clients call /api/v1/api/v1/...
    expect(Object.keys(document.paths)).toContain('/api/v1/public/menu');
  });

  it('declares Idempotency-Key once, optional, on every idempotent route', () => {
    const idempotentRoutes = [
      '/api/v1/public/orders',
      '/api/v1/public/reservations',
      '/api/v1/public/gift-card-orders',
      '/api/v1/public/enquiries',
      '/api/v1/public/events/{id}/bookings',
      '/api/v1/public/careers/applications',
      '/api/v1/admin/payments/{id}/refund',
      '/api/v1/admin/gift-cards/issue',
      '/api/v1/admin/gift-cards/corporate-orders',
    ];
    for (const path of idempotentRoutes) {
      const operation = document.paths[path]?.post as OperationLike;
      const headers = (operation.parameters ?? []).filter(
        (parameter) =>
          parameter.in === 'header' &&
          parameter.name.toLowerCase() === 'idempotency-key',
      );
      expect([path, headers]).toEqual([
        path,
        [expect.objectContaining({ required: false })],
      ]);
    }
    // And nowhere else, and no operation declares any header twice
    // (the old gift issue/corporate required+optional duplicate).
    for (const [label, operation] of operations(document)) {
      const names = (operation.parameters ?? [])
        .filter((parameter) => parameter.in === 'header')
        .map((parameter) => parameter.name.toLowerCase());
      expect([label, names]).toEqual([label, [...new Set(names)]]);
      if (names.includes('idempotency-key')) {
        expect(idempotentRoutes).toContain(label.replace('POST ', ''));
      }
    }
  });

  it('declares authorization optional on public order/reservation creates', () => {
    for (const path of [
      '/api/v1/public/orders',
      '/api/v1/public/orders/quote',
      '/api/v1/public/reservations',
    ]) {
      const operation = document.paths[path]?.post as OperationLike;
      const authorization = (operation.parameters ?? []).filter(
        (parameter) => parameter.name === 'authorization',
      );
      expect([path, authorization]).toEqual([
        path,
        [expect.objectContaining({ in: 'header', required: false })],
      ]);
    }
  });

  // Round 22C: audit of every @Headers parameter in src (8 sites).
  // All are optional in code; Swagger previously dropped the reviews
  // helpful authorization (string | undefined) and declared both
  // guest phone headers required despite the ?phone= fallback.
  it('declares every @Headers parameter exactly once, optional (round 22C)', () => {
    const headerParams: Array<[string, string, string]> = [
      // [method, path, @Headers name]
      ['post', '/api/v1/public/orders/quote', 'authorization'],
      ['post', '/api/v1/public/orders', 'authorization'],
      ['post', '/api/v1/public/reservations', 'authorization'],
      ['get', '/api/v1/public/reservations/{code}', 'x-reservation-phone'],
      ['get', '/api/v1/public/waitlist/{code}', 'x-waitlist-phone'],
      ['post', '/api/v1/public/reviews/{id}/helpful', 'authorization'],
      ['post', '/api/v1/admin/gift-cards/issue', 'idempotency-key'],
      ['post', '/api/v1/admin/gift-cards/corporate-orders', 'idempotency-key'],
    ];
    for (const [method, path, name] of headerParams) {
      const operation = (document.paths[path] as Record<string, OperationLike>)?.[
        method
      ];
      const declared = (operation?.parameters ?? []).filter(
        (parameter) => parameter.name.toLowerCase() === name,
      );
      expect([method, path, declared]).toEqual([
        method,
        path,
        [expect.objectContaining({ in: 'header', required: false })],
      ]);
    }
    // No header anywhere is required: the composite-declared headers
    // (Idempotency-Key, If-None-Match) are optional too, and no
    // operation declares the same header twice under different casing.
    for (const [label, operation] of operations(document)) {
      const headers = (operation.parameters ?? []).filter(
        (parameter) => parameter.in === 'header',
      );
      expect([label, headers.map((header) => header.required)]).toEqual([
        label,
        headers.map(() => false),
      ]);
      const names = headers.map((header) => header.name.toLowerCase());
      expect([label, names]).toEqual([label, [...new Set(names)]]);
    }
  });

  it('declares cache response headers + 304 on public cache routes only', () => {
    const cachedRoutes = [
      '/api/v1/public/menu',
      '/api/v1/public/menu/items/{slug}',
      '/api/v1/public/content/{key}',
      '/api/v1/public/gallery',
      '/api/v1/public/faq',
      '/api/v1/public/story',
      '/api/v1/public/press',
      '/api/v1/public/theme',
      // Round-31C: public restaurant payload cached (30s cap).
      '/api/v1/public/restaurant',
      // Round-32C: catalogue namespace (60s cap).
      '/api/v1/public/private-dining',
      '/api/v1/public/catering',
      '/api/v1/public/gift-cards/catalog',
    ];
    for (const path of cachedRoutes) {
      const operation = document.paths[path]?.get as OperationLike;
      for (const status of ['200', '304']) {
        const headers = operation.responses?.[status]?.headers ?? {};
        // Round 27A: x-request-id merged in alongside (not instead
        // of) the cache validators, on 304 as well as 200.
        expect([path, status, Object.keys(headers).sort()]).toEqual([
          path,
          status,
          ['Cache-Control', 'ETag', 'X-Cache', 'x-request-id'],
        ]);
        expect(headers['x-request-id']?.$ref).toBe(
          '#/components/headers/XRequestId',
        );
      }
      // The 200 still carries the success envelope (headers merged,
      // content not clobbered by the cache-header declaration) —
      // plain, or typed-data allOf wrapping the envelope.
      const schema = operation.responses?.['200']?.content?.[
        'application/json'
      ]?.schema as
        | { $ref?: string; allOf?: Array<{ $ref?: string }> }
        | undefined;
      const envelopeRef = '#/components/schemas/SuccessEnvelopeDto';
      expect(
        schema?.$ref === envelopeRef ||
          (schema?.allOf ?? []).some((part) => part.$ref === envelopeRef),
      ).toBe(true);
      const ifNoneMatch = (operation.parameters ?? []).filter(
        (parameter) => parameter.name === 'If-None-Match',
      );
      expect([path, ifNoneMatch]).toEqual([
        path,
        [expect.objectContaining({ in: 'header', required: false })],
      ]);
    }
    for (const [label, operation] of operations(document)) {
      const hasCacheHeaders = Object.values(operation.responses ?? {}).some(
        (response) => response.headers?.ETag,
      );
      if (hasCacheHeaders) {
        expect(cachedRoutes).toContain(label.replace('GET ', ''));
      }
    }
  });

  it('exposes cache/download headers to cross-origin browser JS (CORS)', () => {
    // main.ts runs bootstrap on import, so guard the config by source
    // scan (same pattern as other round specs).
    const main = readFileSync(join(__dirname, '..', 'main.ts'), 'utf8');
    const exposed = main.match(/exposedHeaders:\s*\[([\s\S]*?)\]/)?.[1] ?? '';
    for (const header of [
      'x-request-id',
      'ETag',
      'X-Cache',
      'Cache-Control',
      'Content-Disposition',
    ]) {
      expect(exposed).toContain(`'${header}'`);
    }
  });

  // Round 22C: dedupeEnvelopeExamples must give distinct envelope
  // examples distinct component names (typed per-endpoint success
  // examples previously collided under the single "SuccessEnvelope"
  // name and overwrote each other), while identical examples still
  // dedupe and the generic examples keep their plain names.
  it('hoists distinct envelope examples under unique names (round 22C)', async () => {
    const { dedupeEnvelopeExamples } = await import('../config/swagger');
    const genericSuccess = { success: true, data: {}, requestId: 'req_1' };
    const typedA = {
      success: true,
      data: { id: 'a', total: 10 },
      requestId: 'req_1',
    };
    const typedB = {
      success: true,
      data: { id: 'b', total: 20 },
      requestId: 'req_1',
    };
    const genericConflict = {
      success: false,
      statusCode: 409,
      code: 'CONFLICT',
      requestId: 'req_1',
      path: '/api/v1/public/reservations',
    };
    const specificConflict = {
      ...genericConflict,
      code: 'SLOT_TAKEN',
      message: 'That slot was just taken.',
    };
    const op = (
      operationId: string,
      status: string,
      example: Record<string, unknown>,
      extraMedia?: Record<string, unknown>,
    ) => ({
      operationId,
      responses: {
        [status]: {
          description: 'x',
          content: {
            'application/json': { example: structuredClone(example), ...extraMedia },
          },
        },
      },
    });
    // Typed examples come first in path order: the generic example
    // (most frequent) must still keep the plain SuccessEnvelope name.
    const synthetic = {
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {
        '/typed-a': { post: op('TypedA_create', '201', typedA) },
        '/typed-b': { post: op('TypedB_create', '201', typedB) },
        // Same typed value reused on another operation dedupes.
        '/typed-a-again': { post: op('TypedA_again', '201', typedA) },
        '/generic-1': {
          get: op('Generic_one', '200', genericSuccess, {
            examples: { note: { summary: 'keep me', value: { note: true } } },
          }),
        },
        '/generic-2': { get: op('Generic_two', '200', genericSuccess) },
        '/generic-3': { get: op('Generic_three', '200', genericSuccess) },
        '/conflict-specific': {
          post: op('Conflict_specific', '409', specificConflict),
        },
        '/conflict-1': { post: op('Conflict_one', '409', genericConflict) },
        '/conflict-2': { post: op('Conflict_two', '409', genericConflict) },
        '/plain': {
          get: {
            operationId: 'Plain_get',
            responses: {
              '200': {
                description: 'x',
                content: {
                  'application/json': { example: { hello: 'world' } },
                },
              },
            },
          },
        },
      },
      components: {
        examples: {
          PreExisting: { summary: 'keep', value: { untouched: true } },
        },
      },
    } as unknown as OpenAPIObject;
    dedupeEnvelopeExamples(synthetic);

    const examples = synthetic.components?.examples as Record<
      string,
      { value?: unknown }
    >;
    const refOf = (path: string, method: string, status: string) => {
      const operation = (
        synthetic.paths[path] as Record<string, OperationLike>
      )[method];
      const media = operation?.responses?.[status]?.content?.['application/json'];
      expect(media?.example).toBeUndefined();
      return media?.examples?.envelope?.$ref ?? '';
    };
    const valueOf = (ref: string) =>
      examples[ref.replace('#/components/examples/', '')]?.value;

    // Generic examples keep plain names and every ref resolves to
    // its own original value — no overwriting in either direction.
    expect(refOf('/generic-1', 'get', '200')).toBe(
      '#/components/examples/SuccessEnvelope',
    );
    expect(valueOf(refOf('/generic-2', 'get', '200'))).toEqual(genericSuccess);
    expect(refOf('/conflict-1', 'post', '409')).toBe(
      '#/components/examples/ErrorEnvelope409',
    );
    expect(valueOf(refOf('/conflict-2', 'post', '409'))).toEqual(genericConflict);

    // Distinct typed/specific examples get unique operation-derived
    // names carrying their own values; identical values share one.
    const refA = refOf('/typed-a', 'post', '201');
    const refB = refOf('/typed-b', 'post', '201');
    expect(refA).toContain('SuccessEnvelope_TypedACreate_201');
    expect(refB).toContain('SuccessEnvelope_TypedBCreate_201');
    expect(refA).not.toBe(refB);
    expect(valueOf(refA)).toEqual(typedA);
    expect(valueOf(refB)).toEqual(typedB);
    expect(refOf('/typed-a-again', 'post', '201')).toBe(refA);
    const refSpecific = refOf('/conflict-specific', 'post', '409');
    expect(refSpecific).toContain('ErrorEnvelope409_ConflictSpecific_409');
    expect(valueOf(refSpecific)).toEqual(specificConflict);

    // Pre-existing components and per-media named examples survive;
    // non-envelope examples are left inline and untouched.
    expect(examples.PreExisting?.value).toEqual({ untouched: true });
    const generic1 = (
      synthetic.paths['/generic-1'] as Record<string, OperationLike>
    ).get;
    expect(
      generic1?.responses?.['200']?.content?.['application/json']?.examples
        ?.note,
    ).toEqual({ summary: 'keep me', value: { note: true } });
    const plain = (synthetic.paths['/plain'] as Record<string, OperationLike>)
      .get;
    expect(
      plain?.responses?.['200']?.content?.['application/json']?.example,
    ).toEqual({ hello: 'world' });
  });

  it('does not overwrite a pre-existing SuccessEnvelope component (round 22C)', async () => {
    const { dedupeEnvelopeExamples } = await import('../config/swagger');
    const synthetic = {
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {
        '/generic': {
          get: {
            operationId: 'Generic_get',
            responses: {
              '200': {
                description: 'x',
                content: {
                  'application/json': {
                    example: { success: true, data: {}, requestId: 'req_1' },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        examples: {
          SuccessEnvelope: { summary: 'mine', value: { other: true } },
        },
      },
    } as unknown as OpenAPIObject;
    dedupeEnvelopeExamples(synthetic);
    const examples = synthetic.components?.examples as Record<
      string,
      { value?: unknown }
    >;
    expect(examples.SuccessEnvelope?.value).toEqual({ other: true });
    const operation = (
      synthetic.paths['/generic'] as Record<string, OperationLike>
    ).get;
    const ref =
      operation?.responses?.['200']?.content?.['application/json']?.examples
        ?.envelope?.$ref ?? '';
    expect(ref).not.toBe('#/components/examples/SuccessEnvelope');
    expect(examples[ref.replace('#/components/examples/', '')]?.value).toEqual({
      success: true,
      data: {},
      requestId: 'req_1',
    });
  });

  it('committed snapshot docs/api/openapi.json matches the generated document', () => {
    const snapshotPath = join(__dirname, '..', '..', 'docs', 'api', 'openapi.json');
    const snapshot = readFileSync(snapshotPath, 'utf8').replace(/\r\n/g, '\n');
    expect(snapshot).toBe(serialise(document));
  });
});
