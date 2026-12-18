import { RequestMethod, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import {
  ConflictErrorDetailDto,
  ErrorEnvelopeDto,
  FieldErrorDetailDto,
  SuccessEnvelopeDto,
  ValidationErrorDetailDto,
} from '../common/decorators/api-envelope.decorator';
import { restaurantName } from './brand';

/**
 * The single OpenAPI definition for this API (round 12).
 *
 * main.ts serves it at /api/docs and scripts/export-openapi.mjs writes
 * the committed frontend-contract snapshot docs/api/openapi.json from
 * the built app — both through buildOpenApiDocument() after
 * setApiGlobalPrefix(), so the snapshot can never drift from the live
 * Swagger document by construction (only by not re-running the export,
 * which `npm run docs:openapi:check` and openapi-round12.spec.ts catch).
 */

/** All feature routes under /api/v1; health probes stay at /health/*. */
export function setApiGlobalPrefix(app: INestApplication): void {
  app.setGlobalPrefix('api/v1', {
    exclude: [
      { path: 'health/live', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle(`${restaurantName()} API`)
    .setDescription(
      'Single-restaurant platform API. Success envelope {success,data,requestId} ' +
        '(SuccessEnvelopeDto; data shape is endpoint-specific); error envelope ' +
        '{success:false,statusCode,code,errorCode,message,details,requestId,path,timestamp} ' +
        '(ErrorEnvelopeDto, with a concrete example on every error response). ' +
        'Committed snapshot: docs/api/openapi.json (npm run docs:openapi). ' +
        'Conventions: docs/api/README.md.',
    )
    .setVersion('1.0')
    // Round 21A: relative same-origin server so generators/Swagger UI
    // can default the base URL. Deliberately NOT '/api/v1': the
    // global prefix is already part of every path in the document
    // (and health probes live at /health/*), so an /api/v1 server
    // URL would make generated clients call /api/v1/api/v1/...
    .addServer(
      '/',
      'Same origin as this document. Paths already include the ' +
        '/api/v1 prefix (health probes: /health/live, /health/ready); ' +
        'do not append /api/v1 again.',
    )
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config, {
    // Envelope schemas are referenced by the response decorators; list
    // them explicitly so they are always present as named components
    // for frontend code generation.
    extraModels: [
      SuccessEnvelopeDto,
      ErrorEnvelopeDto,
      ValidationErrorDetailDto,
      FieldErrorDetailDto,
      ConflictErrorDetailDto,
    ],
  });
  dedupeEnvelopeExamples(document);
  hoistRequestIdHeader(document);
  return document;
}

/**
 * Round 25B: every error-envelope response declares the x-request-id
 * header inline (REQUEST_ID_RESPONSE_HEADERS in
 * api-envelope.decorator.ts) — ~4,500 identical blocks. Hoist it
 * into components.headers.XRequestId and reference it, like
 * dedupeEnvelopeExamples does for examples. The one hand-written
 * error response that bypasses the envelope decorators
 * (GET /health/ready 503) gets the same $ref added here, so every
 * error-envelope response in the document declares the header the
 * runtime already sends. Other headers (ETag/X-Cache/...) are
 * left untouched.
 *
 * Round 27A: success responses get the same $ref here, in document
 * post-processing, instead of via a decorator — Nest replaces (not
 * merges) a status's headers object, so declaring it on the
 * success-envelope decorators would clobber ETag/X-Cache/
 * Cache-Control on the public-cache 200s (round 25B). Merging here
 * preserves those. The header truly is sent on every such response:
 * requestIdHandler runs first in main.ts (before body parsers) and
 * RequestIdMiddleware covers all routes, setting x-request-id on
 * the Express response before downstream handling — so 304s (cache
 * interceptor ends the preset response) and StreamableFile
 * downloads (no JSON envelope) carry it too, and both are included.
 * Documentation only — no runtime change.
 */
export function hoistRequestIdHeader(document: OpenAPIObject): void {
  const ref = { $ref: '#/components/headers/XRequestId' };
  let canonical: unknown;
  const responses: Array<[string, Record<string, unknown>]> = [];
  for (const pathItem of Object.values(document.paths)) {
    for (const operation of Object.values(pathItem)) {
      if (!operation || typeof operation !== 'object' || !('responses' in operation)) {
        continue;
      }
      for (const [status, response] of Object.entries(
        (operation as { responses?: Record<string, unknown> }).responses ?? {},
      )) {
        if (response && typeof response === 'object') {
          responses.push([status, response as Record<string, unknown>]);
        }
      }
    }
  }
  for (const [, response] of responses) {
    const headers = response.headers as Record<string, unknown> | undefined;
    const header = headers?.['x-request-id'];
    if (header && typeof header === 'object' && !('$ref' in header)) {
      canonical ??= header;
    }
  }
  if (!canonical) return;
  for (const [status, response] of responses) {
    const headers = (response.headers ?? {}) as Record<string, unknown>;
    if (headers['x-request-id']) {
      response.headers = { ...headers, 'x-request-id': ref };
      continue;
    }
    // Round 27A: every 2xx (incl. file downloads) and 304 merges
    // the $ref alongside any existing headers (cache validators).
    if (status.startsWith('2') || status === '304') {
      response.headers = { ...headers, 'x-request-id': ref };
      continue;
    }
    const content = response.content as
      | Record<string, { schema?: { $ref?: string } }>
      | undefined;
    if (
      content?.['application/json']?.schema?.$ref ===
      '#/components/schemas/ErrorEnvelopeDto'
    ) {
      response.headers = { ...headers, 'x-request-id': ref };
    }
  }
  document.components = {
    ...document.components,
    headers: {
      ...document.components?.headers,
      XRequestId: canonical as never,
    },
  };
}

interface EnvelopeExample {
  success: boolean;
  statusCode?: number;
  code?: string;
  requestId: string;
  path?: string;
}

function isEnvelopeExample(value: unknown): value is EnvelopeExample {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.success === 'boolean' && typeof candidate.requestId === 'string';
}

interface EnvelopeOccurrence {
  example: EnvelopeExample;
  /** Canonical JSON of the example — identical values share a component. */
  key: string;
  /** Preferred component name before collision suffixing. */
  base: string;
  summary: string;
  /** First-seen operation, used to name a colliding distinct example. */
  operationId?: string;
  method: string;
  path: string;
  status: string;
  mediaType: string;
  /** Point this occurrence's media object at the hoisted component. */
  apply: (name: string) => void;
}

function envelopeBaseName(example: EnvelopeExample): string {
  return example.success
    ? 'SuccessEnvelope'
    : `ErrorEnvelope${example.statusCode ?? ''}${
        example.path === '/health/ready' ? 'HealthReady' : ''
      }`;
}

function envelopeSummary(example: EnvelopeExample): string {
  return example.success
    ? 'Success envelope'
    : `Error envelope (${example.statusCode} ${example.code ?? ''})`.trim();
}

/** PascalCase an operationId / method+path into a component-name part. */
function namePart(raw: string): string {
  const part = raw
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
  return part || 'Operation';
}

/** Short deterministic hash (FNV-1a) to break residual name collisions. */
function valueHash(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * The class-level error decorators put the same concrete envelope
 * example on ~4,500 responses. Inline, that made the snapshot 4.6 MB
 * and every envelope tweak a 4,500-line diff. Hoist each distinct
 * envelope example into components.examples and reference it — Swagger
 * UI and code generators resolve the $ref identically. Non-envelope
 * examples are left untouched.
 *
 * Round 22C: distinct examples must never share a component name.
 * Previously every success example hoisted as "SuccessEnvelope" (and
 * every error of a status as "ErrorEnvelope<status>"), so a typed
 * per-endpoint success example (ApiOkTypedEnvelopeResponse exampleData)
 * overwrote — and was overwritten by — the generic one, and every
 * $ref resolved to whichever value was written last. Now identical
 * values still dedupe to one component, the most frequent value for a
 * base name keeps the plain name (the generic success / per-status
 * error examples, so existing names are stable regardless of path
 * order), and each other distinct value gets a unique
 * "<Base>_<OperationId>_<status>" name from its first occurrence
 * (hash/counter suffix if that still collides). Pre-existing
 * components.examples and per-media named examples are preserved.
 */
export function dedupeEnvelopeExamples(document: OpenAPIObject): void {
  const occurrences: EnvelopeOccurrence[] = [];
  for (const [path, pathItem] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!operation || typeof operation !== 'object' || !('responses' in operation)) {
        continue;
      }
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (!response || typeof response !== 'object' || !('content' in response)) {
          continue;
        }
        for (const [mediaType, media] of Object.entries(response.content ?? {})) {
          if (!isEnvelopeExample(media.example)) continue;
          const example = media.example;
          occurrences.push({
            example,
            key: JSON.stringify(example),
            base: envelopeBaseName(example),
            summary: envelopeSummary(example),
            operationId: operation.operationId,
            method,
            path,
            status,
            mediaType,
            apply: (name: string) => {
              delete media.example;
              const ref = { $ref: `#/components/examples/${name}` };
              const existing = media.examples ?? {};
              // Keep any named examples already on the media object;
              // only claim a free key for the envelope reference.
              let exampleKey = 'envelope';
              while (
                existing[exampleKey] &&
                JSON.stringify(existing[exampleKey]) !== JSON.stringify(ref)
              ) {
                exampleKey =
                  exampleKey === 'envelope'
                    ? 'envelope2'
                    : `envelope${Number(exampleKey.slice('envelope'.length)) + 1}`;
              }
              media.examples = { ...existing, [exampleKey]: ref };
            },
          });
        }
      }
    }
  }
  if (occurrences.length === 0) return;

  // Most frequent value per base name keeps the plain name; ties break
  // on the canonical JSON so the choice is order-independent.
  const counts = new Map<string, Map<string, number>>();
  for (const occurrence of occurrences) {
    const byKey = counts.get(occurrence.base) ?? new Map<string, number>();
    byKey.set(occurrence.key, (byKey.get(occurrence.key) ?? 0) + 1);
    counts.set(occurrence.base, byKey);
  }
  const canonicalKey = new Map<string, string>();
  for (const [base, byKey] of counts) {
    const [canonical] = [...byKey.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    if (canonical) canonicalKey.set(base, canonical[0]);
  }

  // Names already taken, by canonical value key (or a sentinel for a
  // pre-existing component whose value cannot be compared).
  const existingExamples = document.components?.examples ?? {};
  const taken = new Map<string, string>();
  for (const [name, entry] of Object.entries(existingExamples)) {
    const value =
      entry && typeof entry === 'object' && 'value' in entry
        ? (entry as { value?: unknown }).value
        : undefined;
    taken.set(
      name,
      value === undefined ? `existing:${name}` : JSON.stringify(value),
    );
  }

  const hoisted: Record<string, { summary: string; value: EnvelopeExample }> = {};
  const nameByKey = new Map<string, string>();
  const claim = (occurrence: EnvelopeOccurrence, candidate: string): string | undefined => {
    const owner = taken.get(candidate);
    if (owner !== undefined && owner !== occurrence.key) return undefined;
    if (owner === undefined) {
      taken.set(candidate, occurrence.key);
      hoisted[candidate] = {
        summary:
          candidate === occurrence.base
            ? occurrence.summary
            : `${occurrence.summary} (${occurrence.method.toUpperCase()} ${occurrence.path} ${occurrence.status})`,
        value: occurrence.example,
      };
    }
    return candidate;
  };
  const uniqueName = (occurrence: EnvelopeOccurrence): string => {
    if (occurrence.key === canonicalKey.get(occurrence.base)) {
      const plain = claim(occurrence, occurrence.base);
      if (plain) return plain;
    }
    const operationPart = namePart(
      occurrence.operationId ?? `${occurrence.method} ${occurrence.path}`,
    );
    const stem = `${occurrence.base}_${operationPart}_${occurrence.status}`;
    const candidates = [
      stem.length > 100 ? `${stem.slice(0, 91)}_${valueHash(occurrence.key)}` : stem,
      `${stem}_${valueHash(occurrence.key)}`,
    ];
    for (const candidate of candidates) {
      const claimed = claim(occurrence, candidate);
      if (claimed) return claimed;
    }
    for (let counter = 2; ; counter += 1) {
      const claimed = claim(occurrence, `${stem}_${counter}`);
      if (claimed) return claimed;
    }
  };

  for (const occurrence of occurrences) {
    let name = nameByKey.get(occurrence.key);
    if (!name) {
      name = uniqueName(occurrence);
      nameByKey.set(occurrence.key, name);
    }
    occurrence.apply(name);
  }
  document.components = {
    ...document.components,
    examples: { ...existingExamples, ...hoisted },
  };
}
