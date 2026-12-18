# Ember & Oak — Backend Analysis & Step-by-Step Build Plan

> **Historical plan (2026-12-17) — superseded in places.** Shipped reality:
> standalone **npm-only** backend (no pnpm/Turborepo/workspace, no frontend
> in this package), single restaurant, 93 models/47 enums, envelope
> `{success,data,requestId}` / `{success:false,statusCode,code,message,details?,requestId}`,
> Swagger at `/api/docs`, local-disk storage (S3 driver not wired). Current
> truth: [README](../../README.md), [../api/README.md](../api/README.md),
> [../IMPLEMENTATION-CHECKLIST.md](../IMPLEMENTATION-CHECKLIST.md),
> [../AUDIT-2026-12-18.md](../AUDIT-2026-12-18.md). Kept for design canon
> and decision history; do not follow its commands literally.

**Phase 1 only (17 Dec 2026): analysis first, Prisma schema first, build order second.
No NestJS module code yet. No zip yet. Waiting for approval of this plan.**

Source documents analysed:
- `ember-and-oak-figma-design-spec-2026-12-17.md` (42 frames, 27 screen groups, 37 named modules)
- `ember-and-oak-HANDOVER-2026-12-17.md`
- `ember-and-oak-production-handover/` (START-HERE, tokens, screens README, component states, assets, page-by-page handoff spec)
- Developer rule: backend first with **NestJS (N-E-S-T)**, proper architecture/system design,
  everything the restaurant UI needs A-to-Z; user only adds `.env`, installs packages, runs it.
  Final deliverable later: one zip named **"restaurant website backend"**.

Canonical sample dataset that the backend/seed must match:
walk-in wait **25 min**, covers 32 booked / 2 seated / 28 to arrive, waitlist 4 parties (guest #4),
enquiries 3 (2 overdue), loyalty balance **717 pts**, **Monday closed**,
areas Dining Room / Bar / Patio / Chef's Counter,
deposit **$25/guest for parties 6+ and Chef's Counter, free cancel 24h, no-show forfeits**,
bookings open **30 days**, online party max **8** (>8 → Private/Enquiries),
gift cards **never expire**, reviews **4.7 from 128 published**,
direct orders today sample 14 / $612.40, commission-saved net of card fees,
base excludes tax/tip/delivery/gift redemption, gift sale = liability, revenue on redemption,
tax sample **8.875%**, tip options 15/18/20/custom/none (**none pre-selected**),
loyalty **1 pt per $1, 500 pts = $25, welcome 100 pts**,
reference codes EO-RES / EO-ORD / EO-PD / EO-CAT / EO-EVT / EO-RSVP / EO-APP / EO-MSG / EO-CORP / EO-GIFT.
Press quotes/awards and final Privacy/Terms copy are **owner-supplied placeholders — never invented**.

---

## 1. Analysis: what the backend must support

### 1.1 User roles (deny-by-default RBAC)
| Role | Can do |
|---|---|
| OWNER | Everything: settings, staff/roles, reports, data export, danger zone |
| ADMIN | Everything except owner-only danger zone (kept for future) |
| MANAGER | Operations, enquiries, reviews moderate/reply, reports, menu |
| HOST | Reservations, waitlist, pickup handoff, customers view, reviews view-only |
| KITCHEN | Orders queue, 86 board (sold-out toggle) only |
| STAFF | Limited read (future-proof) |
| CUSTOMER | Own account: bookings, orders, rewards, preferences, profile |
| Guest (no account) | Browse, reserve, order, gift card, enquire, waitlist, apply — name + phone enough |

### 1.2 Guest/public flows (from the 27 screen groups)
1. **Home** — live status (open now, kitchen until, walk-in wait), quick-reservation availability,
   signature dishes, pinned reviews + average, gallery strip, hours/location, newsletter signup.
2. **Menu** — categories with dish counts, dietary multi-filter, allergen-exclude filter, search,
   dish quick view (ingredients, allergens, spice, modifiers), sold-out state, tasting block.
3. **Ordering/Checkout** — cart totals computed by server (never trust client prices), promo code,
   pickup/delivery toggle (fee, minimum, radius/ETA, free-delivery threshold), time slots,
   guest checkout name+phone (email optional), tip (none pre-selected), gift-card redeem,
   loyalty points redeem, stacking rule **promo → gift card → points**, payment (Stripe or stub),
   confirmation code + tracking timeline + reorder.
4. **Reservations** — area/guests/date → time slots (available/full) → guest details + policy/deposit →
   confirmation code, add-to-calendar data, modify/cancel with policy maths, reminder notifications.
   Full slot → waitlist offer. Party >8 → private enquiry route.
5. **Waitlist** — join (name, phone, party, window, area, SMS consent), live position + quoted wait range,
   table-ready claim with 10-minute hold (+5 extension), leave / running-late.
6. **Private Dining** — suites (capacity, hours, minimum spend, room fee), set menus, live estimator
   (per-person × guests + room fee, capacity error, minimum-spend shortfall, deposit %), enquiry form.
7. **Catering** — service-style toggle, packages, estimator (per-person × guests + service fee), enquiry.
8. **Events** — filter by category, honest seats-left (capacity − confirmed), tiers, ticket booking
   (quantity cannot exceed seats left), free RSVP variant, sold-out waitlist, past events.
9. **Gift Cards** — amount chips + custom ($10–$1,000), design choice, recipient/message,
   delivery now/scheduled/print, corporate bulk enquiry, balance check with history.
10. **Story/Gallery/Visit/Loyalty/Careers/Press/FAQ/Newsletter/404/Privacy/Terms/Owner ROI** —
    CMS content, gallery filters, hours (venue vs kitchen), parking/transit/accessibility,
    loyalty rules + balance, open roles with pay ranges + apply form + talent list,
    press placeholders, FAQ search, newsletter consent/unsubscribe, ROI calculator maths
    (owner inputs, blank website-cost field — no invented MRM price, honest $0 state).
11. **Account** — register (welcome 100 pts), login, forgot/reset password, upcoming/past bookings
    (modify/cancel), orders + reorder (sold-out check), points ledger, preferences
    (dietary/allergy/seating/occasion dates/consent toggles), profile, change password, delete account.

### 1.3 Admin functions
- **Dashboard** — today stats that reconcile with panels, needs-attention alerts, covers by hour,
  revenue by channel, commission-saved today, live panels (next reservations, orders, waitlist),
  owner on/off controls with guest preview, opening/closing checklist, walk-in wait stepper (single source).
- **Reservations** — counted filters, search, Confirm/Seat/Complete/Cancel/No-show (deposit maths),
  waitlist queue Notify (10-min hold), phone booking creation.
- **Orders** — pipeline filters with counts, pause ordering, late-order alert + delay SMS,
  Accept with prep-time → Preparing → Ready → Collected / Out for delivery → Delivered,
  reject/cancel with required reason + refund state, driver assign, pickup code, kitchen ticket data.
- **Menu Manager** — counted stats matching public menu, inline price edit (exact validation),
  Live/Sold-out/Hide, 86 board, add/edit dish (photo, allergens, dietary, schedule, prep time),
  bulk price % / sold-out / hide, duplicate, archive-not-erase.
- **Customers** — segments with counts, search/sort, detail timeline, loyalty ledger,
  points adjust (reason required), tags, consent toggles, duplicate-phone warning,
  consent-only CSV export (owner owns the data).
- **Enquiries Inbox** — Private/Catering/Events/Corporate/Media/Contact in one inbox,
  pipeline New → Contacted → Quoted → Booked/Lost, 4h SLA overdue badge, quote builder
  (same maths as guest estimator), reply templates, assign staff, lost reason.
- **Reviews** — ethics rule (never remove a low rating), distribution that reconciles,
  approve/reject with required reason (spam/abuse/private-data/duplicate only),
  reply composer, pin max 3 to Home, low-star recovery task, ask-for-reviews settings.
- **Reports** — Today/7/30/90/Custom date filters (exact validation), commission-saved hero stat
  with printed formula, revenue by channel, covers by daypart, no-show rate, repeat-guest %,
  gift sold vs redeemed, top dishes, previous-period delta, CSV export (PDF if feasible).
- **Settings** — restaurant & hours (Mon closed, special dates), reservations policy with guest preview,
  ordering & payments (toggles, delivery fee/minimum/radius, tax, tip options, commission-rate assumption),
  notifications matrix/templates/quiet hours, staff & roles deny-by-default matrix + invites,
  locations (multi-location ready), data export, audit log, danger zone.

### 1.4 Everything dynamic / admin-manageable (nothing hardcoded)
Restaurant identity, announcement strip, walk-in wait, hours + special dates, reservation policy,
ordering toggles/fees/tax/tip/commission assumption, menu categories/dishes/prices/availability,
promo codes, areas/tables, suites/set menus/catering packages/add-ons, events/tiers,
gift-card designs + amount options, loyalty rules/tiers, reviews + pinning, gallery,
career roles, FAQs, story/team/timeline/suppliers, press items, legal pages,
notification templates, staff roles, locations, checklist items.
Only true constants in code: reference-code prefixes, stacking rule order, RBAC permission map,
validation rules, money maths formulas.

---

## 2. Prisma schema design (`prisma/schema.prisma`) — DONE in Phase 1

**50 models, 35 enums. Validated: `prisma validate` → "The schema is valid"**
(Prisma 6.19 CLI; engine download needed the npmmirror mirror in this VM — see §7 note).

### 2.1 Model map
| Area | Models |
|---|---|
| Identity | User, CustomerProfile, RefreshToken, PasswordResetToken, StaffInvite |
| Restaurant core | Location, OpeningHour, SpecialDate, SiteSetting, ContentBlock |
| Menu & ordering | MenuCategory, MenuItem, ModifierGroup, ModifierOption, PromoCode, Order, OrderItem, Payment |
| Reservations | DiningArea, RestaurantTable, Reservation, WaitlistEntry |
| Private/catering | Suite, SetMenu, CateringPackage, EnquiryAddOn, Enquiry |
| Events | Event, EventTier, EventBooking |
| Gift & loyalty | GiftCardDesign, GiftCard, GiftCardTransaction, LoyaltyAccount, LoyaltyTransaction |
| Content & community | Review, GalleryItem, CareerRole, JobApplication, Faq, NewsletterSubscriber, TeamMember, TimelineItem, Supplier, PressItem |
| Platform | NotificationTemplate, NotificationLog, UploadAsset, AuditLog, ChecklistItem |

### 2.2 Key design decisions and why
1. **Money = integer cents** (`priceCents`, `totalCents`, …). No Float money anywhere,
   so totals reconcile to the cent exactly like the design's sample maths.
2. **Tax rate as milli-percent** (`taxRateMilliPercent = 8875` = 8.875%) — basis points
   cannot represent 8.875% exactly; milli-percent can. Snapshotted onto each order/event booking.
3. **Guest-first rows**: Order/Reservation/Enquiry/EventBooking carry `guestName + guestPhone`
   and optional `userId`. Account is optional, exactly as designed.
4. **Server-side price snapshots**: OrderItem stores name + unit price at order time;
   menu can change later without rewriting history. Same for enquiry estimate JSON snapshot.
5. **Ledgers, not just balances**: GiftCardTransaction and LoyaltyTransaction record every
   movement with `balanceAfter`, so balances always reconcile and admin can audit.
6. **Settings as key-value JSON** (`SiteSetting`): policy/config the owner edits
   (reservation policy, ordering config, loyalty rules, notification matrix…)
   without a migration every time a value changes. `isPublic` marks guest-safe keys.
7. **CMS as ContentBlock** keyed by page+block, with `isPlaceholder` for press/legal —
   owner-supplied copy slots, never invented content.
8. **Soft delete (`deletedAt`)** on menu/content/customer-facing entities:
   archive-not-erase (order history keeps its dish reference), per Menu Manager spec.
9. **Unique reference codes** on every guest-facing record (EO-RES-#### etc.),
   generated server-side with collision retry.
10. **Indexes** on the exact admin query paths: orders by status+date, reservations by
    date+area+status, enquiries by type+status+date, reviews by status+date, waitlist by status+join time.
11. **Payment table separate from orders**: one row per attempt (Stripe intent, deposit hold,
    refund). Card numbers are never stored — only provider references.
12. **Consent split** (`consentSms` / `consentEmail`) on CustomerProfile; notifications check
    consent and log `SKIPPED_NO_CONSENT` instead of sending.
13. **Multi-location ready**: Location owns hours, areas, reservations, orders, events, suites;
    flagship + "coming soon" second location pattern from the Visit/Settings frames.
14. **AuditLog** for settings/review/order changes (who, what, before/after) — Settings spec.

### 2.3 What is deliberately NOT in the schema
- Cart table: cart lives on the frontend; server prices the cart at checkout
  (`POST /orders/quote` then `POST /orders`). Simpler, no stale carts.
- Slot table: reservation slots are computed from OpeningHour + policy + existing
  reservations vs area capacity. No slot rows to keep in sync.
- Merch/shop: design notes it as a future footer slot only.

---

## 3. Architecture & folder structure (planned)

NestJS (N-E-S-T) + TypeScript, PostgreSQL + Prisma, modular monolith
(one deployable API; modules mirror the design's screens so frontend mapping is 1:1).

```
restaurant website backend/
  package.json / package-lock.json     <- npm install
  .env.example                         <- user copies to .env, fills values
  README.md                            <- exact run steps (simple English + Bengali)
  ANALYSIS-AND-BUILD-PLAN.md           <- this document
  prisma/
    schema.prisma                      <- DONE (Phase 1)
    migrations/                        <- generated init migration (Step 2)
    seed.ts                            <- Sample data matching canonical dataset
  src/
    main.ts                            <- helmet, CORS from env, /api/v1 prefix, Swagger
    app.module.ts
    config/                            <- env validation (fail fast, exact messages)
    prisma/                            <- PrismaService (global)
    common/
      decorators/  @Public @Roles @CurrentUser
      guards/      JwtAuthGuard (deny-by-default), RolesGuard
      filters/     global exception filter -> {success:false,error:{...}}
      interceptors/ response wrapper -> {success:true,data,meta}
      dto/         pagination, date-range (exact validation)
      domain/      PURE logic + unit tests: order totals, loyalty,
                   reservation deposit/slots, gift-card, estimator, ROI
      utils/       reference codes, phone validation, money format
    modules/
      auth/ users/ locations/ settings/ content/ menu/ promos/
      orders/ payments/ reservations/ waitlist/ enquiries/ events/
      gift-cards/ loyalty/ reviews/ gallery/ careers/ faq/
      newsletter/ notifications/ uploads/ admin/ (dashboard+reports+roi)
  docs/ARCHITECTURE.md, docs/API.md
```

Cross-cutting rules: DTO validation with exact field-level messages (never vague),
consistent response shape, Swagger at `/api/docs`, CORS from env, helmet + rate limit,
guest flows where design is guest-first, optional fields truly optional,
Stripe/email/SMS/Cloudinary via env with graceful stub when keys are absent.

## 4. API endpoint list per module (planned, prefix `/api/v1`)

- **health**: `GET /health` (app + DB status)
- **auth**: `POST /auth/register` (welcome points), `POST /auth/login`, `POST /auth/refresh`,
  `POST /auth/logout`, `POST /auth/forgot-password`, `POST /auth/reset-password`,
  `GET /auth/me`, `PATCH /auth/me`, `POST /auth/change-password`, `DELETE /auth/me`
- **users/customers** (admin): `GET /admin/customers` (segments/search/sort),
  `GET /admin/customers/:id` (timeline+ledger), `POST /admin/customers` (duplicate-phone check),
  `PATCH /admin/customers/:id`, `POST /admin/customers/:id/points-adjust` (reason required),
  `GET /admin/customers/export.csv` (consent only), staff: `GET/POST /admin/staff`,
  `POST /admin/staff/invite`, `PATCH /admin/staff/:id` (role/deactivate)
- **locations**: `GET /locations`, `GET /locations/:slug` (hours, status strip, walk-in wait),
  admin CRUD + `PATCH /admin/locations/:id/walk-in-wait`, hours + special-dates CRUD
- **settings**: `GET /settings/public`, admin `GET /admin/settings`, `PATCH /admin/settings/:key`
- **content**: `GET /content/:pageKey`, admin CRUD `/admin/content`
  (story, press placeholder, privacy/terms placeholder, announcement, footer)
- **menu**: `GET /menu/categories` (counts), `GET /menu/items`
  (category/dietary/allergen-exclude/search filters), `GET /menu/items/:slug`,
  admin CRUD + `PATCH /admin/menu/items/:id/price`, `PATCH .../status` (86 board),
  `POST /admin/menu/items/bulk`, categories/modifiers CRUD
- **promos**: `POST /promos/validate`, admin CRUD `/admin/promos`
- **orders**: `POST /orders/quote` (server totals), `POST /orders` (guest or account),
  `GET /orders/:code` (tracking, phone check), `GET /account/orders`, `POST /orders/:code/reorder`,
  admin `GET /admin/orders` (pipeline counts), `PATCH /admin/orders/:id/status`
  (accept+prep/ready/collected/delivered), `POST /admin/orders/:id/cancel` (reason required),
  `PATCH /admin/orders/pause`
- **payments**: `POST /payments/stripe/intent`, `POST /payments/stripe/webhook`,
  stub mode returns demo intent when keys absent (no real charge, labelled)
- **reservations**: `GET /reservations/availability?area&guests&date`,
  `POST /reservations`, `GET /reservations/:code`, `PATCH /reservations/:code` (modify),
  `POST /reservations/:code/cancel` (policy maths in response),
  admin list/actions confirm/seat/complete/cancel/no-show, phone booking `POST /admin/reservations`
- **waitlist**: `POST /waitlist`, `GET /waitlist/:id` (position + quoted wait),
  `POST /waitlist/:id/claim|extend|leave`, admin queue + notify/seat/remove
- **enquiries**: `GET /private-dining/suites`, `GET /private-dining/set-menus`,
  `GET /catering/packages`, `POST /enquiries/estimate`, `POST /enquiries`
  (private/catering/corporate/media/contact), admin inbox list/detail,
  `PATCH /admin/enquiries/:id/status`, `POST /admin/enquiries/:id/quote`, assign, lost reason;
  suites/set-menus/packages/add-ons admin CRUD
- **events**: `GET /events` (category filter, seats-left), `GET /events/:slug`,
  `POST /events/:id/book` (ticket or free RSVP), `POST /events/:id/waitlist`,
  admin CRUD + bookings list
- **gift-cards**: `GET /gift-cards/designs`, `GET /gift-cards/options`,
  `POST /gift-cards` (buy), `POST /gift-cards/balance` (code+PIN, exact errors),
  admin list/disable/adjust
- **loyalty**: `GET /loyalty/me` (balance, tier, ledger), `GET /loyalty/rules`,
  admin member search/adjust/tier config (via settings)
- **reviews**: `GET /reviews` (published, average, distribution, pinned),
  `POST /reviews`, `POST /reviews/:id/helpful`,
  admin queue approve/reject(reason)/hide(reason)/reply/pin(max 3)/recovery task
- **gallery**: `GET /gallery?category=`, admin CRUD
- **careers**: `GET /careers/roles`, `POST /careers/apply`, `POST /careers/talent-list`,
  admin roles CRUD + applications list/status
- **faq**: `GET /faq?search=`, admin CRUD
- **newsletter**: `POST /newsletter/subscribe`, `POST /newsletter/unsubscribe`,
  admin list/export
- **story**: `GET /story` (team/timeline/suppliers/stats from content), admin CRUD each
- **notifications**: admin templates CRUD, `POST /admin/notifications/test`, log list
  (sending is internal: email/SMS via env, stub logs when absent, consent checked)
- **uploads**: `POST /admin/uploads` (Cloudinary via env or local disk fallback)
- **admin**: `GET /admin/dashboard` (stats/alerts/panels/checklist),
  `PATCH /admin/dashboard/checklist/:id`, `GET /admin/reports?range=...`,
  `GET /admin/reports/export.csv`, `GET /admin/reports/export.pdf` (if feasible),
  `POST /owner-roi/calculate` (pure maths, honest $0 state), `GET /admin/audit-logs`

## 5. Recommended step-by-step build order (after approval)

Each step ends with: build passes + its unit tests pass. Backend only; frontend after backend complete.

1. **Foundation** — config/env validation, Prisma module, common
   (response shape, error filter, pagination, guards/decorators), health, Swagger, main.ts.
   *Why first: every module depends on it; exact error format is a design rule.*
2. **Database go-live** — generate init migration SQL from schema (offline `migrate diff`),
   seed script with canonical Sample dataset (Mon closed, 25-min wait, 717 pts,
   128 reviews 4.7, areas/suites/packages/events/FAQs/gallery/team, owner + demo customer).
   *Why: user can run migrate + seed before any feature code; data contract proven early.*
3. **Auth + users/RBAC** — register/login/refresh/logout/forgot/reset, password hashing,
   JWT, roles guard, account profile/preferences, admin customers + staff invites.
   *Why: admin modules all need identity and deny-by-default roles.*
4. **Settings + locations + content** — public settings, hours/status, CMS blocks.
   *Why: policy values (deposit, tax, fees) are read by orders/reservations; build the source first.*
5. **Pure domain logic + unit tests** — order totals/stacking, loyalty earn/redeem,
   reservation deposit/cancel/slot capacity, gift-card balance, estimator, ROI.
   *Why: money maths is the highest-risk part; test it before wiring controllers.*
6. **Menu + promos** — public menu/filters, admin menu manager/86 board, promo validation.
7. **Orders + payments** — quote, guest checkout, tracking/reorder, admin pipeline,
   Stripe intent/webhook + stub mode, gift/points redemption inside checkout.
8. **Reservations + waitlist** — availability, booking, modify/cancel, admin actions,
   waitlist position/hold/claim, reminders via notifications.
9. **Enquiries + events** — suites/packages/estimator, inbox pipeline + SLA + quote builder,
   events/tiers/bookings/seats-left/waitlist.
10. **Gift cards + loyalty** — buy/balance/redeem/corporate, loyalty ledger/tiers/admin adjust.
    *(Redemption hooks already stubbed in Step 7 checkout; this step completes the modules.)*
11. **Reviews, gallery, careers, FAQ, newsletter, story content** — remaining guest modules + admin.
12. **Notifications + uploads** — templates, email/SMS senders (env + stub), consent/quiet hours,
    Cloudinary/local uploads. *(Call sites added in earlier steps as log-only, switched on here.)*
13. **Admin dashboard + reports + ROI + audit** — aggregates over everything above,
    date-range reports, CSV export, PDF if feasible, checklist, audit log views.
14. **Verification + packaging** — `npm install`, `prisma validate/generate`, `npm run build`,
    unit tests, boot test with dummy env, README run steps, then zip
    **"restaurant website backend"** (source + prisma + docs + .env.example + README;
    no node_modules, no dist, no real .env) and verify zip listing.

## 6. `.env` variables (already drafted in `.env.example`)
App: `NODE_ENV, PORT, CORS_ORIGINS, API_PUBLIC_URL, FRONTEND_URL` ·
Database: `DATABASE_URL` ·
Auth: `JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, JWT_ACCESS_EXPIRES_IN, JWT_REFRESH_EXPIRES_IN, BCRYPT_ROUNDS` ·
Seed: `SEED_OWNER_EMAIL/PASSWORD/NAME, SEED_DEMO_CUSTOMER_EMAIL/PASSWORD` ·
Stripe (optional, stub if empty): `STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_CURRENCY` ·
Email SMTP (optional, stub if empty): `SMTP_HOST/PORT/SECURE/USER/PASS, MAIL_FROM` ·
SMS Twilio (optional, stub if empty): `TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER` ·
Uploads (optional Cloudinary, local fallback): `CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET, UPLOAD_DIR, MAX_UPLOAD_MB` ·
Rate limit: `THROTTLE_TTL_SECONDS, THROTTLE_LIMIT`.
User's whole job at run time: copy `.env.example` → `.env`, fill `DATABASE_URL` + JWT secrets
(+ optional keys), `npm install`, `npm run db:migrate`, `npm run db:seed`, `npm run start:dev`.

## 7. Honest notes / risks found in Phase 1
- Prisma engine download from the default CDN is reset in this VM (`ECONNRESET`);
  validation succeeded using `PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma`.
  On the user's PC, normal `npm install` should work; README will include the mirror
  fallback command in case their network blocks it too.
- No database is available in this VM, so the init migration will be generated offline
  (`prisma migrate diff --from-empty`) in Step 2 and first applied by the user.
- PDF report export: feasible with a small pure-JS generator; if it bloats the build,
  CSV ships first and PDF is noted as a gap (design asks for both buttons).
- Real Stripe/SMTP/Twilio/Cloudinary need the user's own keys; stub modes keep the
  demo fully runnable without them, clearly labelled, never a real charge.

## 8. Questions / decisions for the user before Step 1 coding
1. **Database host for your run**: local PostgreSQL, or free Neon/Supabase?
   (Either works — only `DATABASE_URL` changes. Neon is easiest, no install.)
2. **Owner login seed**: keep `owner@emberandoak.com` with a password you set in `.env`,
   and demo customer `demo@emberandoak.com / demo123` from the design? (Recommended: yes.)
3. **Payments**: Stripe test keys later, stub/demo mode now? (Recommended: stub now.)
4. **Email/SMS**: stub (log only) now, real SMTP/Twilio keys later? (Recommended: stub now.)
5. **Uploads**: local disk now, Cloudinary keys later? (Recommended: local now.)
6. Approve the **step order in §5**, or change anything (e.g. reservations before orders)?

---

## বাংলা সারাংশ (Bengali summary)
স্যার, প্রথমে পুরো UI design analysis করা হয়েছে — 42টা frame, সব guest flow
(booking, order, gift card, private dining, catering, events, loyalty, careers),
সব admin কাজ (dashboard, reservations, orders, menu manager, customers, enquiries,
reviews, reports, settings) আর যা যা admin নিজে বদলাতে পারবেন সব তালিকা করা হয়েছে।
তারপর **Prisma schema আগে** বানানো হয়েছে: **50টা model, 35টা enum**,
টাকা সব integer cents-এ, guest checkout-এ name+phone-ই যথেষ্ট,
deposit/tax/fee-সহ সব policy admin settings থেকে আসবে — কিছুই hardcoded নয়।
Schema `prisma validate` দিয়ে যাচাই করা হয়েছে — **valid**।
এখনো NestJS module code লেখা হয়নি, zip-ও বানানো হয়নি।
উপরের §5-এ step-by-step কোনটার পর কোনটা বানানো হবে তা সাজানো আছে।
আপনি plan approve করলে আর §8-এর প্রশ্নগুলোর উত্তর দিলে সেই order-এ coding শুরু হবে।
শেষে একটা zip পাবেন — নাম **"restaurant website backend"** — ভিতরে সব থাকবে;
আপনি শুধু `.env` বসাবেন, `npm install` করবেন, তারপর run করবেন।
