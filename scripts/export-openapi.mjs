#!/usr/bin/env node
/**
 * Export the OpenAPI document from the BUILT app to the committed
 * frontend-contract snapshot docs/api/openapi.json (round 12).
 *
 * Usage (from this package's root folder, Windows/macOS/Linux alike —
 * no shell syntax, no env-assignment prefix, paths via node:path):
 *   npm run docs:openapi          build, then regenerate the snapshot
 *   npm run docs:openapi:check    build, then verify the snapshot
 *                                 matches src/ (exit 1 on drift)
 *   node scripts/export-openapi.mjs [--check] [--out <path>]
 *                                 direct use: dist/ must already be a
 *                                 fresh build of src/ (guarded below)
 *
 * Round 45C: the document is generated from dist/, so a check against
 * a STALE dist/ proves nothing about src/ — round 44's check reported
 * "snapshot up to date" while src/ DTO fields were missing from the
 * snapshot, because only docs:openapi rebuilt first. Both npm scripts
 * now build first, and this script additionally refuses to run (check
 * OR write) when any src/ file is newer than its dist/ output, so the
 * direct-node path cannot silently pass or write a stale snapshot.
 *
 * How it works: Nest preview mode instantiates no providers, so no
 * database connection, jobs timer or HTTP listener starts — the same
 * buildOpenApiDocument() main.ts serves at /api/docs is generated from
 * dist/ and written as stable, LF-terminated JSON (paths and component
 * schemas sorted) so diffs show contract changes only.
 *
 * Before anything is written the document is validated as a frontend
 * contract: every operation has a summary, responses and a 2xx; every
 * error response carries the ErrorEnvelopeDto schema plus a concrete
 * example matching its status; every component schema is non-empty
 * (no empty Object/Function placeholders); every $ref resolves;
 * operationIds are unique. Any failure exits 1 and writes nothing.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(packageRoot, 'package.json'));

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const outIndex = args.indexOf('--out');
const outPath =
  outIndex >= 0 && args[outIndex + 1]
    ? path.resolve(packageRoot, args[outIndex + 1])
    : path.join(packageRoot, 'docs', 'api', 'openapi.json');

const distAppModule = path.join(packageRoot, 'dist', 'app.module.js');
const distSwagger = path.join(packageRoot, 'dist', 'config', 'swagger.js');
if (!existsSync(distAppModule) || !existsSync(distSwagger)) {
  console.error(
    'Built app not found in dist/. Run `npm run build` first ' +
      '(or `npm run docs:openapi`, which builds for you).',
  );
  process.exit(1);
}

/**
 * Stale-dist guard (round 45C). The document below is generated from
 * dist/, never from src/ directly, so dist/ must be a fresh build of
 * the current src/ or the result proves nothing. Every non-spec
 * .ts file under src/ (tsconfig.build.json excludes *.spec.ts; the
 * build is a 1:1 src -> dist emit) must have its dist/ .js output
 * at least as new,
 * and the build config files must not be newer than the build.
 * A 1s tolerance absorbs timestamp truncation when the package is
 * copied/zipped. This is the second layer for direct-node use; the
 * npm scripts rebuild first, which is the unconditional guarantee
 * (an edit that preserves mtime could still fool this guard alone).
 */
function assertDistFresh() {
  const stale = [];
  const srcRoot = path.join(packageRoot, 'src');
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
        const rel = path.relative(srcRoot, full);
        const distFile = path.join(
          packageRoot,
          'dist',
          rel.replace(/\.ts$/, '.js'),
        );
        if (
          !existsSync(distFile) ||
          statSync(full).mtimeMs > statSync(distFile).mtimeMs + 1000
        ) {
          stale.push(path.join('src', rel));
        }
      }
    }
  };
  walk(srcRoot);
  const buildMtime = statSync(distAppModule).mtimeMs;
  for (const config of ['tsconfig.json', 'tsconfig.build.json', 'nest-cli.json']) {
    const configPath = path.join(packageRoot, config);
    if (
      existsSync(configPath) &&
      statSync(configPath).mtimeMs > buildMtime + 1000
    ) {
      stale.push(config);
    }
  }
  if (stale.length > 0) {
    console.error(
      `dist/ is stale: ${stale.length} source file(s) are newer than ` +
        'the build, so the OpenAPI document would not reflect src/. ' +
        'Run `npm run build` first (or use `npm run docs:openapi` / ' +
        '`npm run docs:openapi:check`, which build for you).',
    );
    for (const file of stale.slice(0, 10)) console.error(`  - ${file}`);
    if (stale.length > 10) console.error(`  … and ${stale.length - 10} more`);
    process.exit(1);
  }
}
assertDistFresh();

// Placeholder env so config validation passes on a machine with no
// .env. Preview mode never connects anywhere, so these values are
// never used to reach a real database. RESTAURANT_NAME is pinned so
// the committed snapshot title is identical on every machine (the live
// /api/docs title still follows the deployment's own brand env).
process.env.DATABASE_URL ??=
  'postgresql://openapi:openapi@localhost:5432/openapi_snapshot';
process.env.JWT_ACCESS_SECRET ??= 'openapi-snapshot-placeholder-secret-0000';
process.env.RESTAURANT_NAME = 'Ember & Oak';

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];

function isNonEmptySchema(schema) {
  if (!schema || typeof schema !== 'object') return false;
  if (schema.$ref) return true;
  if (schema.properties && Object.keys(schema.properties).length > 0) return true;
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) return true;
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) return true;
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) return true;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return true;
  if (schema.type === 'array' && schema.items) return true;
  if (schema.type && schema.type !== 'object') return true;
  if (schema.additionalProperties) return true;
  return false;
}

function collectRefs(node, refs) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
  } else if (node && typeof node === 'object') {
    if (typeof node.$ref === 'string') refs.push(node.$ref);
    for (const value of Object.values(node)) collectRefs(value, refs);
  }
}

/** Validate the document as a frontend contract; returns stats + problems. */
function validateDocument(doc) {
  const problems = [];
  const stats = {
    paths: 0,
    operations: 0,
    schemas: 0,
    errorResponsesWithExample: 0,
    requestBodies: 0,
  };
  const schemas = doc.components?.schemas ?? {};
  stats.schemas = Object.keys(schemas).length;
  for (const [name, schema] of Object.entries(schemas)) {
    if (name === 'Object' || name === 'Function') {
      problems.push(
        `components.schemas.${name} is an empty placeholder — a DTO/parameter ` +
          'is missing an explicit Swagger type (or was imported with `import type`)',
      );
    } else if (!isNonEmptySchema(schema)) {
      problems.push(`components.schemas.${name} is empty (no properties)`);
    }
  }

  const operationIds = new Map();
  for (const [routePath, item] of Object.entries(doc.paths ?? {})) {
    stats.paths += 1;
    for (const method of HTTP_METHODS) {
      const operation = item?.[method];
      if (!operation) continue;
      stats.operations += 1;
      const label = `${method.toUpperCase()} ${routePath}`;
      if (!operation.summary || !String(operation.summary).trim()) {
        problems.push(`${label} has no summary`);
      }
      if (!operation.operationId) {
        problems.push(`${label} has no operationId`);
      } else if (operationIds.has(operation.operationId)) {
        problems.push(
          `${label} duplicates operationId ${operation.operationId} ` +
            `(also ${operationIds.get(operation.operationId)})`,
        );
      } else {
        operationIds.set(operation.operationId, label);
      }
      const responses = operation.responses ?? {};
      const statuses = Object.keys(responses);
      if (statuses.length === 0) problems.push(`${label} has no responses`);
      if (!statuses.some((status) => status.startsWith('2'))) {
        problems.push(`${label} has no 2xx response`);
      }
      for (const [status, response] of Object.entries(responses)) {
        if (Number(status) < 400) continue;
        const media = response?.content?.['application/json'];
        if (media?.schema?.$ref !== '#/components/schemas/ErrorEnvelopeDto') {
          problems.push(`${label} ${status} does not use the ErrorEnvelopeDto schema`);
          continue;
        }
        // Envelope examples are hoisted into components.examples and
        // referenced per response (see dedupeEnvelopeExamples in
        // src/config/swagger.ts); accept an inline example too.
        const exampleRef = media.examples?.envelope?.$ref;
        const example =
          media.example ??
          (typeof exampleRef === 'string' && exampleRef.startsWith('#/components/examples/')
            ? doc.components?.examples?.[exampleRef.slice('#/components/examples/'.length)]
                ?.value
            : undefined);
        if (!example || typeof example !== 'object') {
          problems.push(`${label} ${status} has no error-envelope example`);
          continue;
        }
        stats.errorResponsesWithExample += 1;
        if (
          example.success !== false ||
          example.statusCode !== Number(status) ||
          !example.code ||
          example.code !== example.errorCode ||
          !example.message ||
          !example.requestId ||
          !example.path ||
          !example.timestamp
        ) {
          problems.push(
            `${label} ${status} example does not match the error envelope ` +
              `for that status: ${JSON.stringify(example)}`,
          );
        }
      }
      const requestBody = operation.requestBody;
      if (requestBody) {
        stats.requestBodies += 1;
        for (const [contentType, media] of Object.entries(requestBody.content ?? {})) {
          if (!isNonEmptySchema(media?.schema)) {
            problems.push(`${label} requestBody (${contentType}) has an empty schema`);
          }
        }
      }
    }
  }
  if (stats.operations === 0) problems.push('document contains no operations');

  const refs = [];
  collectRefs(doc, refs);
  for (const ref of new Set(refs)) {
    if (!ref.startsWith('#/')) {
      problems.push(`external $ref is not allowed in the snapshot: ${ref}`);
      continue;
    }
    let node = doc;
    for (const segment of ref.slice(2).split('/')) {
      node = node?.[segment.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    if (node === undefined) problems.push(`unresolvable $ref: ${ref}`);
  }
  return { stats, problems };
}

/** Stable serialisation: sorted paths/schemas, 2-space JSON, LF ending. */
function serialise(doc) {
  const sorted = { ...doc };
  sorted.paths = Object.fromEntries(
    Object.entries(doc.paths ?? {}).sort(([a], [b]) => a.localeCompare(b)),
  );
  if (doc.components) {
    sorted.components = { ...doc.components };
    for (const section of ['schemas', 'examples']) {
      if (doc.components[section]) {
        sorted.components[section] = Object.fromEntries(
          Object.entries(doc.components[section]).sort(([a], [b]) => a.localeCompare(b)),
        );
      }
    }
  }
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

async function main() {
  const { NestFactory } = require('@nestjs/core');
  const { AppModule } = require(distAppModule);
  const { buildOpenApiDocument, setApiGlobalPrefix } = require(distSwagger);

  const app = await NestFactory.create(AppModule, { preview: true, logger: false });
  try {
    setApiGlobalPrefix(app);
    const document = buildOpenApiDocument(app);
    const { stats, problems } = validateDocument(document);
    if (problems.length > 0) {
      console.error(`OpenAPI contract validation FAILED (${problems.length} problem(s)):`);
      for (const problem of problems.slice(0, 50)) console.error(`  - ${problem}`);
      if (problems.length > 50) console.error(`  … and ${problems.length - 50} more`);
      process.exitCode = 1;
      return;
    }
    const serialised = serialise(document);
    const summary =
      `${stats.operations} operations, ${stats.paths} paths, ` +
      `${stats.schemas} schemas, ${stats.requestBodies} request bodies, ` +
      `${stats.errorResponsesWithExample} error responses with envelope examples`;
    if (checkOnly) {
      const existing = existsSync(outPath) ? readFileSync(outPath, 'utf8') : null;
      if (existing === null) {
        console.error(
          `OpenAPI snapshot missing at ${path.relative(packageRoot, outPath)}. ` +
            'Run `npm run docs:openapi`.',
        );
        process.exitCode = 1;
      } else if (existing.replace(/\r\n/g, '\n') !== serialised) {
        console.error(
          `OpenAPI snapshot is stale (${summary}). Run \`npm run docs:openapi\` ` +
            'and commit the regenerated docs/api/openapi.json.',
        );
        process.exitCode = 1;
      } else {
        console.log(`OpenAPI snapshot up to date: ${summary}.`);
      }
      return;
    }
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, serialised, 'utf8');
    console.log(
      `Wrote ${path.relative(packageRoot, outPath)} (${summary}, ` +
        `${Buffer.byteLength(serialised, 'utf8')} bytes).`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
