# Module Map — Ember & Oak API (NestJS modular monolith)

One deployable, npm only. Modules are wired in `src/app.module.ts`;
controllers call their module service, services use Prisma. Pure
money/policy logic lives beside its module (e.g. `orders/pricing.ts`,
`promotions/promo-validation.ts`, `gift-cards/gift-card-money.ts`) with
unit tests. Cross-module effects that must be atomic (order + payment +
gift/loyalty redemption; reservation + deposit) run in one Prisma
transaction in the owning service; deferred effects go through the
transactional outbox (`src/common/outbox`).

## Platform / cross-cutting (`src/common`, `src/config`, `src/database`, `src/integrations`)

| Area | Responsibility |
|---|---|
| `config` | Zod env validation, fail-fast with exact field-level messages; typed config |
| `database` | Global `PrismaService` |
| `common` | Success envelope + exception filter (stable error codes), request IDs, pagination/list-query DTOs, auth + permissions guards (deny-by-default route classification), idempotency interceptor, outbox, in-process jobs (advisory-locked), observability/metrics, JSON logging with redaction, security helpers (upload sniffing, gift-card HMAC), state machine + optimistic-version helpers |
| `integrations` | Stripe (stub without keys), SMTP email (log-only without `SMTP_HOST`), Twilio SMS (log-only without keys), storage (local disk; S3 hook unwired, fails loudly) |

Global pipeline order: rate limit → authenticate → authorise
(`src/app.module.ts`).

## Feature modules (`src/modules`)

| Module | Responsibility |
|---|---|
| `health` | `GET /health/live`, `GET /health/ready` (DB ping, 503 when down) |
| `auth` | Register (welcome 100 pts), login + lockout, refresh rotation/reuse revocation, logout, forgot/reset, verify email, change password, `/auth/me`; Argon2id; permission catalogue + role map (`permissions.ts`) |
| `restaurant-config` | Profile, locations + settings, hours/special dates/service periods, reservation/cancellation policies, tax/fees, dining areas/tables/combinations, walk-in wait, site settings, public restaurant payload + open-status |
| `menu` | Public menu; admin menus/sections/categories/items/variants/modifier groups+options/allergens/dietary tags/availability schedules, 86 board, reorder |
| `promotions` | Public promo validation (exact rejection reasons) + admin CRUD |
| `orders` | Quote (server totals), guest/account checkout, tracking/reorder/cancel by code+phone, payment intent; admin pipeline + cancel |
| `payments` | Stripe PaymentIntents + signature-verified webhooks + idempotency; stub mode without keys (hard-disabled in production); refunds; deposit holds. Card data never stored |
| `reservations` | Availability from hours+policy+capacity, booking/modify/cancel with policy maths, deposit rules, code+phone lookup, resume-payment; admin confirm/seat/complete/cancel/no-show, phone bookings. Concurrency: GiST exclusion constraint + locking |
| `waitlist` | Join, code+phone lookup, claim hold (+extension), leave; admin notify/seat/remove/expire |
| `enquiries` | Private-dining suites/set menus, catering packages, estimator, unified inbox (quote/assign/status, SLA config) |
| `events` | Public events/tiers, ticket booking with pending-payment holds, free RSVP, stub confirmation (non-production only); admin CRUD + bookings/check-in |
| `gift-cards` | Catalog/options, purchase (liability until redemption), balance check, corporate orders/enquiries; admin issue/adjust/disable/resend; HMAC-hashed codes, immutable ledger + row locking |
| `loyalty` | Account balance/transactions/redeem-quote; admin config/members/adjust with reason |
| `customers` | Admin customers (segments, data export, anonymize/delete), account preferences |
| `dashboard` | Admin summary (financials permission-gated), opening/closing checklist, ROI calculator (public + admin) |
| `reports` | Admin revenue/reservations/gift-cards/payments/customers reports |
| `exports` | `ExportJob` record + bounded synchronous CSV/PDF generation, formula-injection safe, per-type permissions, expiry (ADR-0003) |
| `reviews` | Published list + stats, submit (verified = completed reservation), moderation with required reason, owner reply, pin (max 3), low-star recovery |
| `public-content` | Public content blocks/gallery/FAQ/story/press, contact messages, newsletter double opt-in; admin CRUD for content/gallery/FAQ/team/timeline/suppliers/press, newsletter list/export, contact inbox |
| `careers` | Public roles, resume upload + application; admin roles/applications pipeline + private resume download |
| `media` | Admin upload/list/delete (magic-byte type checks, size cap), public file serving |
| `notifications` | Templates CRUD, consent + quiet-hours checks, email/SMS senders (stub/log default), log list, staff-only test send |
| `audit-logs` | Admin audit-log list/detail; shared validation/reference-code helpers used across modules |

## Dependency direction

```
controllers -> module services -> prisma
                    |
                    +-> pure domain helpers (unit-tested)
                    +-> common (outbox/jobs/idempotency) + integrations
```

No module imports another module's controller.
