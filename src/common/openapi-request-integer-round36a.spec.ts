import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Round-36A guard: request-side money must be typed as integer cents in
 * the committed OpenAPI snapshot.
 *
 * Runtime Zod validation requires whole cents for every *Cents request
 * field, but request DTOs long declared them without an explicit
 * ApiProperty type, so the snapshot typed required fields `number` and
 * nullable ones `object` — a generated client happily typed
 * `tipCents: 10.5`, which the API then 400s. Response DTOs were typed
 * `integer` in rounds 22-25; this guard keeps the request side (request
 * bodies and query/path parameters) from regressing.
 *
 * The snapshot is the machine-readable contract and
 * openapi-round12.spec.ts already proves it matches the generated
 * document, so scanning the committed snapshot is sufficient here.
 *
 * Allowlist: none. The one non-scalar request *Cents property,
 * GiftCardConfigDto.amountOptionsCents, is an array whose items must
 * be integer cents — that shape is checked explicitly below rather
 * than allowlisted.
 */

interface SchemaLike {
  $ref?: string;
  type?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, SchemaLike>;
  items?: SchemaLike;
}

interface OperationLike {
  requestBody?: unknown;
  parameters?: Array<{ name: string; schema?: SchemaLike }>;
}

interface OpenApiLike {
  paths: Record<string, Record<string, OperationLike>>;
  components: { schemas: Record<string, SchemaLike> };
}

const INT32_MAX = 2_147_483_647;
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

function loadSnapshot(): OpenApiLike {
  const path = join(__dirname, '..', '..', 'docs', 'api', 'openapi.json');
  return JSON.parse(readFileSync(path, 'utf8')) as OpenApiLike;
}

/** Collect every #/components/schemas/<name> ref reachable from a node. */
function collectRefs(node: unknown, into: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, into);
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (
        key === '$ref' &&
        typeof value === 'string' &&
        value.startsWith('#/components/schemas/')
      ) {
        into.add(value.slice('#/components/schemas/'.length));
      } else {
        collectRefs(value, into);
      }
    }
  }
}

/**
 * Schemas reachable from any operation's requestBody or parameters,
 * transitively through nested $refs (so a DTO nested inside another
 * request DTO counts as request-side).
 */
function requestSchemaNames(doc: OpenApiLike): Set<string> {
  const names = new Set<string>();
  for (const item of Object.values(doc.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!operation) continue;
      if (operation.requestBody) collectRefs(operation.requestBody, names);
      if (operation.parameters) collectRefs(operation.parameters, names);
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...names]) {
      const before = names.size;
      collectRefs(doc.components.schemas[name], names);
      if (names.size > before) grew = true;
    }
  }
  return names;
}

function centsViolation(label: string, schema: SchemaLike): string | null {
  if (schema.type === 'array') {
    return schema.items?.type === 'integer'
      ? null
      : `${label}: array items type is ${schema.items?.type ?? 'missing'}, expected integer`;
  }
  if (schema.type !== 'integer') {
    return `${label}: type is ${schema.type ?? 'missing'}, expected integer`;
  }
  const bound = Math.max(Math.abs(schema.minimum ?? 0), Math.abs(schema.maximum ?? 0));
  if (bound > INT32_MAX && schema.format !== 'int64') {
    return `${label}: bound ${bound} exceeds int32 but format is ${schema.format ?? 'missing'}, expected int64`;
  }
  return null;
}

describe('OpenAPI request integer cents (round 36A)', () => {
  const doc = loadSnapshot();
  const requestSchemas = requestSchemaNames(doc);

  it('finds a non-trivial request surface (guard is not vacuous)', () => {
    expect(requestSchemas.size).toBeGreaterThan(100);
    let centsProperties = 0;
    for (const name of requestSchemas) {
      for (const property of Object.keys(doc.components.schemas[name]?.properties ?? {})) {
        if (property.endsWith('Cents')) centsProperties++;
      }
    }
    expect(centsProperties).toBeGreaterThan(50);
  });

  it('every request-schema *Cents property is integer (or integer array)', () => {
    const violations: string[] = [];
    for (const name of [...requestSchemas].sort()) {
      const properties = doc.components.schemas[name]?.properties ?? {};
      for (const [property, schema] of Object.entries(properties)) {
        if (!property.endsWith('Cents')) continue;
        const violation = centsViolation(`${name}.${property}`, schema);
        if (violation) violations.push(violation);
      }
    }
    expect(violations).toEqual([]);
  });

  it('every *Cents request parameter is integer', () => {
    const violations: string[] = [];
    let centsParameters = 0;
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const method of HTTP_METHODS) {
        for (const parameter of item[method]?.parameters ?? []) {
          if (!parameter.name.endsWith('Cents') || !parameter.schema) {
            continue;
          }
          centsParameters++;
          const violation = centsViolation(
            `${method.toUpperCase()} ${path} ?${parameter.name}`,
            parameter.schema,
          );
          if (violation) violations.push(violation);
        }
      }
    }
    expect(centsParameters).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
