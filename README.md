# Ember & Oak — Restaurant Backend (NestJS + Prisma + PostgreSQL)

Standalone backend for a single restaurant. **npm only** (Windows-friendly).
You only add `.env`, install, migrate, seed, and run.

## Features (379 routes: 377 under `/api/v1` + 2 health probes)

Full catalogue: `docs/api/README.md`. In short:

- **Guest:** menu (filters/facets/quick-view), restaurant profile,
  content/gallery/FAQ/story/press, theme, reservations (availability,
  deposit, modify/cancel, waitlist), online ordering, promotions,
  gift cards (buy/balance/corporate), loyalty rules, events,
  private-dining/catering enquiries with estimates, reviews,
  careers, contact, newsletter (double opt-in). Guests need only
  name + phone; email is optional.
- **Customer account:** own reservations/orders (modify/cancel/
  reorder), loyalty balance/transactions/redeem-quote, preferences,
  profile + account deletion (`DELETE /auth/me`).
- **Admin:** dashboard (summary/time-series/alerts/checklist),
  reservations (incl. internal staff notes), orders, payments/
  refunds, menu, restaurant config (profile, locations, hours,
  policies, tax/fees, areas/tables), content, media, promotions,
  gift cards + designs, loyalty, enquiries/private-dining/catering
  catalogues, events, reviews, careers, customers (export/
  anonymize/delete), staff (invite/roles/deactivate) + roles/
  permissions catalogue, theme editor (6 presets + custom colours/
  fonts), notifications (templates/logs/retry/test-send), reports,
  exports, audit logs, metrics + outbox dead-letter retry.
- **Platform:** Argon2id passwords, rotating refresh tokens,
  deny-by-default granular RBAC, Zod validation with exact
  field-level errors, idempotency keys, rate limiting, public
  ETag/304 caching, compression, request timeouts, structured
  JSON logging, transactional outbox + in-process jobs, Stripe
  webhooks (stub mode without keys), Swagger at `/api/docs`.

## Run it (Windows PowerShell or cmd)

You need: Node.js 20+ and a PostgreSQL database. Run every command from
this folder (the one containing `package.json` and `.env`).

Easiest database: Docker Desktop, then `docker compose up -d` starts a
local PostgreSQL whose credentials already match `.env.example`.
A local PostgreSQL install or a free Neon/Supabase database also works —
only `DATABASE_URL` in `.env` changes.

```powershell
npm install
copy .env.example .env
```

Open `.env` and set at least:

- `DATABASE_URL` — already correct for the Docker option above; replace
  it if you use your own PostgreSQL/Neon/Supabase
- `JWT_ACCESS_SECRET` — required, left empty in the example on purpose.
  Generate one (PowerShell, cmd, macOS and Linux all accept this):

  ```powershell
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```

  Paste the output as the value. The app refuses to boot without it and
  tells you exactly which variable is wrong.

Then:

```powershell
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
npm run start:dev
```

(`npm run dev` is the same as `start:dev`. For a brand-new local database
you can use `npx prisma migrate dev` instead of `migrate deploy`; never
use `migrate dev` against a production database.)

Watch the seed output: generated passwords are printed there, once (see
below). If PowerShell refuses to run npm ("running scripts is disabled on
this system"), use `npm.cmd` / `npx.cmd` instead, or run the same commands
in cmd.

- API base: `http://localhost:4000/api/v1`
- Swagger docs: `http://localhost:4000/api/docs`
- OpenAPI snapshot for frontend codegen: `docs/api/openapi.json`
  (379 operations / 632 schemas; all 375 JSON success responses are
  typed, error `details` is a `oneOf`, all 4,916 responses declare
  `x-request-id`, and all 183 of 183 request bodies carry field
  examples — every field exemplified, assembled examples proven
  against their Zod schemas — and all 584 of 584 parameters
  carry examples; regenerate with `npm run docs:openapi` after
  route/DTO changes; see `docs/api/FRONTEND-INTEGRATION.md` §17
  for the small remaining gaps: remaining plain scalars and
  undeclared `x-api-version`/rate-limit headers)
- Health: `http://localhost:4000/health/live` and `/health/ready`

### Seeded logins (change before any real launch)

| Role | Email | Password |
|---|---|---|
| Owner | `owner@emberandoak.com` | `SEED_OWNER_PASSWORD` from `.env`, else generated + printed once at seed time |
| Demo customer | `demo@emberandoak.com` | `SEED_DEMO_CUSTOMER_PASSWORD`, else generated + printed once |
| Manager / Host / Kitchen / Staff | `manager@` / `host@` / `kitchen@` / `staff@emberandoak.com` | `SEED_MANAGER_PASSWORD` / `SEED_HOST_PASSWORD` / `SEED_KITCHEN_PASSWORD` / `SEED_STAFF_PASSWORD`, else generated + printed once |

There are NO default/known passwords. Seeding in production is refused
unless `SEED_ALLOW_PRODUCTION=true` AND every `SEED_*_PASSWORD` is set
(12+ chars). Save generated passwords when printed — shown once only.

Generated passwords are printed only when an account is first created.
If you lose one, re-running the seed will not print or reset it (existing
accounts are never touched) — reset it through the forgot-password flow
or update the account in the database.

Seed data is the design's sample dataset (Monday closed, deposit $25/guest
for 6+, tax 8.875% sample, 128 sample reviews averaging 4.7, demo loyalty
717 points), expanded in round 14 so the frontend demo looks like a
trading restaurant: 32 dishes across 5 menu sections (starters/mains/
sides/desserts/drinks) with modifiers, variants, dietary tags and
allergens, 12 gallery items, 6 team members, 5 timeline entries,
4 placeholder suppliers, 12 FAQs, 5 career roles and 6 upcoming events
(catalogue in `prisma/seed-demo-content.ts`). Sample copy stays labelled
"Sample", team/supplier names stay placeholders, and dish photos reuse
the shipped image pool until real photography is supplied. Press/legal
content stays placeholder — never invented.
Re-running the seed is safe: admin-edited settings/prices/status/points
are preserved, existing passwords/roles/suspensions are never reset.

## Optional integrations (stub/log mode by default)

| Feature | Env vars | Without them |
|---|---|---|
| Stripe payments | `STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (all three, same account/mode; production refuses a partial set) | Stub PaymentIntents, clearly labelled, never a real charge. The publishable key alone is public-safe and is served to the browser as `stripePublishableKey` (+ `paymentsEnabled`/`paymentsStub`) on `GET /public/restaurant` for Stripe.js; secret/webhook keys never leave the server |
| Email | `EMAIL_HOST=smtp.gmail.com`, `EMAIL_PORT=587`, `EMAIL_SECURE=false`, `EMAIL_USER`, `EMAIL_PASS` (Google App Password), `EMAIL_FROM` (legacy `SMTP_*` / `MAIL_FROM` also accepted) | Emails are logged only |
| SMS | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | SMS logged only |
| File storage | `STORAGE_DRIVER=local` (default, dev) or `STORAGE_DRIVER=cloudinary` (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`) | Local disk (`UPLOAD_DIR`) or Cloudinary CDN |
| Error tracking | `SENTRY_DSN` | Off (hook only; no Sentry SDK is bundled) |
| MFA / captcha | — | Not built (hooks only); do not promise them yet |

Environment: `.env.example` documents every variable the boot-time
schema (`src/config/env.schema.ts`, 71 variables) accepts, plus the
Docker-Compose-only `POSTGRES_*` and Prisma's `PRISMA_ENGINES_MIRROR`.
Only `DATABASE_URL` and `JWT_ACCESS_SECRET` are required locally
(`GIFT_CARD_HMAC_SECRET` is additionally required in production);
everything else has a safe default or a stub/log mode. Invalid
values fail boot with a message naming each bad variable.

If `npx prisma generate` cannot download Prisma engines on your network,
set this in `.env` (or your shell) and retry:
`PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma`

## API contract

- Success: `{ "success": true, "data": ..., "requestId": "..." }`
- Error: `{ "success": false, "statusCode": 400, "code": "VALIDATION_ERROR",
  "errorCode": "VALIDATION_ERROR", "message": "...",
  "details": [{ "field": "partySize", "messages": ["..."] }],
  "requestId": "...", "path": "/api/v1/...", "timestamp": "..." }`
  (`details` only when present; `errorCode` aliases `code`.)
  Stable codes: `VALIDATION_ERROR`, `UNAUTHORIZED`,
  `INVALID_CREDENTIALS`, `ACCOUNT_SUSPENDED`, `ACCOUNT_LOCKED`,
  `EMAIL_NOT_VERIFIED`, `TOKEN_INVALID`, `TOKEN_EXPIRED`, `FORBIDDEN`,
  `NOT_FOUND`, `CONFLICT`, `VERSION_CONFLICT`, `INVALID_STATE_TRANSITION`,
  `IDEMPOTENCY_CONFLICT`, `RATE_LIMITED`, `PAYLOAD_TOO_LARGE`,
  `UNSUPPORTED_MEDIA_TYPE`, `METHOD_NOT_ALLOWED`, `PAYMENT_PROVIDER_ERROR`,
  `THIRD_PARTY_ERROR`, `BAD_GATEWAY`, `GATEWAY_TIMEOUT`,
  `SERVICE_UNAVAILABLE`, `INTEGRATION_NOT_CONFIGURED`,
  `DATABASE_UNAVAILABLE`, `INTERNAL_ERROR`.
  Stack traces and secrets are never returned; 5xx messages are generic
  by design, with the detail in the server log under the same requestId.
- Lists: `?page=1&limit=20&sort=createdAt:desc&search=...` — limit max 100,
  sort fields are allowlisted per endpoint, response `data = { items, meta }`.
- Auth: `Authorization: Bearer <accessToken>`; refresh tokens rotate and
  reuse revokes the whole session family. Bearer-token API (no cookies),
  so CSRF does not apply; CORS is an allowlist from `CORS_ORIGINS`
  (in production every origin must be public https — a localhost or
  http origin, like the dev default, fails the boot; likewise
  `FRONTEND_URL` is required public https in production).
- These POSTs accept `Idempotency-Key: <uuid>` (max 128 chars): order
  placement, reservation creation, gift-card purchase, enquiry creation,
  event booking, career application, admin payment refund, and admin
  gift-card issue / corporate orders (`POST /admin/gift-cards/issue`,
  `POST /admin/gift-cards/corporate-orders`). A replay with the same
  key + same body returns the original response instead of executing
  twice — for gift-card issue the replay never re-shows redemption
  secrets (shown once, never stored); the same key with a different
  body is 409 `IDEMPOTENCY_CONFLICT`. Keys are bound to the caller
  (account or guest) and expire after 24 hours.
- Versioning: `/api/v1` + `x-api-version` header. A deprecated version will
  additionally send `Deprecation: true` and `Sunset: <date>` headers before
  removal.
- Money is integer cents everywhere. Timestamps are UTC; restaurant-local
  logic uses the location/profile timezone (`America/New_York` for the
  seeded demo; `RESTAURANT_TIMEZONE` is the fallback). Order
  `scheduledFor` must be ISO 8601 **with a timezone offset** (e.g.
  `2027-01-01T19:00:00-05:00`); a naive timestamp is a 400.
- Serious payment problems (webhook mismatch, dispute reinstated,
  refund failed after being recorded) raise a `payment.alert` staff
  email — inbox from `notifications.config` `staffEmail`, else the
  restaurant profile email; never sent to the guest. SMS bodies are
  capped at 6 segments (`MAX_SMS_SEGMENTS`); a longer template is
  refused with a clear error instead of sending. Export creation is
  throttled to 10/minute and export list/detail/download responses
  send `Cache-Control: private, no-store`.

## Architecture notes

- Modular monolith: `src/modules/*` (26 feature modules), `src/common/*`
  cross-cutting (envelope, guards, validation, utils, cache, idempotency,
  outbox, jobs, observability) — map: `docs/architecture/project-structure.md`,
  `src/integrations/*` Stripe/email/SMS/storage, `src/database/*` Prisma.
- Deny-by-default RBAC: 53 granular permissions (`reservations.read`, …)
  seeded per role; guards load permissions fresh from the DB.
- Reservation double-booking is prevented in PostgreSQL itself by a GiST
  exclusion constraint on `ReservationTable` (see migration `0001_init`).
- No Redis/queue: transactional outbox + in-process scheduled jobs with a
  Postgres advisory lock (multi-instance safe later).
- Single restaurant by design (no multi-tenancy). `Location` is modelled
  with one seeded location for the design's second-location readiness.
- DB pool: tune via `DATABASE_URL` params, e.g. `?connection_limit=10`.
  Slow queries log above `SLOW_QUERY_MS` (default 500) as structured
  `db.slow_query` JSON (params/literals never logged).
- Public menu/content/theme/restaurant and
  private-dining/catering/gift-card catalogue GETs (12 routes) are cached
  in memory with ETag/304
  (`PUBLIC_CACHE_TTL_SECONDS`, default 60, menu capped 30s and
  `/public/restaurant` cached 30s; admin
  writes invalidate on that instance — multi-instance staleness is
  bounded by the TTL, no Redis). CI: `.github/workflows/ci.yml`
  (npm; optional PostgreSQL e2e job). Webhook + deprecation policy:
  `docs/api/webhooks.md`; backup/restore/rollback runbook:
  `docs/deployment/backup-rollback.md`.
- Dependency audit: dependencies were upgraded and manually
  reviewed (`docs/DEPENDENCY-AUDIT.md`), but `npm audit` itself has
  not been run in the build environment (registry proxy returns
  403 on the audit request) — run it on an unrestricted network
  before release; do not claim "audit clean" until then.
- Backups: use your Postgres host's snapshots/`pg_dump`; migrations are
  forward-only — roll back by restoring a backup or writing a new migration.
  Full procedure (incl. what a dump does NOT contain, the Prisma
  query-parameter caveat for `pg_dump`, and stopping jobs before a
  restore so outbox events don't replay): `docs/deployment/README.md`.
- Observability: structured JSON logs (one line per event, request-id
  correlated, secrets/PII redacted, guest codes in paths masked);
  `GET /health/ready` verifies DB + migration state; admin ops at
  `GET /api/v1/admin/metrics` (process counters + outbox/jobs state),
  `GET /api/v1/admin/outbox/dead-letter` and
  `POST /api/v1/admin/outbox/dead-letter/:id/retry`, plus
  `POST /api/v1/admin/notifications/logs/:id/retry` for failed
  deliveries — all owner/admin (`settings.manage` /
  `notifications.manage`).

## Scripts

```powershell
npm run start:dev     # dev server with watch (alias: npm run dev)
npm run start:debug   # dev server with Node inspector + watch
npm run build         # production build to dist\
npm run start         # run dist\main.js (run build first)
npm run typecheck
npm run lint
npm test              # unit tests (no database needed)
npm run test:watch    # unit tests in watch mode
npm run test:e2e      # real-PostgreSQL e2e; needs TEST_DATABASE_URL
                      # pointing at a migrated + seeded TEST database
                      # plus SEED_OWNER_PASSWORD and
                      # SEED_DEMO_CUSTOMER_PASSWORD matching that seed
                      # (no default passwords), otherwise SKIPPED/fails
npm run db:generate   # prisma generate
npm run db:migrate    # prisma migrate deploy
npm run db:migrate:dev
npm run db:seed
npm run db:studio
npm run prisma:validate
npm run prisma:format
npm run prisma:generate       # same as db:generate
npm run docs:openapi          # rebuild + regenerate docs/api/openapi.json
npm run docs:openapi:check    # rebuild first, then fail if the OpenAPI snapshot is stale
node scripts\verify-db.mjs   # seed counts + double-booking constraint
                              # proof against a migrated + seeded
                              # TEST database (see the script header)
node scripts\verify-http-concurrency.mjs  # live-HTTP concurrency proof
node scripts\verify-invariants.mjs        # data-integrity invariants
                              # (both: test database only, see headers)
```

## Troubleshooting (fresh install)

- **"Invalid environment configuration"** — the message lists every bad
  variable by name. Usually `JWT_ACCESS_SECRET` is still empty or
  `DATABASE_URL` does not start with `postgresql://`. Boolean variables
  (e.g. `SWAGGER_ENABLED`) must be `true`/`false` or commented out —
  an empty value is rejected.
- **`P1001: Can't reach database server`** — PostgreSQL is not running, or
  `DATABASE_URL` host/port/credentials are wrong. With Docker:
  `docker compose ps` should show the container healthy; the credentials
  must match `.env` (changing `POSTGRES_PASSWORD` after the volume was
  created does not change the database password).
- **`EADDRINUSE` / port 4000 busy** — another copy is already running, or
  set a different `PORT` in `.env`.
- **Prisma engine download fails** — set `PRISMA_ENGINES_MIRROR` (see
  `.env.example`) and re-run `npx prisma generate`.
- **argon2 native build fails during `npm install`** — prebuilt Windows
  binaries normally cover this; if your Node/architecture has none,
  install the Visual Studio Build Tools ("Desktop development with C++")
  and re-run `npm install`. Use Node 20 or newer, 64-bit.
- **Swagger 404 at `/api/docs`** — expected in production
  (`NODE_ENV=production` turns it off unless `SWAGGER_ENABLED=true`).
- **`/health/ready` returns 503** — PostgreSQL is unreachable, migrations
  are not current (run `npx prisma migrate deploy`; the server log line
  `health.ready_failed` names pending/failed/drifted migrations), or the
  instance is draining for shutdown. `/health/live` only proves the
  process is running.


## Production deployment (Windows & Linux)

Set production environment variables in `.env` (or your platform's secret manager):
- `NODE_ENV=production`, `PORT=4000`, `DATABASE_URL`
- `JWT_ACCESS_SECRET` (32+ char random), `GIFT_CARD_HMAC_SECRET` (32+ char random)
- `FRONTEND_URL` (public `https://...`), `CORS_ORIGINS` (exact `https://...` origin)
- `STORAGE_DRIVER=cloudinary` + `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- `EMAIL_HOST=smtp.gmail.com`, `EMAIL_PORT=587`, `EMAIL_SECURE=false`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`

### Windows PowerShell
```powershell
npm ci
npx prisma generate
npx prisma migrate deploy
# First-time fresh DB only (requires SEED_ALLOW_PRODUCTION=true + all SEED_*_PASSWORD set):
# npx prisma db seed
npm run build
npm start
```

### Linux / macOS
```bash
npm ci
npx prisma generate
npx prisma migrate deploy
# First-time fresh DB only:
# npx prisma db seed
npm run build
npm start
```

### Docker Compose (PostgreSQL + Backend)
```bash
docker compose --profile app up -d --build
docker compose exec api npx prisma migrate deploy
```
