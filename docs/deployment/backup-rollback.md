# Backup, restore & rollback runbook

Operational runbook for the Ember & Oak API. The owner-level summary
lives in [README.md](./README.md) ("Backups & restore", "Rollback");
this document is the step-by-step version to follow during an
incident, plus the routine that keeps backups trustworthy.

## What a backup must cover

| Piece | Where it lives | Backup |
|---|---|---|
| PostgreSQL (all business data) | Neon (or your Postgres) | Provider PITR + manual `pg_dump` |
| Uploaded files | `UPLOAD_DIR` on the API host's disk/volume | Copy the folder/volume separately — a DB dump does **not** include uploads |
| Secrets / env | Host env UI + your password manager | Never in the dump, never in git. Losing `JWT_ACCESS_SECRET` logs everyone out; losing `GIFT_CARD_HMAC_SECRET` breaks gift-card verification |
| Stripe / SMTP / Twilio state | Provider dashboards | Not backed up by us; reconcile payments in Stripe after any DB restore (below) |

Dumps contain guest PII and password hashes: encrypt them, store
them off the API machine, and limit who can read them.

Suggested targets for a single restaurant (adjust deliberately, then
write your numbers here): **RPO ≤ 24h** (daily dump + provider PITR
usually beats this), **RTO ≤ 2h** (restore + redeploy + smoke test).
Retention: keep daily dumps 14 days, one weekly for 8 weeks, one
monthly for 12 months; delete older ones so PII does not pile up.

## Routine backups

1. **Provider backups (primary):** on Neon, verify automated
   backups / point-in-time restore are enabled and note the restore
   window for your plan. A restore creates a branch — test that you
   can create one before you need it.
2. **Manual dump (second copy),** e.g. daily from your machine or a
   scheduled job. Needs PostgreSQL client tools, same major version
   as the server or newer, and the **direct** (non-pooled) connection
   string:

   ```bash
   pg_dump --format=custom --file=backups/ember-oak-$(date +%Y%m%d).dump "$DATABASE_URL"
   ```

   Windows PowerShell: set `$env:DATABASE_URL` first and use
   `$env:DATABASE_URL`. Caveat: `DATABASE_URL` may carry Prisma-only
   query parameters (`?connection_limit=10`, `?schema=public`) that
   libpq tools reject with "invalid URI query parameter" — strip the
   query string for `pg_dump`/`pg_restore` (keep `sslmode=require`
   if your host needs it).
3. **Uploads:** copy `UPLOAD_DIR` on the same schedule (host volume
   snapshot or file copy). Until the S3 storage driver is wired, this
   folder is the only copy of uploaded media.
4. **Before every production deploy that runs a migration:** take a
   fresh dump (or note the Neon PITR timestamp) and record which API
   build is currently live. Rollback without a pre-deploy restore
   point is guesswork.

## Restore drill (monthly)

An untested backup is a guess. Once a month: restore the latest dump
into a throwaway database/branch, point a local API at it
(`DATABASE_URL` + `npm run start` after `npx prisma migrate deploy`),
confirm `GET /health/ready` is 200 and the public menu loads, then
delete the throwaway. Note the date of the last successful drill
here: _not yet recorded — fill in after the first drill._

## Restore (incident)

1. **Stop the API first** (or set `JOBS_ENABLED=false` and block
   traffic). A restored database replays whatever was pending at
   dump time: outbox events will re-send notifications and re-run
   payment side-effects, and sessions/tokens revert to dump time.
   Decide before starting whether pending outbox rows should be
   cleared — usually yes when restoring over a live incident:

   ```sql
   DELETE FROM "OutboxEvent" WHERE status IN ('PENDING','PROCESSING');
   ```

2. **Restore into an empty database**, never over the live one
   (provider PITR branch, or):

   ```bash
   pg_restore --no-owner --no-privileges --dbname="$DATABASE_URL" backups/<file>.dump
   ```

   (Same query-string caveat as `pg_dump`.)
3. **Bring the schema to this build:** `npx prisma migrate deploy`.
   `/health/ready` refuses traffic until migrations are current, so
   a skipped step shows up as 503, not silent corruption.
4. **Restore `UPLOAD_DIR`** from its own backup; confirm `.env`
   secrets match the restored data (see the table above).
5. **Reconcile payments:** anything paid/refunded in Stripe after
   the dump time is not in the restored DB. Check the Stripe
   dashboard for the gap window; verified webhooks redelivered by
   Stripe are idempotent (see
   [../api/webhooks.md](../api/webhooks.md)), but events Stripe has
   stopped retrying must be replayed from the dashboard or fixed
   manually in admin. Do not re-charge guests to "fix" a restore.
6. **Start and verify:** `GET /health/ready` 200, then the smoke
   test in [README.md](./README.md) (public menu, owner login, test
   reservation/order in stub mode). Check
   `GET /api/v1/admin/outbox/dead-letter` for events that
   dead-lettered around the incident. Note: the public
   menu/content/theme cache is in-memory and starts empty on boot,
   so a restart never serves pre-restore content.

## Rollback (bad deploy)

Decide which of these you are in — they have different fixes:

- **App bug, schema unchanged or additive:** redeploy the previous
  API build (Railway → Deployments, or your host's equivalent).
  Migrations are forward-only and additive migrations keep old code
  working, so this is the common, safe path. Prefer additive
  (expand) migrations for exactly this reason; contract (dropping
  columns) in a later deploy once the new code is proven.
- **Migration is the problem / data corrupted:** do not try to
  "migrate down" — there is no down migration. Restore the
  pre-deploy backup/PITR branch (steps above), point `DATABASE_URL`
  at it, redeploy the previous API build, smoke test. Accept that
  writes since the restore point are lost; reconcile payments per
  step 5 above.
- **Bad config/secret:** fix the env value and redeploy; no restore
  needed. Remember rotating `JWT_ACCESS_SECRET` logs everyone out.

After any rollback: announce what happened in your ops notes with
timestamps (deploy, detection, restore point, data-loss window if
any) while it is fresh.
