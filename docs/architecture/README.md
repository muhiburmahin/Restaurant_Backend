# Architecture Overview — Ember & Oak

**One restaurant, one copy, one deployable API.** This package is the
standalone backend: a NestJS modular monolith whose modules mirror the
design's screens, with PostgreSQL via Prisma. It is deliberately *not*
multi-tenant and uses no Redis, queue, or Kubernetes (see ADRs below).
Clean module boundaries plus the `Location` model keep a later conversion
feasible if the owner ever chooses it — that conversion is explicitly out
of scope now. **npm only**; there is no workspace/pnpm/Turborepo and no
frontend in this package (a future web app consumes `/api/v1`).

Background analysis: [phase1-analysis-and-build-plan.md](phase1-analysis-and-build-plan.md)
(historical Phase-1 plan; the shipped schema is 94 models/47 enums, not
the 50/35 draft). Current status: [../IMPLEMENTATION-CHECKLIST.md](../IMPLEMENTATION-CHECKLIST.md)
and [../AUDIT-2026-12-18.md](../AUDIT-2026-12-18.md).

## System diagram

```mermaid
flowchart LR
  Guest[Guest browser] --> Web[Future web app<br/>separate deploy]
  Admin[Owner / staff browser] --> Web
  Web -->|REST /api/v1, JWT| API[This package<br/>NestJS modular monolith :4000]
  API --> DB[(PostgreSQL 16<br/>Prisma)]
  API -.->|optional, stub if no keys| Stripe[Stripe]
  API -.->|optional, log-only if unset| SMTP[SMTP email]
  API -.->|optional, log-only if unset| Twilio[Twilio SMS]
  API -->|local disk; S3 driver not wired yet| Storage[Upload storage]
  Stripe -.->|verified webhook| API
```

## Package layout

```
<this folder>/
  src/
    main.ts            bootstrap: prefix /api/v1, helmet, CORS allowlist,
                       capped body parsers, Swagger at /api/docs
    app.module.ts      module wiring + global guards/interceptors/filter
    config/            env schema (zod, fail-fast field-level messages)
    common/            envelope, exception filter, guards/decorators,
                       idempotency, outbox, in-process jobs, observability,
                       logging, validation/ (shared Zod pipe + helpers),
                       utils/ (pure helpers: money, security, state machine)
    database/          Prisma module/service
    integrations/      Stripe, email (SMTP), SMS (Twilio), storage
    modules/           feature modules (see module-map.md)
  prisma/              schema.prisma, migrations/, seed.ts
  scripts/             verify-db.mjs (real-PostgreSQL proof)
  docs/                architecture, database, api, deployment
  docker-compose.yml   local PostgreSQL only (development)
  .env.example         every env var, annotated
```

## Cross-cutting rules (every module)

- **Money is integer cents** everywhere; tax rate is milli-percent
  (8875 = 8.875%). No float money. See [../database/README.md](../database/README.md).
- **Time:** instants stored in UTC; opening hours, slots and reports are
  interpreted in the location's timezone (`America/New_York` seeded),
  DST-aware.
- **Guest-first:** reserve / order / gift card / enquire / waitlist / apply
  with name + phone; email optional; account optional.
- **Server prices everything.** The client never supplies trusted prices;
  checkout is `POST /public/orders/quote` then `POST /public/orders`,
  with stacking order promo → gift card → loyalty points.
- **Deny-by-default RBAC** with granular dot-named permissions (see
  [../api/README.md](../api/README.md)); Argon2id password hashing;
  short-lived access JWT + rotating opaque refresh tokens. Every route
  is explicitly public, authenticated-only, or permission-gated — an
  unclassified route is denied.
- **Consistent envelope** `{ success, data, requestId }` /
  `{ success: false, statusCode, code, message, details?, requestId }`
  with request IDs and redacted structured logs; exact field-level
  validation messages, never vague.
- **Health:** `GET /health/live` (process) and `GET /health/ready`
  (incl. DB; 503 when PostgreSQL is unreachable).
- **Optional integrations degrade to labelled stubs** (Stripe, SMTP,
  Twilio) so the API runs with only `DATABASE_URL` + `JWT_ACCESS_SECRET`
  set. Stub mode never charges or sends, and stub confirmation is
  hard-disabled in production. Storage is local disk; the S3 driver is
  an unwired hook that fails loudly (503) if selected.
- **Background work without a queue:** transactional outbox +
  in-process scheduled jobs guarded by a Postgres advisory lock.
- **Everything owner-editable is data, not code:** identity, hours,
  policy, fees/tax/tips, menu, promos, areas/tables, suites/packages,
  events, gift designs, loyalty rules, reviews, gallery, careers, FAQ,
  story/team, press (placeholder until owner supplies), legal copy
  (placeholder), notification templates, staff roles, checklist items.
- **No invented content:** press quotes/awards and final Privacy/Terms
  copy are owner-supplied placeholders.

## Decisions (ADRs)

1. [ADR-0001 — Modular monolith](adr/0001-modular-monolith.md)
2. [ADR-0002 — Single restaurant now; conversion kept feasible](adr/0002-single-restaurant.md)
3. [ADR-0003 — No Redis / queue / Kubernetes; bounded synchronous exports](adr/0003-no-redis-queue-kubernetes.md)

## Companion documents

- [project-structure.md](project-structure.md) — where everything lives: module anatomy, common/utils, naming rules
- [module-map.md](module-map.md) — API modules, responsibilities, dependencies
- [screen-to-api-mapping.md](screen-to-api-mapping.md) — every design screen → API endpoints
- [../database/README.md](../database/README.md) — data model and invariants
- [../api/README.md](../api/README.md) — conventions, auth, permissions, catalogue
- [../deployment/README.md](../deployment/README.md) — production run-book
