# Rearranged Implementation Plan — Ember & Oak (Single Restaurant)

> **Historical plan (2026-12-17) — superseded in places.** Shipped reality:
> standalone **npm-only** backend (no pnpm/Turborepo/workspace, no frontend
> in this package), single restaurant, 93 models/47 enums, envelope
> `{success,data,requestId}` / `{success:false,statusCode,code,message,details?,requestId}`,
> Swagger at `/api/docs`, local-disk storage (S3 driver not wired). Current
> truth: [README](../../README.md), [../api/README.md](../api/README.md),
> [../IMPLEMENTATION-CHECKLIST.md](../IMPLEMENTATION-CHECKLIST.md),
> [../AUDIT-2026-12-18.md](../AUDIT-2026-12-18.md). Kept for design canon
> and decision history; do not follow its commands literally.

User scope correction Dec 17, 2026 21:50 Dhaka. This plan supersedes multi-tenant
parts of the MASTER ENGINEERING DIRECTIVE / blueprint PDF. Design spec remains the
feature contract; directive remains the engineering standard where not corrected here.

## Taken from the ChatGPT plan (kept)
Modular monolith (not microservices) · DB-level reservation double-booking protection
(PostgreSQL GiST exclusion constraint + advisory-lock allocation + concurrency tests) ·
immutable gift-card ledger with row locking · Stripe verified webhooks + idempotency,
never trust redirect · Argon2id + granular RBAC · integer cents · UTC storage +
America/New_York scheduling + DST tests · global error envelope + request IDs +
redacted structured logs · health live/ready · verified phase gates (real
test/typecheck/lint/build commands, exact results) · owner-only setup honesty ·
pnpm + Turborepo monorepo, independently deployable api/web · Swagger/OpenAPI ·
seed + Docker Compose + migrations committed · CSV formula-injection safety.

## Dropped / deferred (and why)
- **Multi-tenancy entirely**: no Tenant model, no tenant_id, no isolation machinery,
  no cross-tenant tests, no tenant admin. Single restaurant, single copy deployed
  first; owner may copy/convert later. Clean module boundaries + a Location model
  (one seeded location; design shows second-location-coming-soon) keep conversion feasible.
- **Redis / queue infra**: no demonstrated need at single-restaurant scale.
- **Async export infrastructure**: ExportJob record + bounded synchronous CSV/PDF
  generation is enough; no workers/object-storage pipeline required.
- **Required S3**: local-disk storage default behind an abstraction; S3-compatible optional via env.
- **MFA build-out**: deferred; auth design does not block adding it later.
- **Tenant admin UI, white-label machinery**: out of scope now.

## Design features the plan omitted — still built (finalized UI has them)
Online ordering/cart/checkout/promo stacking · loyalty points/tiers · private-dining &
catering enquiries + estimator · events/tickets · reviews moderation (never remove low
ratings) · gallery · careers/applications · FAQ · newsletter · story/team · owner ROI
calculator (no invented price) · admin orders pipeline · menu manager / 86 board.

## Revised phase order (directive 0–26, tenancy removed)
0 Inspection ✓ · 1 Architecture/plan ✓ (this doc) · 2 Monorepo/tooling · 3 Docker/PostgreSQL ·
4 Prisma schema + migrations (+ exclusion constraint) · 5 Seed · 6 NestJS foundation ·
7 Validation/errors/logging/security/health · 8 Auth + RBAC · 9 Location & staff (no tenant) ·
10 Restaurant config & hours · 11 Tables & availability · 12 Menu (+86) ·
13 Reservation engine + concurrency · 14 Waitlist & notifications · 15 Stripe ·
16 Gift cards · 17 Dashboard analytics · 18 Reports & exports (bounded sync) ·
19 Remaining modules (orders, loyalty, enquiries, events, reviews, gallery, careers,
FAQ, newsletter, story, ROI) · 20 Swagger/contract verification → restaurant-website-backend.zip ·
21 Frontend integration · 22 Frontend completeness · 23 Unit/integration/E2E (real PostgreSQL) ·
24 Security/performance hardening · 25 Deployment prep (Vercel + Railway/Neon, documented) ·
26 Docs + restaurant-platform.zip.

## Defaults (proceeding without further approval)
Any PostgreSQL via DATABASE_URL (Neon-compatible) · seed owner + demo customer ·
Stripe test/stub until keys (real webhook verification code) · email/SMS log/stub
default · local storage default · user only adds .env, installs packages, runs ·
Prisma engine mirror fallback documented.
