# Ember & Oak — Rearranged Implementation Plan (Single Restaurant)

> **Historical plan (2026-12-17) — superseded in places.** Shipped reality:
> standalone **npm-only** backend (no pnpm/Turborepo/workspace, no frontend
> in this package), single restaurant, 93 models/47 enums, envelope
> `{success,data,requestId}` / `{success:false,statusCode,code,message,details?,requestId}`,
> Swagger at `/api/docs`, local-disk storage (S3 driver not wired). Current
> truth: [README](../../README.md), [../api/README.md](../api/README.md),
> [../IMPLEMENTATION-CHECKLIST.md](../IMPLEMENTATION-CHECKLIST.md),
> [../AUDIT-2026-12-18.md](../AUDIT-2026-12-18.md). Kept for design canon
> and decision history; do not follow its commands literally.

Date: 2026-12-17 (Asia/Dhaka)
Basis: finalized UI design (42-frame board + spec) as feature contract; Master Engineering Directive + architecture blueprint PDF as engineering standard, with user scope corrections.

## Scope decisions
- Single restaurant, single copy. NO multi-tenant now (no Tenant model, no tenant_id, no tenant isolation). User deploys this copy first; may copy/convert to multi-tenant later. Clean module boundaries so conversion stays feasible.
- Location model kept (design has multi-location readiness), one seeded location.
- No Redis/Kafka/Kubernetes, no async export infrastructure (ExportJob record + bounded generation), local storage default (S3-compatible abstraction optional), no MFA build-out now.
- Adopted from plan: modular monolith, DB-level reservation double-booking protection (GiST exclusion constraint via SQL migration + concurrency tests), immutable gift-card ledger, Stripe verified webhooks + idempotency, Argon2id + granular RBAC, integer cents, UTC + America/New_York + DST tests, error envelope/request IDs/redacted logs, health live/ready, verified phase gates.
- Design features the ChatGPT plan omitted are IN scope: online ordering/cart/checkout/promo, loyalty, private dining/catering enquiries + estimator, events, gallery, careers, FAQ, newsletter, story/team, owner ROI, orders pipeline, menu manager/86 board.
- Backend first, fully verified, then frontend. Frontend matches finalized UI exactly; additions only if genuinely needed/beneficial, no redesign, no noise.
- User only adds .env values, installs packages, runs documented commands. No invented credentials/prices/testimonials/legal copy.

## Phases
0. Design inspection & feature inventory — DONE (analysis + validated Prisma schema draft, 50 models/35 enums)
1. Rearranged plan + architecture docs (this plan, screen-to-API map, ERD, module diagram)
2. Monorepo foundation: pnpm workspace + Turborepo, strict TS, lint/format, Docker Compose PostgreSQL, CI checks
3. Prisma schema final (single-tenant), migrations incl. exclusion constraint SQL, seed (canonical Sample data, owner + demo customer)
4. NestJS foundation: config/env validation, Prisma lifecycle, global validation, error envelope, logging/request IDs, Helmet/CORS/rate limit, health, Swagger, /api/v1
5. Auth & authorization: Argon2id, register/login/logout, refresh rotation, password reset, email verification, RBAC granular permissions, users/staff/customers, audit log
6. Restaurant configuration: profile/settings, location, hours/special dates, dining areas/tables/combinations, policies, tax/fees
7. Menu & public content: categories/items/variants/modifiers/allergens/dietary/availability, promotions, media/uploads
8. Reservation engine: availability, table assignment, concurrency protection, modify/cancel, no-show, waitlist, reminders
9. Ordering & payments: cart quote/checkout, promo/gift/points stacking, order pipeline, Stripe Payment Intents/Checkout, verified idempotent webhooks, refunds
10. Gift cards & loyalty: catalog/purchase after verified payment, immutable ledger, partial/multiple redemption, corporate, points earn/redeem/tiers
11. Remaining modules: private dining/catering enquiries + estimator, events/tickets, reviews/moderation, gallery, careers/applications, FAQ, newsletter, story/team, contact, owner ROI
12. Notifications: email/SMS provider abstraction (stub default), templates, consent, delivery log
13. Dashboard, reports, exports: KPIs with documented definitions, date filters, CSV/PDF, audit
14. Backend verification: unit/integration/e2e/concurrency/security tests on real PostgreSQL, lint/typecheck/build, Swagger check, README, backend zip "restaurant website backend"
15. Frontend foundation: Next.js App Router, design tokens (Charcoal #14100B, Warm Gold #C9A24B, Cream #F5EEDD, Playfair Display + Inter), accessible components
16. Public pages per design: Home, Menu, Story, Gallery, Private Dining, Catering, Events, Gift Cards, Visit/Contact, FAQ, Careers, Press, Loyalty, legal placeholders
17. Transaction flows: reservations/waitlist, ordering/checkout, gift purchase/balance, account, login/register
18. Admin panel per design: dashboard, reservations, orders, menu manager, customers, enquiries, reviews, reports, settings, staff/roles
19. Frontend polish: loading/empty/error/success states, responsive, accessibility, no dead buttons, no mock data
20. Full verification: e2e journeys, security, performance, fresh-install check
21. Deployment prep + final docs + complete project zip (Vercel web, Railway-compatible API, managed PostgreSQL, Cloudflare DNS; owner-only credentials listed)

## Time estimate (agent continuous work, estimate not promise)
- Backend (phases 1–14): ~8–16 hours (core runnable backend ~4–8h; testing/concurrency/reports/docs/zip the rest)
- Frontend (phases 15–19): ~6–12 hours
- Final verification/docs/zip (phases 20–21): ~2–4 hours
- Total: ~16–32 hours of continuous work; elapsed time longer if blockers (DB test environment, package/engine downloads) or interruptions occur. Milestone updates after each phase group; blockers reported immediately with evidence.
