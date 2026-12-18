# Real PostgreSQL verification — Ember & Oak API

Status as of 2026-12-18 (round 46): **VERIFIED on real
PostgreSQL 16.14**, most recently by the round-46B fresh-install
rehearsal #3 (appended at the end of this file). Current-state
facts: **7 migrations**
(`0001`–`0007`), **53 permissions** (seeded role/permission
catalogue; 53 since round 36C removed dead `orders.refund` — now
verified on real PG in round 46B: seed and re-seed both counted
53 permissions, hash-identical), and the expanded
`scripts/verify-db.mjs` canon —
exact seed counts (users ≥ 6, menu items = 32, restaurant
tables = 19, reviews = 128, demo loyalty `pointsBalance = 717`),
the `ReservationTable_no_overlapping_blocking` GiST exclusion
constraint, the racing overlapping-blocking-insert proof
(exactly one commits; rejection 23P01, occasionally 40P01),
adjacent and non-blocking inserts succeeding, and the
code-attempt limiter (20 concurrent failures count exactly 20).

Earlier round-28C fresh-install rehearsal: **PASS** on real PostgreSQL
16.14 — `npm ci` (711 packages), migrate **7/7**, seed and
re-seed idempotent (hash-identical), `verify-db` PASS including
the racing-pair exclusion proof, invariants **15/15**, HTTP
concurrency **13/13**, e2e **4 pass + 1 gated skip**, boot smoke
including the payments tri-state stub behaving correctly, theme
200, negative 400 envelope, Swagger 200; the README Windows
steps were verified accurate. Honest environment note: the old
`/home/pgtest` cluster vanished in a VM restart and no longer
exists; the rehearsal PostgreSQL was rebuilt under `/tmp`
(disposable) for that run.

Apart from the round-46B rehearsal note appended at the end,
everything below this header is the historical record (round 2
and earlier, plus the Dec 17 PGlite run) kept for provenance —
its counts (migrations `0001`–`0004`, permissions 52, e2e 4/4)
describe the tree **at that time**, not the current state above.

## Historical: round-2 verification (2026-12-18)

Official PGDG Ubuntu 24.04 packages were extracted and run locally
(Ubuntu archive was unreachable from the VM; no security-flagged
package was run). Executed evidence:

- Fresh DB: `prisma migrate deploy` applied 0001–0004 cleanly.
  Note: migration 0003/0004 are split because PostgreSQL forbids using
  a new enum value in the transaction that added it, and Prisma wraps
  each migration in a transaction (the combined file failed with
  E55P04 on real PG16 — caught by this verification).
- Upgrade DB (0001+0002 applied, derived PENDING_PAYMENT row seeded):
  migrate deploy backfilled it to status=PENDING_PAYMENT with
  holdExpiresAt = updatedAt+15m; free CONFIRMED row untouched.
- `prisma db seed` succeeded; `node scripts/verify-db.mjs` RESULT: PASS
  (5/5 runs): seed counts, exclusion constraint exists, racing
  overlapping blocking inserts exactly one commits (rejection 23P01,
  occasionally 40P01 deadlock — either way one commits), adjacent and
  non-blocking inserts succeed, code-attempt limiter 20 concurrent
  failures count exactly 20.
  Script bug found+fixed: `pg_sleep` void return is not deserializable
  by Prisma, which previously aborted BOTH racing transactions and
  masqueraded as a constraint failure.
- e2e suite against real PG16 (fresh migrated+seeded DB): 4/4 pass.

The historical blocked-state record follows for provenance.

---

## Why it is blocked (VM run, 2026-12-17)

- VM facts confirmed: Node `v24.22.1`, npm `10.9.4`, Linux x86_64,
  no Docker, no local PostgreSQL (`psql`/`postgres`/`pg_ctl` not on PATH).
- `embedded-postgres` **19.0.0-beta.20** was installed *outside* the product
  at `~/workspace/.tools/test-db` (so the deliverable zip stays clean;
  `apps/api/package.json` was not touched, no devDependency added).
  Note: that version bundles a PostgreSQL 19 **beta** — fine for a local
  proof, but CI/user verification should use a stable PostgreSQL 16/17
  (Docker/Neon below).
- Before it could be started, a runtime execution-risk security check
  flagged the installed package content. Per that check, the package was
  **not run, imported, or copied anywhere**, and no exception was made.
  Running it needs an explicit go-ahead from the user/parent knowing the
  content failed that check. Until then, steps 2–5 below remain unexecuted
  in this VM.

## What WAS executed (evidence)

```text
$ node --check scripts/verify-db.mjs        -> SYNTAX_OK
$ env -u TEST_DATABASE_URL -u DATABASE_URL node scripts/verify-db.mjs
  FAIL: set TEST_DATABASE_URL (or DATABASE_URL) to a migrated+seeded test database.   (exit 1)

$ env -u TEST_DATABASE_URL npx jest --config test/jest-e2e.json --runInBand
  [e2e] TEST_DATABASE_URL not set — real-PostgreSQL e2e suite SKIPPED. ...
  Test Suites: 1 skipped, 0 of 1 total
  Tests:       4 skipped, 4 total
```

So the harness fails fast / skips loudly without a database; it cannot
produce a fake pass. With `TEST_DATABASE_URL` set, every check runs for
real and any failure exits non-zero.

## Files added (test infrastructure only)

| File | Purpose |
| --- | --- |
| `test/app.e2e-spec.ts` | Boots the real Nest app (same `/api/v1` prefix + health exclusions as `src/main.ts`) against `TEST_DATABASE_URL`; tests `/health/ready`, owner login + `GET /api/v1/auth/me`, demo login, unauthenticated 401. Skips (visibly) when `TEST_DATABASE_URL` is unset. Uses Node ≥18 global `fetch` — no supertest, no new dependency, Windows/npm compatible. |
| `test/jest-e2e.json` | Jest config for the e2e suite only. The default `npm test` (`jest.config.js`, `src/**/*.spec.ts`) is unchanged and never picks up e2e. |
| `scripts/verify-db.mjs` | Seed-count assertions + GiST exclusion-constraint concurrency proof at SQL level (below). Refuses non-localhost DBs unless `ALLOW_REMOTE_TEST_DB=1`; deletes only the rows it created. |
| `test/DB-VERIFICATION.md` | This report. |

No changes were made to `src/`, `prisma/schema.prisma`, migrations, or
`package.json`.

## Facts established by reading the code (not yet by running it)

- `prisma/schema.prisma` datasource uses **only `DATABASE_URL`** — there is
  no `directUrl`, so `DIRECT_URL` is currently unused by Prisma here.
  (If Neon pooling is adopted later, add `directUrl = env("DIRECT_URL")`
  and use the pooled URL for `DATABASE_URL`, direct for migrations.)
- Migration `prisma/migrations/0001_init/migration.sql` (2,594 lines)
  creates extension `btree_gist` and constraint
  `ReservationTable_no_overlapping_blocking`:
  `EXCLUDE USING gist ("tableId" WITH =, tstzrange(...) WITH &&) WHERE ("blocking" = true)`,
  plus `ReservationTable_positive_window` and other CHECK constraints.
  **Risk to watch on first real run:** the database role needs permission
  to `CREATE EXTENSION btree_gist` (superuser/owner on local Docker and
  Neon project owner both can; a restricted managed role may not).
- Expected seed counts (derived from `prisma/seed.ts`, to be confirmed by
  `scripts/verify-db.mjs`): users ≥ 6 (owner, demo, manager, host,
  kitchen, staff), menu items = 32, restaurant tables = 19
  (8 dining + 4 bar + 6 patio + 1 chef's counter), reviews = 128,
  demo loyalty `pointsBalance = 717`.
- Seed logins: owner `owner@emberandoak.com`, demo
  `demo@emberandoak.com`. There are NO default passwords: passwords come
  from `SEED_OWNER_PASSWORD` / `SEED_DEMO_CUSTOMER_PASSWORD` if set
  before seeding, otherwise the seed generates random ones and prints
  them once. The e2e suite requires both env vars to match the seed.
- Routes that exist today: `GET /health/live`, `GET /health/ready`
  (outside `/api/v1`), `POST /api/v1/auth/login`,
  `GET /api/v1/auth/me` (authenticated), Swagger UI at `GET /api/docs`
  when `SWAGGER_ENABLED=true`. There is **no admin endpoint yet** —
  `/api/v1/auth/me` with the owner token is the authenticated smoke call.

## How to complete the verification

### Option A — Docker (user machine / CI, recommended)

```bash
docker run -d --name ember-test-db \
  -e POSTGRES_USER=ember -e POSTGRES_PASSWORD=ember_test_pw \
  -e POSTGRES_DB=ember_test -p 5433:5432 postgres:17
cd apps/api
export DATABASE_URL="postgresql://ember:ember_test_pw@localhost:5433/ember_test"
export TEST_DATABASE_URL="$DATABASE_URL"
export JWT_ACCESS_SECRET="local-test-secret-at-least-32-characters"
# Only if the Prisma engine CDN is unreachable on your network:
# export PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma
npx prisma migrate deploy
npx prisma db seed
node scripts/verify-db.mjs
npx jest --config test/jest-e2e.json --runInBand
npm run build
PORT=4000 node dist/main.js   # then, in another terminal:
curl -i http://localhost:4000/health/ready
curl -i http://localhost:4000/api/docs
curl -s -X POST http://localhost:4000/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"owner@emberandoak.com","password":"<SEED_OWNER_PASSWORD or the password printed by the seed>"}'
# use the returned accessToken:
curl -s http://localhost:4000/api/v1/auth/me -H "Authorization: Bearer <token>"
docker rm -f ember-test-db
```

Windows PowerShell: replace `export X="..."` with `$env:X="..."`; the rest
is identical (npm/Node only, no Unix tools required). Use
`Invoke-RestMethod` or `curl.exe` for the smoke calls.

### Option B — Neon (disposable branch)

1. Create a throwaway Neon branch/database; copy its connection string.
2. Same commands as Option A with that string as both `DATABASE_URL` and
   `TEST_DATABASE_URL`, plus `ALLOW_REMOTE_TEST_DB=1` for
   `scripts/verify-db.mjs` (its localhost safety guard).
3. Delete the branch afterwards. Never point this at a production branch:
   the seed writes sample users/data.

### Option C — this VM (embedded PostgreSQL)

Installed outside the product at `~/workspace/.tools/test-db`, but **not
run** pending the explicit go-ahead described above. Once approved: start
it on a free port (e.g. 5433), create database `ember_test`, then run the
Option A command block from `npx prisma migrate deploy` onward with
`DATABASE_URL` pointing at that port, and record the exact output here.

## What `scripts/verify-db.mjs` proves when it runs

1. PostgreSQL `version()` of the actual server.
2. Seed counts above + owner role `OWNER` + constraint present in
   `pg_constraint`.
3. Concurrency: two transactions insert overlapping **blocking**
   `ReservationTable` rows for the same table at the same time (each holds
   its transaction open ~600 ms with `pg_sleep`). Exactly one must commit;
   the other must be rejected by
   `ReservationTable_no_overlapping_blocking` (SQLSTATE `23P01`).
4. An adjacent `[start, end)` + `[end, ...)` blocking row succeeds, and a
   non-blocking (`blocking=false`) overlapping row succeeds.
5. Cleanup deletes its own `EO-RES-VERIFY-*` reservations
   (`ReservationTable` rows cascade), leaving seed data untouched.

## Remaining to record here after the first real run

- [ ] Exact `prisma migrate deploy` output (or precise error + minimal fix)
- [ ] Exact `prisma db seed` output
- [ ] `node scripts/verify-db.mjs` full output (counts + concurrency)
- [ ] API boot log + `/health/ready`, login owner/demo, `/api/docs`,
      authenticated `/api/v1/auth/me` status codes
- [ ] PostgreSQL server version used

## Coordinator PGlite verification (Dec 17 22:04 Dhaka)
Embedded-postgres package was flagged by runtime security check and NOT run.
Alternative used: PGlite (PostgreSQL WASM) + pglite-socket in ~/workspace/.tools/pglite-test,
server on 127.0.0.1:55432, data /tmp/ember-pglite-data.
- `prisma migrate deploy` reached DB and failed ONLY at `CREATE EXTENSION btree_gist`
  (0A000 extension not available in PGlite; standard contrib on Docker/Neon PG).
- Migration SQL with only btree_gist + exclusion constraint omitted applied cleanly:
  `prisma db execute --file /tmp/migration-pglite.sql` → Script executed successfully.
- `prisma db seed` → success (owner/demo/staff, menu, 128 reviews, loyalty 717).
- Counts verified via Prisma: users 6, menuItems 6, tables 19, reviews 128,
  permissions 52 (at that time; 53 now — round 36C removed the
  dead `orders.refund` key), roles 7, loyalty
  pointsBalance 717.
- Still to prove on Docker/Neon/CI PG16: full migrate deploy incl. btree_gist +
  exclusion-constraint parallel-overlap rejection (scripts/verify-db.mjs ready).

## Round-46B fresh-install rehearsal #3 (2026-12-18)

**PASS** on real PostgreSQL 16.14 (disposable cluster, 127.0.0.1:54329,
user `pgtest`; scratch copy outside the source tree, deleted after).
Documented steps rehearsed exactly: clean copy (no `node_modules`/`dist`/`.env`)
→ `npm ci` (711 packages) → `copy .env.example .env` with only
`DATABASE_URL` + `JWT_ACCESS_SECRET` set → `npx prisma generate` →
`npx prisma migrate deploy` (7/7 migrations `0001`–`0007`) →
`npx prisma db seed` (6 generated passwords printed once; values not
recorded) → re-seed idempotent (identical counts + password-hash digest,
0 generated-password lines; users 6, menu 32, tables 19, reviews 128,
permissions 53, roles 7, events 6, FAQs 12, gallery 12, demo loyalty 717)
→ `npm run build` + `npm run start` → `/health/live` 200,
`/health/ready` 200 (migrations applied 7/expected 7), Swagger `/api/docs`
200, owner login 200, negatives: bad login 401 `INVALID_CREDENTIALS`,
validation 400 `VALIDATION_ERROR` with field details, unknown route 404
`NOT_FOUND` envelope → `scripts/verify-db.mjs` PASS (incl. racing
exclusion-constraint proof, rejection 23P01) →
`scripts/verify-invariants.mjs` 15/15 PASS (before and after concurrency) →
`scripts/verify-http-concurrency.mjs` 13/13 PASS →
`npm run docs:openapi:check` PASS (379 operations, 271 paths, 631 schemas)
→ production boot-fail spot check: `NODE_ENV=production` with
`FRONTEND_URL` missing/empty exits 1 naming `FRONTEND_URL`.
No defects found; no source changes from this rehearsal.

## Round-51C keyset-query live-DB proof (2026-12-18)

**PASS 19/19 assertions + compiled-service run** on real PostgreSQL
16.14 (disposable cluster, 127.0.0.1:54329, user `pgtest`, scratch
deleted after; `prisma migrate deploy` 7/7 from source schema, no
seed — minimal rows inserted directly). The round-50C careers purge
raw SQL (`Prisma.sql` keyset fragment appended to the `NOT EXISTS`
query, previously proven only against the semantics fake) was run
verbatim via the repo Prisma client (6.19.0): 634 assets seeded
(620 bulk in two same-timestamp tie groups of 300/320 + class rows:
soft-deleted young, soft-deleted referenced young/old, unclaimed
>24h unreferenced, referenced in-retention, young unclaimed/
referenced, `createdAt == orphanCutoff` boundary, 1ms-inside,
other/null credit, referenced rows interleaved inside the tie
groups) → 625 eligible; pages 500+125 concatenated exactly to the
expected `(createdAt, id)` order, no duplicates, all 9 exclusions
absent, page boundary inside the second tie group
(`r51c-b-0498` → `r51c-b-0499`, same `createdAt`), a `take=7` walk
reproduced the same 625, and sub-millisecond inserts
(`.123456`/`.123999`/`.124001` into `TIMESTAMP(3)`) keyset-walked
correctly at `take=1`. The actual compiled
`CareersService.purgeExpiredResumes` (dist newer than src) with 300
poison rows (storage delete throws) ahead of 300 purgeable:
`scanned=600, purgedAssets=300, fileDeleteFailed=300`, poison rows
kept, referenced-old and young rows untouched. Spot-proofs of the
typed keyset where-shapes: media purge (`deletedAt` keyset,
621 eligible of 625 seeded incl. live/in-grace/`==cutoff` boundary
exclusions; pages 500+121, boundary inside tie group, `take=7`
walk exact) and order-refund backfill (`cancelledAt` keyset with
`payments.some` predicate, 132 eligible of 140 seeded incl.
no-payment/failed-payment/wrong-purpose/not-cancelled/
null-refundStatus/recent/boundary/null-cancelledAt exclusions;
pages 50+50+32, nested payments present, `take=7` walk exact).
No defects found; no source changes from this proof (this note
appended only).
