# Deployment — Ember & Oak API (owner guide, low cost)

This package is the **standalone backend only** (npm, no workspace, no
pnpm). There is no frontend in this zip and no Dockerfile/compose
full-stack profile: `docker-compose.yml` runs local PostgreSQL for
development only. A future web app deploys separately and talks to this
API over HTTPS.

Suggested production shape — no servers to babysit, no Redis/queue:

| Piece | Service | Notes |
|---|---|---|
| API (this package) | **Railway** (or any Node host) | One small service; health-checked |
| PostgreSQL | **Neon** (or any Postgres) | Free tier to start |
| DNS/TLS | **Cloudflare** or the host's own | `api.<domain>` → the API service |

## Owner-only setup list (only you can do these)

1. Buy/own the domain.
2. Create accounts: Railway (or chosen Node host), Neon.
3. In Neon: create project `ember-oak`, copy a connection string.
   **Use the direct (non-pooled) string for `DATABASE_URL`.** The Prisma
   schema reads only `DATABASE_URL` — there is no `DIRECT_URL` support —
   and `prisma migrate deploy` needs a direct connection (advisory
   locks do not work through a transaction pooler). At single-restaurant
   traffic the direct string is fine for the app too; tune with
   `?connection_limit=10` if needed.
4. Generate two different secrets (`JWT_ACCESS_SECRET` and
   `GIFT_CARD_HMAC_SECRET`), e.g.
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
   Production boot refuses placeholder/low-entropy values.
5. Decide every seed password (see below) before the first seed.
6. Optional, when ready: Stripe account (test keys first) + webhook
   endpoint, SMTP mailbox, Twilio number.
7. Supply real press quotes/awards and final Privacy/Terms copy
   (placeholders ship until then — nothing is invented for you).

Nobody else needs your passwords: each platform's env UI is where secrets
go; never commit a real `.env`.

## Environment variables (production)

Full annotated list: `.env.example`. The production-critical ones:

| Variable | Production value |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | injected by the host — do not set |
| `DATABASE_URL` | Neon **direct** string (see above) |
| `JWT_ACCESS_SECRET` | generated secret, 32+ chars (required) |
| `GIFT_CARD_HMAC_SECRET` | generated secret, 32+ chars (**required in production**) |
| `JWT_REFRESH_SECRET` | leave empty (reserved; refresh tokens are opaque + DB-hashed) |
| `CORS_ORIGINS` | exact web origin(s), e.g. `https://www.<domain>` (no paths, no wildcard) |
| `API_PUBLIC_URL` | `https://api.<domain>` |
| `FRONTEND_URL` | `https://www.<domain>` (auth email links) |
| `PUBLIC_WEB_URL` | `https://www.<domain>` (newsletter links; optional but set it) |
| `TRUST_PROXY` | `1` behind the host's proxy, so rate limiting sees real client IPs |
| `SWAGGER_ENABLED` | leave unset (off in production) unless you deliberately want `/api/docs` public |
| `STRIPE_PUBLISHABLE_KEY` / `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | all three together in production (publishable is served to the browser via GET /public/restaurant); blank = stub (no charges; stub confirmation is hard-disabled in production) |
| `SMTP_*` / `MAIL_FROM`, `TWILIO_*` | when ready; blank = log-only |
| `STORAGE_DRIVER` | `local` — the S3 driver is **not wired yet** and selecting it fails uploads with 503. Use a host with a persistent volume for `UPLOAD_DIR`, or accept that uploads are lost on redeploy until S3 is implemented |

There is no `DEFAULT_TIMEZONE` or `DIRECT_URL` variable; the restaurant
timezone lives on the location record.

## Deploy steps (API)

From this folder (the one with `package.json`):

```powershell
npm ci
npx prisma generate
npm run build
npx prisma migrate deploy   # release step, every deploy, before start
npm run start               # node dist/main.js
```

On Railway: root directory = this package, build command
`npm ci && npx prisma generate && npm run build`, start command
`npx prisma migrate deploy && npm run start` (or run the migration as a
separate release step). Migrations are forward-only; never
`migrate dev` / `db push` in production. Health check path:
`/health/ready`.

### First-boot seed (once, deliberate)

Production seeding is refused unless **all** of these are set:
`SEED_ALLOW_PRODUCTION=true` and a 12+ character password for every
seeded account (`SEED_OWNER_PASSWORD`, `SEED_DEMO_CUSTOMER_PASSWORD`,
`SEED_MANAGER_PASSWORD`, `SEED_HOST_PASSWORD`, `SEED_KITCHEN_PASSWORD`,
`SEED_STAFF_PASSWORD`). Then run `npm run db:seed` once. Afterwards,
remove `SEED_ALLOW_PRODUCTION` and the `SEED_*_PASSWORD` values from the
host env. Re-running the seed later is non-destructive (it never resets
passwords/roles/settings), but there is no reason to leave the guard
open. Decide whether the demo customer and sample reviews/menu stay in
production or are cleaned up in admin before launch.

### Stripe webhook (when enabling payments)

Stripe dashboard → Webhooks → endpoint
`https://api.<domain>/api/v1/payments/stripe/webhook`, copy its signing
secret to `STRIPE_WEBHOOK_SECRET`, redeploy. Test with Stripe test keys
+ a test card before switching to live keys. Without a webhook secret,
unsigned webhook events are rejected in production.

## Health checks & smoke test

- `GET https://api.<domain>/health/live` — process up.
- `GET https://api.<domain>/health/ready` — process + database reachable
  **and migrations current**: every `prisma/migrations/*` must be applied
  with a matching checksum, with none pending, failed, drifted or
  unknown to this build. 503 when PostgreSQL is unreachable, when a
  deploy skipped `prisma migrate deploy`, or while the instance is
  draining for shutdown. Point the host health check here so an
  unmigrated deploy never takes traffic.
- Shutdown: on SIGTERM/SIGINT the API marks itself unready, drains
  in-flight HTTP requests for up to 25s, then closes jobs (waiting up
  to 20s for a running tick) and disconnects Prisma. Set the host's
  termination grace period to **at least 60s** or the platform will
  SIGKILL mid-drain.
- After any deploy: check both, load `GET /api/v1/public/menu`, log in as
  owner, and place a test reservation/order in stub mode before enabling
  live payments.

## Backups & restore

Step-by-step runbook (routine, restore drill, incident restore,
rollback decision tree): [backup-rollback.md](./backup-rollback.md).

A backup is only the database. It does **not** include: uploaded files
(`UPLOAD_DIR` on local disk — back that folder/volume up separately, or
uploads vanish on restore), `.env` secrets (store them in your password
manager / host env UI, never in the dump), or anything in Stripe /
SMTP / Twilio. Dumps contain guest PII and password hashes — encrypt
them, keep them off the API machine, and limit who can read them.

- **Neon:** enable/verify automated backups (point-in-time restore window
  depends on plan); test a restore branch before you need it. This is
  the primary backup; manual dumps are the second copy.
- **Manual dump anytime** (needs PostgreSQL client tools, same major
  version as the server or newer):
  `pg_dump --format=custom --file=backups/ember-oak-YYYYMMDD.dump "$DATABASE_URL"`
  On Windows PowerShell set `$env:DATABASE_URL` first and use
  `$env:DATABASE_URL`. **Caveat:** `DATABASE_URL` may carry Prisma-only
  query parameters (`?connection_limit=10`, `?schema=public`) that
  libpq tools reject with "invalid URI query parameter" — strip the
  query string for `pg_dump`/`pg_restore` (keep `sslmode=require` if
  your host needs it). Use the **direct** (non-pooled) connection
  string, not a transaction-pooler one.
- **Restore:**
  1. Stop the API first (or set `JOBS_ENABLED=false` and block traffic):
     a restored database replays whatever was pending at dump time —
     outbox events will re-send notifications and re-run payment
     side-effects, and sessions/tokens revert. Decide before starting
     whether pending `OutboxEvent` rows should be cleared
     (`DELETE FROM "OutboxEvent" WHERE status IN ('PENDING','PROCESSING')`)
     — usually yes when restoring over a live incident.
  2. Restore into an **empty** database (never over the live one):
     `pg_restore --no-owner --no-privileges --dbname="$DATABASE_URL" backups/<file>.dump`
     (same query-string caveat as above).
  3. `npx prisma migrate deploy` to bring the schema to this build.
  4. Restore `UPLOAD_DIR` from its own backup; confirm `.env` secrets
     match the restored data (changing `JWT_ACCESS_SECRET` logs
     everyone out; changing `GIFT_CARD_HMAC_SECRET` breaks gift-card
     code verification).
  5. Start the API and verify: `GET /health/ready` must be 200 (it
     checks migration state), then the smoke test below. Check
     `GET /api/v1/admin/outbox/dead-letter` for events that
     dead-lettered around the incident.
- **Test restores** on a schedule (e.g. monthly): restore the latest
  dump into a throwaway database/branch and boot the API against it.
  An untested backup is a guess. Local Docker dev data lives in the
  `ember-oak-pgdata` volume — `docker compose down -v` deletes it.

## Rollback

- **API:** redeploy the previous build (Railway → Deployments).
- **Database:** migrations are forward-only. If a migration is the
  problem, restore the Neon backup/branch from before the deploy, point
  `DATABASE_URL` at it, redeploy the previous API build, smoke test.
  Prefer additive migrations so old code keeps working during rollout.

## Cost notes

Start on free tiers (Neon Free, Cloudflare Free) + the smallest Railway
service. The first paid upgrades that matter, in order: Neon backup
window/compute, Railway instance size, persistent storage for uploads.
Nothing in this architecture requires Redis, queues, or extra workers
(ADR-0003). Public menu/content/theme/restaurant and
private-dining/catering/gift-card catalogue responses (12 routes) are
cached in memory per instance (`PUBLIC_CACHE_TTL_SECONDS`,
default 60, menu capped at 30s and `/public/restaurant` cached
30s; ETag/304 supported, admin writes invalidate). If you ever run
more than one API instance, an admin edit is instant only on the
instance that served it — others may serve the previous copy until
the TTL expires. That bounded staleness is the no-Redis trade-off;
see `src/common/cache/public-cache.service.ts`. Known hooks-only items: S3 storage driver, Sentry SDK, MFA,
captcha.
