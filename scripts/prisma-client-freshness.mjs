/**
 * Generated-Prisma-client freshness guard for the verify-*.mjs scripts
 * (round 45C script audit).
 *
 * Those scripts import @prisma/client, which is a GENERATED artifact
 * (node_modules/.prisma/client) — the same stale-artifact class as the
 * round-44 openapi hole, where docs:openapi:check compared the snapshot
 * against a stale dist/ and passed while src/ had drifted. If
 * prisma/schema.prisma changed after the last `prisma generate`, the
 * verify scripts would query with a client that no longer matches the
 * schema/database: confusing Prisma errors at best, a silent pass that
 * never checked the new model/column at worst.
 *
 * Fail loudly instead, with the exact fix. A 1s tolerance absorbs
 * timestamp truncation when the package is copied/zipped; a schema
 * touched without semantic change also trips this — rerunning
 * `npx prisma generate` (seconds) is the intended remedy either way.
 *
 * If the generated client is absent this guard stays silent: the
 * @prisma/client import in the calling script fails on its own with
 * Prisma's own message. If the schema uses a custom generator output
 * path, this default-location check simply does not apply.
 */
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function assertPrismaClientFresh() {
  const schemaPath = path.join(packageRoot, 'prisma', 'schema.prisma');
  const clientPath = path.join(
    packageRoot,
    'node_modules',
    '.prisma',
    'client',
    'index.js',
  );
  if (!existsSync(schemaPath) || !existsSync(clientPath)) return;
  const schemaMtime = statSync(schemaPath).mtimeMs;
  const clientMtime = statSync(clientPath).mtimeMs;
  if (schemaMtime > clientMtime + 1000) {
    console.error(
      'FAIL: prisma/schema.prisma is newer than the generated Prisma ' +
        'client (node_modules/.prisma/client), so this verification ' +
        'would run against a stale client. Run `npx prisma generate` ' +
        'first, then rerun this script.',
    );
    process.exit(1);
  }
}
