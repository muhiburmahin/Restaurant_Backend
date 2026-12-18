# Implementation Checklist — Ember & Oak Restaurant Platform

> **Current status (2026-12-18, after audit rounds 1–2):** the standalone
> backend (canonical phases 1–14) is built and verified — 284/284 unit
> tests (28 suites), typecheck/lint/build clean, migrations + seed +
> double-booking exclusion constraint proven on real PostgreSQL 16
> (`scripts/verify-db.mjs` PASS), e2e 4/4 on real PG16. See
> [AUDIT-2026-12-18.md](AUDIT-2026-12-18.md) for findings, fixes and
> remaining gaps (S3 driver/Sentry/MFA/captcha are hooks only; live
> Stripe/SMTP/Twilio credentials and press/legal copy are owner-supplied).
> Frontend (canonical phases 15–19) is **not started** — backend-only
> scope correction below. Tooling is **npm only** (no pnpm/Turborepo),
> single restaurant (no multi-tenancy). The phase list below is the
> original directive numbering kept for history; its checkboxes were
> not maintained after the scope corrections and do not reflect the
> shipped backend state described above.

Directive phases 0–26 (PDF blueprint phases 0–14 map onto these gates).
Status legend: [x] verified complete · [~] in progress · [ ] not started.
Never mark [x] without executed test/build evidence recorded in PHASE-LOG.md.

- [x] Phase 0 Repository & design inspection (spec 42 frames, HANDOVER, production handover, assets, blueprint PDF, Phase-1 analysis)
- [x] Phase 1 Architecture documentation & implementation plan (docs/architecture/phase1-analysis-and-build-plan.md; directive/PDF/design reconciliation below)
- [~] Phase 2 Monorepo & tooling foundation (pnpm workspace + Turborepo) — SUPERSEDED: standalone npm-only backend, see scope corrections below
- [~] Phase 3 Docker & PostgreSQL setup (compose; VM has no Docker — embedded/local PG for tests, documented)
- [~] Phase 4 Prisma schema & migrations (expand Phase-1 50-model schema to directive entities; GiST exclusion constraint SQL)
- [ ] Phase 5 Seed data (canonical Sample dataset, owner + demo customer)
- [ ] Phase 6 NestJS application foundation
- [ ] Phase 7 Global validation, errors, logging, security, health
- [ ] Phase 8 Authentication & authorization (Argon2id, RBAC granular permissions, refresh rotation, MFA optional-ready)
- [ ] Phase 9 Tenant, location & staff management (tenant-ready, single-tenant first)
- [ ] Phase 10 Restaurant configuration & operating hours (America/New_York, DST)
- [ ] Phase 11 Dining tables & availability
- [ ] Phase 12 Menu management (+ 86 board)
- [ ] Phase 13 Reservation engine & concurrency protection (exclusion constraint + advisory lock + tests)
- [ ] Phase 14 Waitlist & notifications
- [ ] Phase 15 Stripe integration (test/stub default, verified webhooks, idempotency)
- [ ] Phase 16 Gift-card system (immutable ledger, row locking)
- [ ] Phase 17 Dashboard analytics
- [ ] Phase 18 Reporting & export jobs (CSV/PDF, formula-injection safe, bounded)
- [ ] Phase 19 Remaining admin modules (orders pipeline, loyalty, enquiries/estimator, events, reviews, gallery, careers, FAQ, newsletter, story/team, ROI)
- [ ] Phase 20 Swagger & API contract verification → package restaurant-website-backend.zip
- [ ] Phase 21 Next.js frontend integration (finalized design exactly)
- [ ] Phase 22 Complete frontend functionality (no dead buttons, no mock data)
- [ ] Phase 23 Unit, integration & E2E testing (real PostgreSQL)
- [ ] Phase 24 Security & performance hardening
- [ ] Phase 25 Production deployment preparation (Vercel + Railway/Neon documented)
- [ ] Phase 26 Final documentation & ZIP packaging (restaurant-platform.zip)

## Reconciliation decisions (design = feature contract, directive = engineering standard)
- Design features omitted by directive/PDF module lists ARE in scope: online ordering/cart/checkout/promo,
  loyalty, private-dining/catering enquiries + estimator, events/tickets, reviews moderation, gallery,
  careers/applications, FAQ, newsletter, story/team, owner ROI calculator, menu manager/86 board, orders pipeline.
- Adopted: modular monolith; GiST exclusion constraint; immutable gift-card ledger + row locks; verified Stripe
  webhooks + idempotency; Argon2id; granular RBAC; tenant-scoped queries; integer cents; UTC + America/New_York
  + DST tests; error envelope + request IDs + redacted logs; health live/ready; verified phase gates.
- Scaled sensibly: tenant-ready schema, single-tenant first, no tenant admin UI beyond need; no Redis/Kafka/K8s;
  ExportJob record + bounded generation; storage abstraction local default, S3-compatible optional; MFA
  optional-ready not blocking; README dead-simple (user only adds .env, installs, runs); Prisma engine mirror
  fallback documented (PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma).
- Defaults: any PostgreSQL via DATABASE_URL (Neon-compatible), seed owner + demo customer, Stripe test/stub
  until keys, email/SMS log/stub default, local-disk storage default. No invented credentials.

## Scope correction (Dec 17 21:50 Dhaka) — SINGLE RESTAURANT, NO MULTI-TENANT
- No Tenant model, no tenant_id columns, no tenant isolation machinery, no cross-tenant tests, no tenant admin.
  One copy deployed first; user may copy/convert to multi-tenant later himself. Keep module boundaries clean
  and Location model (one seeded location; design has second-location-coming-soon readiness) so conversion stays feasible.
- Dropped/deferred: Redis/queue infra, async export infrastructure (ExportJob record + bounded synchronous
  generation only), required S3 (local storage default), MFA build-out.
- Kept from ChatGPT plan: modular monolith, DB-level reservation double-booking protection, immutable gift-card
  ledger, Stripe verified webhooks + idempotency, Argon2id + granular RBAC, integer cents, UTC +
  America/New_York + DST, error envelope/request IDs/redacted logs, health endpoints, verified phase gates.
- Design features plan omitted still built: ordering/cart/checkout/promo, loyalty, private-dining/catering
  enquiries + estimator, events, gallery, careers, FAQ, newsletter, story/team, owner ROI, orders pipeline,
  menu manager/86 board, reviews moderation.
- Revised phase order unchanged (directive 0–26) minus tenancy work in Phase 9 (location/staff only).
- Frontend rule (Dec 17 21:51): frontend must match finalized Ember & Oak UI design exactly and be that good.
  Additions only where genuinely needed and beneficial, causing no problem — no redesign, no noise.
  Any such addition + its benefit must be noted in docs/report.

## Canonical plan alignment
Canonical plan: docs/architecture/CANONICAL-PLAN.md (ember-and-oak-rearranged-plan-2026-12-17.md, shown to user).
Phase numbering follows it: backend 1–14, frontend 15–19, final 20–21. Earlier directive 0–26 list above maps
onto these gates. Frontend page construction runs against the defined API contract in parallel for speed, but
frontend integration/polish/acceptance (15–19) completes only after backend verification (14).

## Scope correction (Dec 17 21:54) — BACKEND ONLY NOW
User asked for backend only. Deliver complete verified backend as restaurant-website-backend.zip
(goal files/), then STOP and report. Frontend not built now; planned later by user.
Structure decision: zip contains a clean standalone NestJS backend (apps/api contents at zip root
folder "restaurant website backend"), no workspace/frontend dependency — simplest for user:
extract → .env → install → migrate → seed → start → Swagger. Monorepo scaffolding remains in
build dir only insofar as it serves the API. Canonical phases 1–14 only.
- Tooling correction (Dec 17 21:55): npm ONLY, no pnpm/Turborepo/pnpm-lock. Standalone NestJS backend,
  package-lock.json, Windows-friendly scripts (no bash-only commands; no cross-env needed), README for Windows
  (npm install; copy .env.example .env; npx prisma generate/migrate/seed; npm run start:dev).
- Quality bar: FAANG/Google-level backend; error handling A-to-Z nothing missing (global filter, envelope,
  validation/auth/authz/DB/unique/not-found/payment/third-party/rate-limit/unexpected, exact field-level
  messages, request IDs, redacted structured logs, no swallowed exceptions, no stack/secret leaks).
