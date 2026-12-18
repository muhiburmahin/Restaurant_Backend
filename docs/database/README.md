# Database — Ember & Oak

PostgreSQL 16 + Prisma (`prisma/schema.prisma` in this package).
Current schema: **94 models, 47 enums**, migrations `0001_init` …
`0007_stripe_event_claim`. (The Phase-1 draft was 50 models/35 enums;
the build expanded it to the full entity set.) This document records the
invariants that must hold regardless of schema growth. Single restaurant — there is no
tenant layer (ADR-0002); `Location` owns hours, areas, reservations, orders,
events and suites, so a second location row ("coming soon") already works.

## Entity groups

| Area | Models |
|---|---|
| Identity & RBAC | User, CustomerProfile, RefreshToken, AuthSession, PasswordResetToken, EmailVerificationToken, StaffInvite, Invitation, StaffProfile, Role, Permission, UserRole, RolePermission, ConsentRecord |
| Restaurant core | RestaurantProfile, Location, LocationSettings, OpeningHour, SpecialDate, ServicePeriod, ReservationPolicy, CancellationPolicy, TaxConfiguration, FeeConfiguration, SiteSetting, ContentBlock |
| Menu & ordering | Menu, MenuSection, MenuCategory, MenuItem, MenuItemVariant, ModifierGroup, ModifierOption, MenuItemModifierGroup, DietaryTag, MenuItemDietaryTag, Allergen, MenuItemAllergen, MenuAvailabilitySchedule, PromoCode, Order, OrderItem, OrderItemModifier |
| Payments | Payment, PaymentAttempt, Refund, StripeEvent |
| Reservations | DiningArea, RestaurantTable, TableCombination, TableCombinationMember, Reservation, ReservationGuest, ReservationTable, ReservationStatusHistory, ReservationNote, WaitlistEntry, CodeVerificationAttempt |
| Private/catering | Suite, SetMenu, CateringPackage, EnquiryAddOn, Enquiry |
| Events | Event, EventTier, EventBooking |
| Gift & loyalty | GiftCardDesign, GiftCard, GiftCardTransaction, GiftCardRedemption, GiftCardDelivery, LoyaltyAccount, LoyaltyTransaction |
| Content & community | Review, GalleryItem, CareerRole, JobApplication, Faq, NewsletterSubscriber, TeamMember, TimelineItem, Supplier, PressItem, ContactMessage |
| Platform | NotificationTemplate, NotificationLog, UploadAsset, AuditLog, ChecklistItem, ExportJob, IdempotencyRecord, OutboxEvent, FeatureFlag |

## ERD (core relationships)

```mermaid
erDiagram
  Location ||--o{ OpeningHour : has
  Location ||--o{ SpecialDate : has
  Location ||--o{ DiningArea : has
  DiningArea ||--o{ RestaurantTable : has
  Location ||--o{ Reservation : takes
  Reservation ||--o{ ReservationTable : "table assignments"
  RestaurantTable ||--o{ ReservationTable : "blocked by"
  Location ||--o{ WaitlistEntry : queues
  Location ||--o{ Order : fulfils
  Location ||--o{ Event : hosts
  Location ||--o{ Suite : offers
  User ||--o| CustomerProfile : has
  User ||--o{ RefreshToken : owns
  User ||--o{ Reservation : "optional account"
  User ||--o{ Order : "optional account"
  User ||--o| LoyaltyAccount : has
  MenuCategory ||--o{ MenuItem : contains
  MenuItem ||--o{ ModifierGroup : offers
  ModifierGroup ||--o{ ModifierOption : contains
  Order ||--o{ OrderItem : contains
  MenuItem ||--o{ OrderItem : "snapshotted into"
  Order ||--o{ Payment : "paid by attempts"
  Reservation ||--o{ Payment : "deposit attempts"
  Event ||--o{ EventTier : has
  Event ||--o{ EventBooking : takes
  EventTier ||--o{ EventBooking : priced
  GiftCardDesign ||--o{ GiftCard : designs
  GiftCard ||--o{ GiftCardTransaction : "immutable ledger"
  LoyaltyAccount ||--o{ LoyaltyTransaction : "immutable ledger"
  Enquiry }o--o| Suite : "may reference"
  Enquiry }o--o| CateringPackage : "may reference"
```

Deliberately absent: a Cart table (frontend cart, server-priced at quote/
checkout) and a Slot table (slots computed from hours + policy + existing
reservations vs area capacity). No merch/shop tables (future footer slot only).

## Invariants

1. **Money = integer cents** (`priceCents`, `totalCents`, …). No `Float` money
   anywhere; totals reconcile to the cent.
2. **Tax rate = milli-percent** (`taxRateMilliPercent = 8875` ⇔ 8.875%),
   snapshotted onto each order/event booking. Commission-saved base excludes
   tax/tip/delivery/gift redemption; gift-card sale is a liability, revenue is
   recognised on redemption.
3. **Snapshots:** `OrderItem` stores name + unit price at order time; enquiry
   estimates store a JSON snapshot. Menu edits never rewrite history.
4. **Guest-first rows:** Order/Reservation/Enquiry/EventBooking carry
   `guestName + guestPhone` and optional `userId`.
5. **Unique reference codes** (EO-RES/EO-ORD/EO-PD/EO-CAT/EO-EVT/EO-RSVP/
   EO-APP/EO-MSG/EO-CORP/EO-GIFT + number), generated server-side with
   collision retry; unique constraint in DB.
6. **Soft delete** (`deletedAt`) on menu/content/customer-facing entities —
   archive, never erase history.
7. **Payments are attempts:** one `Payment` row per attempt (intent, deposit
   hold, refund). Card numbers are never stored — provider references only.
   Webhook handling is idempotent (unique provider event id).
8. **Consent split** (`consentSms` / `consentEmail`); notifications check
   consent and log `SKIPPED_NO_CONSENT` instead of sending.
9. **Settings as data:** `SiteSetting` key-value JSON with `isPublic` marking
   guest-safe keys; `ContentBlock` keyed by page+block with `isPlaceholder`
   for press/legal owner-supplied copy.
10. **Audit:** settings/review/order/staff changes write `AuditLog`
    (actor, action, before/after).

## Reservation concurrency (no double-booking)

Layers, in order:

1. **Availability computation** from `OpeningHour`/`SpecialDate` +
   `ServicePeriod` + `ReservationPolicy` (bookings open 30 days, online
   party max 8, deposit $25/guest for 6+ and Chef's Counter, free cancel
   24h) + existing blocking assignments.
2. **Row/advisory locking** inside the booking transaction, so capacity
   checks serialise.
3. **GiST exclusion constraint** as the hard guarantee — two blocking
   assignments for the same physical table can never overlap, even
   under races or direct SQL. It lives on `ReservationTable` (the
   assignment join row), not on `Reservation`, and ships in migration
   `0001_init`:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "ReservationTable"
  ADD CONSTRAINT "ReservationTable_no_overlapping_blocking"
  EXCLUDE USING gist (
    "tableId" WITH =,
    tstzrange("startAt" AT TIME ZONE 'UTC',
              "endAt"   AT TIME ZONE 'UTC', '[)') WITH &&
  )
  WHERE (blocking);
```

Half-open `[startAt, endAt)` means a 19:00–20:45 booking and a 20:45
booking on the same table do not conflict. Cancel/no-show/complete set
`blocking = false` in the same transaction. Proven on real PostgreSQL
16 by `scripts/verify-db.mjs` (racing overlapping inserts: exactly one
commits; adjacent and non-blocking rows succeed).

## Ledgers (gift cards & loyalty)

Balances are derived from **immutable transaction ledgers**, never edited in
place: every movement writes a `GiftCardTransaction` / `LoyaltyTransaction`
with `balanceAfter`, type, reason and actor. Redemption/adjustment runs in a
transaction that takes a row lock on the card/account
(`SELECT … FOR UPDATE` via Prisma `$queryRaw` or an atomic conditional
update), checks sufficient balance, then appends the ledger row — so
concurrent redemptions cannot double-spend. Gift cards never expire;
loyalty: earn 1 pt per $1, redeem 500 pts = $25, welcome 100 pts. Checkout
stacking order is fixed: **promo → gift card → points**.

## Time & timezone rules

- All instants (`startsAt`, `createdAt`, …) are `timestamptz`, stored in UTC.
- Opening hours, special dates, slot generation, "today" reports and quiet
  hours are interpreted in the restaurant zone stored on the location
  record (`America/New_York` for the seeded location; there is no
  `DEFAULT_TIMEZONE` env var), DST-aware — including spring-forward gaps
  and fall-back repeats; covered by tests.
- Date-only business values (event date, special date) stay date-typed and
  are never shifted by timezone conversion.

## Migrations & seed

- Migrations are generated by Prisma and committed; the exclusion constraint
  and any raw SQL ship as explicit hand-written migrations.
- Production applies `prisma migrate deploy` as the release step
  (see [../deployment/README.md](../deployment/README.md); never
  `migrate dev` / `db push` against production.
- Seed reproduces the canonical sample dataset and creates six accounts
  (owner, demo customer, manager, host, kitchen, staff). Passwords come
  from `SEED_*_PASSWORD` env vars or are generated and printed once —
  there are no known defaults. Production seeding is refused unless
  `SEED_ALLOW_PRODUCTION=true` and every seed password is set (12+
  chars). Seed is idempotent and non-destructive on re-run: admin-edited
  settings/prices/status/points and existing passwords/roles/suspensions
  are preserved.
- Indexes follow the admin query paths: orders by status+date, reservations
  by date+area+status, enquiries by type+status+date, reviews by
  status+date, waitlist by status+join time.

## Proposed migration `0008` — owner decision, NOT implemented

Nothing in this section exists in the schema or in any migration
yet. It is the running owner-decision list for a future additive
migration `0008`: the schema items flagged in audit rounds 18–19
(dispute-reversal support; P1 cascade / Payment target-integrity
findings — see `../AUDIT-2026-12-18.md`) plus the index proposals
below from the round-31C performance pass, the round-38B
cleanup pass, the round-39B stale-payment reconciliation
job, the round-40B notification-dedupe pass, the
round-41C birthday catch-up pass, the round-46C retention
pass and the round-55C performance/index re-audit. Do not present
any of it as implemented; migrations `0001`–`0007` are what
ships today.

### Index proposals (round 31C)

Each proposal follows a real query path found in the performance
pass (filter + sort columns, in that order):

| Proposed index | Query evidence |
|---|---|
| `WaitlistEntry [locationId, status, joinedAt]` | Waitlist admin list filters by location + status, ordered by join time (round 31C cut that list from ~60 to 3 queries; this index serves its filter/sort) |
| `Order [userId, placedAt]` | Customer-account order history: one user's orders, newest first |
| `Reservation [userId, startsAt]` | Customer-account reservation history: one user's bookings by start time |
| `JobApplication [roleId, status, createdAt]` | Careers admin: applications for one role, filtered by status, newest first |
| `UploadAsset [deletedAt, createdAt]` | Media library / cleanup scans split live vs soft-deleted assets by age |
| `Enquiry` GIN index on `addOnSlugs` | Enquiry filtering by chosen add-on slug (array containment, which a btree cannot serve) |
| `Review [status, deletedAt, isPinned, createdAt]` | Review moderation / public pinned-first listing filtered by status and soft-delete |
| `OutboxEvent [aggregateId, eventType, createdAt]` | Outbox lookups for one aggregate + event type in time order (delivery/dead-letter diagnostics) |
| `GiftCard [status, createdAt]` | Gift-card admin list filtered by status, newest first |

Weaker candidates were also noted in the same pass (lower
priority, same owner decision); they are not enumerated here
because the evidence for them was thinner — re-derive them from
query logs before adding any.

### Cleanup indexes (round 38B)

Round 38B bounded the expired-row cleanup (`cleanupExpired`):
each table drains in batches of 500 ids, at most 10 batches per
table per tick, stopping at the tick deadline, with per-table
failure isolation and the eligibility predicates unchanged. That
bounds rows locked/deleted per statement, **not scan cost** —
the predicates below still have no usable index and seq-scan
until migration `0008`. This is the exact unindexed list from
that pass (predicate → proposed index):

| Proposed index | Cleanup predicate |
|---|---|
| `PasswordResetToken [expiresAt]` | `expiresAt < now` |
| `EmailVerificationToken [expiresAt]` | `expiresAt < now` |
| `AuthSession [revokedAt]` and `AuthSession [expiresAt]` (two indexes) | `revokedAt < cutoff OR expiresAt < cutoff` — one index per `OR` branch; the existing `[userId, revokedAt]` cannot serve either |
| `RefreshToken [expiresAt]` | `expiresAt < now` — the existing `[userId, expiresAt]` does not help, `expiresAt` is not leading |
| `Invitation [status, expiresAt]` | `status = PENDING AND expiresAt < now` |
| `StaffInvite [expiresAt]` | `expiresAt < now AND acceptedAt IS NULL` — a partial index `WHERE "acceptedAt" IS NULL` is possible here (hand-written SQL in the migration; Prisma schema cannot express it) |
| `OutboxEvent [status, processedAt]` | `status = SENT AND processedAt < cutoff` (30-day retention) |

Already indexed, so no `0008` entry needed for them:
`IdempotencyRecord [expiresAt]`, `ExportJob [expiresAt]` and
`ExportJob [status, createdAt]`, `CodeVerificationAttempt
[resetAt]`.

### Reconciliation index + refund key column (round 39B)

Round 39B added the `payments.reconcile-stale` job: stale
(`updatedAt` older than 15 minutes) Stripe `Payment` rows in
`PENDING`/`UNPAID` and `PENDING` `Refund` rows are re-checked
against the provider in batches of 25 per lane. Two schema
items would close its remaining gaps:

| Proposed change | Why |
|---|---|
| `Payment [status, updatedAt]` index | The payment lane selects by `status IN (PENDING, UNPAID) AND updatedAt < staleBefore`, oldest first. The closest existing indexes are `[purpose, status]` and `[createdAt]`, so the lane scans the pending subset — acceptable at single-restaurant volume, but this index serves the predicate and sort directly. (Correction, round 55C: the refund lane selects/orders by `updatedAt`, not `createdAt`, so an existing `Refund [status, createdAt]` does not serve it — see the round-55C `Refund [status, updatedAt]` proposal below.) |
| `Refund.providerIdempotencyKey String?` column | Persist the exact idempotency key sent to the provider on each refund create attempt. Today only the client-scoped `Refund.idempotencyKey` is stored; a keyed refund's provider key may be a per-retry key (`<scopedKey>:retry:<priorUpdatedAt>`) that cannot be reconstructed from the row. A `PENDING` refund with no `providerRef` therefore cannot be safely replayed when keyed — replaying under the scoped key could issue a second refund — so round 39B replays only unkeyed refunds (key `refund:<refundId>`) younger than 12h and leaves keyed no-ref refunds alert-only (webhook or manual dashboard reconciliation). Storing the provider key would make replay safe for keyed refunds too, inside the provider's key-retention window. |

### Notification dedupe + claim columns (round 40B)

Round 40B closed the generic-notification redelivery duplicate
window without schema: the outbox event id is threaded to the
send path and a claim-before-send record is inserted under the
existing `IdempotencyRecord` unique `(scope, key)` (scope
`notifications.outbox`, one key per event + template + channel,
90-day TTL; stale in-progress claims are CAS-reclaimed). That
reuse is a stand-in. The first-class replacement, specified in
the code comment in
`src/modules/notifications/notifications-delivery.service.ts`,
is:

| Proposed change | Why |
|---|---|
| `NotificationLog.dedupeKey String?` column + partial unique index `NotificationLog_dedupeKey_key ON "NotificationLog" ("dedupeKey") WHERE "dedupeKey" IS NOT NULL` | Only outbox-originated rows carry a key; admin test-send/retry rows stay `NULL` and never collide. The handler can then insert the `QUEUED` log row **with** `dedupeKey` before the provider call (unique violation = already handled, return the existing row), claim-lease it like flush does, and CAS the final status — proof-of-intent and log become one row, with no TTL/purge horizon. Backfill: historical rows have no event id, leave `NULL`; optionally backfill from `IdempotencyRecord` (scope `notifications.outbox`, `resourceId` = log id, `dedupeKey` = key) in the same migration, then delete those records and the claim code. Retention: never purge a `dedupeKey` row before the outbox dead-letter retry window closes — align with the current 90-day TTL or keep tombstones. The key holds only an event id + template + channel (no PII), so privacy export/anonymize need no change beyond listing it. |
| `NotificationLog.claimedAt` + `NotificationLog.attempts` columns (same migration) | Retire the claim/retry markers currently encoded in the `error` column, and give the flush claim lease a real timestamp column instead of a marker. |

Even with these columns, a crash after provider accept but
before any completion write can still duplicate on reclaim —
closing that needs provider idempotency keys (SMTP has none),
so at-least-once remains the floor for email.

### Birthday expression index (round 41C)

Round 41C widened the birthday reward job from today only to
today plus the previous `BIRTHDAY_CATCH_UP_DAYS = 7` New York
celebration dates, so a member whose birthday fell during
downtime is still granted (reward year = the celebration
date's year; downtime beyond 7 days still loses the reward
deliberately). The match is month/day equality per window
date — `EXTRACT(MONTH FROM "birthday") = ? AND
EXTRACT(DAY FROM "birthday") = ?`, OR-ed across the 8 dates,
plus the Feb-29 clause when a non-leap Mar 1 is in the
window — against `CustomerProfile.birthday` (`DateTime?` in
`prisma/schema.prisma`, stored `TIMESTAMP(3)`). That model
has no birthday index today (only `[lifetimeSpendCents]` and
`[visitCount]`), so every tick seq-scans the profile table
for an 8-date rescan whose matches are almost all
already-rewarded no-ops. The proposed index matches the
query expression exactly (hand-written SQL in the migration;
Prisma schema cannot express it):

| Proposed index | Query evidence |
|---|---|
| `CREATE INDEX "CustomerProfile_birthday_month_day_idx" ON "CustomerProfile" ((EXTRACT(MONTH FROM "birthday")), (EXTRACT(DAY FROM "birthday"))) WHERE "birthday" IS NOT NULL` | Birthday job per-tick scan: 8 month/day equality pairs (today + 7 catch-up dates, round 41C) plus the Feb-29 pair; the partial predicate matches the query's `"birthday" IS NOT NULL` and keeps birthday-less profiles out of the index. `birthday` is `TIMESTAMP(3)` without timezone, so the `EXTRACT` expressions are immutable and indexable as written — no `AT TIME ZONE` conversion, and the index expression must stay byte-identical to the query's or PostgreSQL will not use it. |

### Retention indexes (round 46C)

Round 46C audited retention across all ~94 models and added
bounded 90-day retention for `NotificationLog` terminal rows,
expired/failed `ExportJob` rows with a null `fileUrl`, expired/
revoked `Invitation` rows and accepted-and-expired `StaffInvite`
rows. Those predicates still scan until migration `0008`
(`ExportJob` needs nothing new — `ExportJob [expiresAt]` and
`ExportJob [status, createdAt]` already exist, see round 38B
above; `StaffInvite [expiresAt]` is likewise already proposed
in the round-38B cleanup table and serves the accepted-expired
predicate too, so it is not duplicated here):

| Proposed index | Retention predicate |
|---|---|
| `NotificationLog [status, createdAt]` | Terminal-status rows older than the 90-day retention cutoff (`FAILED` rows are excluded — flagged for the owner, not deleted) |
| `Invitation [status, updatedAt]` | `EXPIRED`/`REVOKED` rows whose last update is older than the 90-day retention cutoff (the round-38B `Invitation [status, expiresAt]` proposal serves the pending-expiry cleanup, not this one) |

### Performance/index re-audit proposals (round 55C)

Round 55C re-audited query paths (fixing the careers purge
reference race-guard N+1 and the birthday steady-state N+1,
and narrowing selects) and left the index proposals below as
code comments referencing this proposed migration `0008`.
None of them is implemented; each still needs the owner
decision. Where a proposal refines an earlier one above,
decide on one shape rather than adding both:

| Proposed index | Query evidence |
|---|---|
| `JobApplication [resumeUrl]` (partial) | Careers purge reference race-guard: one `resumeUrl IN` lookup per page checks whether an upload is still referenced by an application |
| `UploadAsset [deletedAt, id]` | Soft-deleted asset purge scans in id order — refines the round-31C `UploadAsset [deletedAt, createdAt]` proposal |
| `UploadAsset [publicId]` | Media lookup / reference checks by public id |
| `UploadAsset [credit, createdAt, id]` | Credit-attributed asset listing in creation order |
| `LoyaltyTransaction [accountId, type, reason]` | Loyalty earn derivation / already-rewarded checks per account, type and reason |
| `NotificationLog [status, createdAt, id]` | Flush/retention scans by status in creation order — refines the round-46C `NotificationLog [status, createdAt]` proposal with the id tiebreak |
| `NotificationLog [templateKey, relatedId, status]` | Per-template, per-aggregate notification dedupe/status lookups |
| `Refund [status, updatedAt]` | **New, and a correction:** the refund reconcile lane selects/orders `PENDING` refunds by `updatedAt`; the earlier note treating `Refund [status, createdAt]` as serving that lane was wrong (see the round-39B table above) |
| `Order [status, refundStatus, cancelledAt, id]` | Cancelled-order refund sweep by status/refund status in cancellation order |
| `OutboxEvent [aggregateId, eventType, status]` | Per-aggregate, per-event-type delivery state lookups — refines the round-31C `OutboxEvent [aggregateId, eventType, createdAt]` proposal |
| `OutboxEvent [status, updatedAt]`, or partial index `WHERE status = 'PROCESSING'` | Stale-claim / processing-lane scans by status and last update (the partial form is hand-written SQL; Prisma schema cannot express it) |

**Single-tenant cardinality caveat:** this is one restaurant
(ADR-0002), so several of these tables start small and some
columns are near-constant (e.g. `locationId` with one seeded
location). PostgreSQL may legitimately ignore an index until a
table grows, and every index costs write time and disk. Decide
per index when real row counts / `EXPLAIN` output justify it —
the list is a menu for migration `0008`, not a commitment to add
all of them.
