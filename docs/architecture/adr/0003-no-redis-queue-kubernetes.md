# ADR-0003: No Redis, queue, or Kubernetes; bounded synchronous exports

**Status:** Accepted (17 Dec 2026)

## Context

Single-restaurant traffic does not justify extra infrastructure or its bill.
The risky operations are concurrency (double-booking a table, double-spending
a gift card) and report/export generation — both solvable inside PostgreSQL
and the API process.

## Decision

- **No Redis, no Kafka/queue service, no Kubernetes.** One API instance
  (Railway), one web app (Vercel), one PostgreSQL (Neon).
- **Concurrency in Postgres:** GiST exclusion constraint on table reservations
  (+ advisory lock), row locks (`SELECT … FOR UPDATE`) for gift-card/loyalty
  ledgers, unique constraints + idempotency keys for payments/webhooks.
- **Exports:** an `ExportJob` record plus **bounded synchronous generation**
  (row/date caps, formula-injection-safe CSV, small pure-JS PDF). No worker
  fleet; if an export ever outgrows the bound, the job record is the seam to
  move generation out of process.
- **Notifications** send with consent/quiet-hours checks and a
  `NotificationLog`; deferred work (reminders, deposit refunds, expiry
  sweeps) runs through a transactional outbox + in-process scheduled jobs
  guarded by a Postgres advisory lock — still no queue service.
- **Storage:** local disk. An S3-compatible driver is an unwired hook:
  `STORAGE_DRIVER=s3` currently fails uploads loudly (503) until an S3
  client is added behind `StorageService`.
- **No MFA build-out** in this scope; strong passwords (Argon2id), refresh
  rotation and RBAC carry the auth story.

## Consequences

- Lowest possible monthly cost and operational surface for the owner.
- A single API instance is a deliberate trade-off: deploys/restarts are brief
  and health-checked; horizontal scaling would first require moving reminder
  scheduling and rate-limit state out of process (documented, not built).
