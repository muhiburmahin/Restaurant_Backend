# Gap Analysis Addendum — FAANG-level backend completeness check (Dec 17 21:56)

> **Historical plan (2026-12-17) — superseded in places.** Shipped reality:
> standalone **npm-only** backend (no pnpm/Turborepo/workspace, no frontend
> in this package), single restaurant, 93 models/47 enums, envelope
> `{success,data,requestId}` / `{success:false,statusCode,code,message,details?,requestId}`,
> Swagger at `/api/docs`, local-disk storage (S3 driver not wired). Current
> truth: [README](../../README.md), [../api/README.md](../api/README.md),
> [../IMPLEMENTATION-CHECKLIST.md](../IMPLEMENTATION-CHECKLIST.md),
> [../AUDIT-2026-12-18.md](../AUDIT-2026-12-18.md). Kept for design canon
> and decision history; do not follow its commands literally.

Scope unchanged: backend only, single restaurant, npm/Windows, no frontend, no multi-tenant.
Each item: gap found → addition to plan → reason. Workers must implement or explicitly
report why not; coordinator verifies at phase gates.

## Error handling & API contract
- Error taxonomy complete: validation (exact field-level), auth, authz, not-found, conflict/
  unique, DB, payment, third-party, rate-limit, payload-too-large, unsupported-media,
  idempotency-conflict, state-machine-invalid-transition, unexpected. Stable machine `code`s.
- Standard list contract everywhere: pagination (page/limit with max), sort allowlist,
  filter DTOs, total count; no unbounded lists. Reason: admin tables + exports safety.
- Idempotency-Key support on POST orders/reservations/gift-card purchase/redemption/payments
  (IdempotencyRecord, replay returns original response). Reason: double-click/retry safety.
- Optimistic concurrency (`version` field) on admin-edited aggregates (menu item, settings,
  reservation). Reason: two staff editing same record.
- API versioning /api/v1 + deprecation header policy documented.

## Security
- Brute-force lockout + progressive delay on login; password policy; breached-password
  check optional-ready; session revocation list via AuthSession; refresh reuse detection
  (token family revoke). CSRF: bearer-token API + SameSite refresh cookie + origin check.
- Upload validation: mime sniffing, size caps, image re-encode/strip EXIF note, virus-scan
  hook interface. SSRF guard on any remote-URL fetch. CSV formula injection neutralization.
- Gift-card codes: crypto-random, stored hashed (HMAC), shown once, never logged.
- PII: redacted logs, customer data export + deletion/anonymization endpoint (admin, audited),
  consent records for email/SMS marketing, retention policy doc.

## Concurrency & data integrity
- Reservation: GiST exclusion constraint + advisory lock allocation + hold expiry (pending
  holds expire, job releases). Table combination allocation rules tested.
- Gift-card/order/loyalty ledgers immutable; balance derived + cached with reconciliation
  check job/report. Row locks (SELECT FOR UPDATE) on redemption/points spend.
- State machines explicit + transition guards: reservation, order, payment, gift card,
  enquiry, event booking, waitlist. Invalid transition = typed 409, never silent.
- Money: integer cents, rounding policy documented (tax per-order, half-up), promo/gift/
  points stacking order fixed + tested, deposit forfeit/refund rules.
- DB check constraints where Prisma can't: non-negative amounts, party size bounds,
  end>start, percentage ranges (raw SQL in migration).

## Time & scheduling
- UTC storage, America/New_York business logic, DST spring/fall tests, cutoff rules
  (last seating, kitchen close), special dates/holiday closures, booking window.
- In-process scheduled jobs (no Redis): hold/waitlist expiry, reminder dispatch via outbox,
  export expiry, token cleanup — with advisory lock so multi-instance safe later.

## Observability & operations
- Structured JSON logs, request IDs, audit log on sensitive admin actions, health live/ready,
  graceful shutdown, DB pool limits, slow-query logging threshold, metrics endpoint
  (prom-client optional-ready, admin-protected), error tracking hook (Sentry via env, off default).
- Outbox pattern for notifications/webhook side-effects (OutboxEvent, retry with backoff,
  dead-letter status) — no queue infra needed.
- Backup/restore + migration rollback notes; seed idempotent; fresh-install verification script.

## API completeness vs UI (screen-to-API audit)
- Every design screen/state mapped to endpoints incl. empty/error states, owner ROI
  calculate endpoint (formula server-side, no invented price), 86 board toggle,
  orders pipeline transitions, enquiries quote builder, reviews pin-max-3 + reply,
  waitlist position/hold, gift balance/corporate, loyalty ledger, account preferences.
- Public endpoints expose only approved public data; admin endpoints permission-gated;
  guest endpoints rate-limited + bot-abuse notes (captcha hook optional-ready).

## Testing additions
- Contract tests: OpenAPI snapshot + envelope shape; concurrency: parallel reservation
  same table/time, parallel gift redemption; webhook duplicate/out-of-order; DST dates;
  permission matrix tests; CSV injection; idempotency replay; state-machine invalid moves.
