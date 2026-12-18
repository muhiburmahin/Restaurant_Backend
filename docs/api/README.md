# API Reference — Ember & Oak

Base URL (local): `http://localhost:4000` · Prefix: `/api/v1` · Swagger UI:
`/api/docs` (OpenAPI generated from the NestJS code — the live route
contract). Swagger is on outside production and
off in production unless `SWAGGER_ENABLED=true`.

**Frontend contract snapshot:** [`openapi.json`](./openapi.json) is the
committed OpenAPI document (379 operations) for frontend code
generation — point the generator at it instead of scraping a running
server. Regenerate after any route/DTO change with
`npm run docs:openapi` (builds, then exports from the built app;
Windows-safe, no database needed) and commit the result;
`npm run docs:openapi:check` fails if the snapshot is stale, and the
export itself refuses to write a document where an operation lacks a
summary/responses, a DTO schema is empty, or an error response lacks
the `ErrorEnvelopeDto` schema + example. Every error response carries
that schema with a concrete per-status example
(`components.examples.ErrorEnvelope400` etc.; the 400 example shows the
`details: [{ field, messages[] }]` validation shape), and JSON success
responses carry a typed envelope (`allOf` over `SuccessEnvelopeDto`
with an exact `data` DTO — 375/375 JSON success responses typed;
the other 4 operations are file downloads). All 4,916 declared
responses (379 success including the downloads, 12×`304`, 4,525
errors) declare the `x-request-id` header, and all 183 of 183
request bodies carry field examples — every field exemplified,
assembled examples proven against their Zod schemas — and all
584 of 584 parameters carry examples. This
document records the conventions and route
catalogue around the snapshot.
Health endpoints live outside the prefix: `GET /health/live` (process up),
`GET /health/ready` (process + database; 503 when PostgreSQL is unreachable).

## Conventions

- **Envelope:** success `{ "success": true, "data": …, "requestId": "…" }`;
  failure `{ "success": false, "statusCode": 400, "code": "VALIDATION_ERROR",
  "errorCode": "VALIDATION_ERROR", "message": "…", "details": …,
  "requestId": "…", "path": "/api/v1/…", "timestamp": "…" }` (`details`
  only when present; `errorCode` aliases `code`; `path` is
  query-stripped with guest codes masked). File downloads (CSV/PDF
  exports, media, resumes) stream raw, without the envelope. Full
  status/code contract (incl. why 405/422 are not emitted, 413/415,
  502 vs 504, timeouts, compression, header formats):
  [http-status.md](./http-status.md).
- **Error codes** are stable and machine-readable: `VALIDATION_ERROR`,
  `UNAUTHORIZED`, `INVALID_CREDENTIALS`, `ACCOUNT_SUSPENDED`,
  `ACCOUNT_LOCKED`, `EMAIL_NOT_VERIFIED`, `TOKEN_INVALID`, `TOKEN_EXPIRED`,
  `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `VERSION_CONFLICT`,
  `INVALID_STATE_TRANSITION`, `IDEMPOTENCY_CONFLICT`, `RATE_LIMITED`,
  `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `METHOD_NOT_ALLOWED`,
  `PAYMENT_PROVIDER_ERROR`, `THIRD_PARTY_ERROR`, `BAD_GATEWAY`,
  `GATEWAY_TIMEOUT`, `SERVICE_UNAVAILABLE`,
  `INTEGRATION_NOT_CONFIGURED`, `DATABASE_UNAVAILABLE`,
  `INTERNAL_ERROR`. 5xx messages are generic by
  design; the detail is in the server log under the same `requestId`.
  Stack traces and secrets are never returned.
- **Validation:** DTO validation on every input (400
  `VALIDATION_ERROR`, never 422 — see http-status.md). Messages are
  exact and field-level: every validation failure arrives as
  `details: [{ "field": "partySize", "messages": ["…"] }]` with
  `message: "Validation failed. Check the highlighted fields."` (or
  the exact domain message). Unknown properties are rejected
  (`forbidNonWhitelisted`), never silently dropped. Optional fields are
  truly optional; only required fields must be sent. Bodies must be
  `application/json` (`+json` ok), `application/x-www-form-urlencoded`
  or `multipart/form-data` — anything else with a body is 415;
  oversized bodies/uploads are 413.
- **Pagination:** `?page=1&limit=20` (limit max 100, page max 10000),
  `?sort=createdAt:desc` (comma-separated, max 3 fields, allowlisted per
  endpoint — an unlisted field is a 400 naming the allowed fields),
  `?search=…` where supported. List responses are
  `data: { items: […], meta: { page, limit, total, totalPages,
  hasNextPage, hasPreviousPage } }`. (Round 15 brought the last
  bare-array lists — 5 admin catalogue lists, reservation notes
  (default limit 20) and the outbox dead-letter list — onto this
  shape; that was a breaking change for those lists. Special-date
  `date` is date-only `YYYY-MM-DD`.)
- **Menu filters, facets, dashboard series (round 5):**
  `GET /public/menu?search=&dietary=VEGAN,GLUTEN_FREE&excludeAllergens=NUTS,SHELLFISH&signature=true`
  filters server-side (dietary = must carry all; allergen-exclude =
  must carry none, either representation; invalid codes are 400s) and
  echoes `filters` + `totalItems`; `GET /public/menu/items/:slug`
  (slug or id) is the dish quick-view. `GET /public/loyalty/rules`
  serves guest earn/redeem/tier rules. `POST /public/reviews/:id/helpful`
  counts once per signed-in account or guest IP hash (repeat votes
  return `alreadyVoted: true`). Admin orders/reservations/menu-items
  lists add zero-filled `statusCounts` (reservations also
  `coversByStatus`), scoped to all filters except status itself.
  `GET /admin/dashboard/summary` adds a zero-filled daily
  `timeSeries` (money fields only with `reports.read`) plus
  `alerts`/`alertCounts` for upcoming large parties and allergy notes.
- **Money:** integer cents in every payload (`totalCents`, …). Clients
  never send trusted prices; the server prices quote and checkout.
  Checkout stacking order is promo → gift card → loyalty points.
- **Time:** ISO-8601 UTC instants; business dates as `YYYY-MM-DD` and
  wall-clock times interpreted in the restaurant timezone
  (`America/New_York` for the seeded location, stored on the location
  record — there is no `DEFAULT_TIMEZONE` env var). Order
  `scheduledFor` must carry an explicit timezone offset (e.g.
  `2027-01-01T19:00:00-05:00`); a naive timestamp is a 400 naming the
  field.
- **Reference codes:** guest-facing records return their code
  (`EO-RES-…`, `EO-ORD-…`, …); guest tracking/lookup endpoints require
  the code **plus** the guest phone number (in the request body, never
  in the URL).
- **Idempotency:** `Idempotency-Key: <uuid>` (1–128 chars, starts
  alphanumeric, then letters/digits and `. _ ~ : -`; exactly one
  header) is honoured
  on order placement, reservation creation, gift-card purchase, enquiry
  creation, event booking, career application, admin payment refund,
  and admin gift-card issue / corporate orders
  (`POST /admin/gift-cards/issue`,
  `POST /admin/gift-cards/corporate-orders`).
  Same key + same body replays the original response; same key +
  different body is 409 `IDEMPOTENCY_CONFLICT`. Gift-issue replays
  never re-show redemption secrets (shown once, never stored). Keys
  are bound to the caller and expire after 24 hours. Stripe webhooks
  are idempotent by provider event id.
- **Rate limiting:** per-IP throttle (`THROTTLE_TTL_SECONDS` /
  `THROTTLE_LIMIT`), stricter on credential endpoints
  (`AUTH_THROTTLE_LIMIT`); health probes are exempt. Export creation
  (`POST /admin/exports`) is additionally throttled to 10/minute, and
  export list/detail/download send `Cache-Control: private, no-store`.
  SMS sends are capped at 6 segments; longer templates are refused.
  Serious payment problems raise a staff-only `payment.alert` email
  (`notifications.config` `staffEmail`, else the restaurant profile
  email) — see [webhooks.md](./webhooks.md). CORS origins come
  from `CORS_ORIGINS` (allowlist, no wildcard); helmet on. Bearer-token
  API (no cookies), so CSRF does not apply.
- **Versioning:** `/api/v1` plus an `x-api-version: v1` response header.
  A deprecated version will additionally send `Deprecation: true` and
  `Sunset: <date>` headers before removal. Full policy (notice
  periods, what counts as breaking): [webhooks.md](./webhooks.md).
- **Public caching:** `GET /public/menu`, `/public/menu/items/:slug`,
  `/public/content/:key`, `/public/gallery`, `/public/faq`,
  `/public/story`, `/public/press`, `/public/theme`,
  `/public/restaurant`, `/public/private-dining`, `/public/catering`
  and `/public/gift-cards/catalog` (12 routes) are cached
  in memory (TTL `PUBLIC_CACHE_TTL_SECONDS`, default 60s; menu
  capped at 30s because availability is live, and
  `/public/restaurant` cached for 30s, catalogue routes 60s;
  config/theme admin writes invalidate the restaurant entry, and
  suite/set-menu/add-on/catering/design admin writes plus config
  changes invalidate the catalogue entries — a gift-card config
  change also invalidates the restaurant entry) and send `ETag`,
  `Cache-Control: public, max-age=<ttl>, must-revalidate` and
  `X-Cache: HIT|MISS`. Send `If-None-Match: <etag>` to revalidate —
  unchanged payloads answer `304` with no body. Admin writes
  invalidate immediately on the instance that served them; with
  multiple instances others may serve stale until the TTL expires
  (no Redis by design). Requests carrying `Authorization`/`Cookie`
  are never served from or stored in this cache.
- **Webhooks:** the Stripe webhook contract (events, signature,
  idempotency, retries) is in [webhooks.md](./webhooks.md).
- **Logging:** structured JSON, request-id correlated, secrets/PII and
  query strings redacted.
- **Compression & timeouts:** gzip/deflate for responses ≥
  `COMPRESSION_THRESHOLD_BYTES` (default 1024) when the client accepts
  it; downloads/streams/media excluded, `x-no-compression: 1` opts out,
  `COMPRESSION_ENABLED=false` disables. A handler that has not started
  responding within `REQUEST_TIMEOUT_MS` (default 60 s) returns 504
  `GATEWAY_TIMEOUT`; provider failures are 502, provider timeouts 504,
  database outages 503 (see http-status.md).

## Auth

- Passwords hashed with **Argon2id**. Login returns a short-lived access
  JWT (`JWT_ACCESS_EXPIRES_IN`, default `15m`, capped at 1h) and a
  rotating opaque refresh token (`JWT_REFRESH_EXPIRES_DAYS`, default 30;
  only its hash is stored — `JWT_REFRESH_SECRET` is reserved and unused).
  Refresh rotation revokes the previous token; reuse of a revoked token
  revokes the whole session family. Access tokens issued before a
  password change/reset are rejected.
- `Authorization: Bearer <access-token>`. Deny-by-default: every route is
  explicitly public, authenticated-only, or permission-gated; an
  unclassified route is denied, never implicitly open.
- Guests need no account for browse/reserve/order/gift/enquire/waitlist/
  apply (name + phone; email optional).
- No MFA in this scope (ADR-0003).

## Roles & permissions (granular, deny-by-default)

Roles are permission bundles seeded into the database; checks are always
against permissions, loaded fresh per request. The catalogue has
53 permission keys; keys use dots:
`reservations.read`, `menu.manage`, `payments.refund`, `gift_cards.manage`,
`loyalty.adjust`, `customers.export`, `reports.read`, `settings.manage`,
`audit_logs.read`, `danger_zone.manage`, … (full catalogue:
`src/modules/auth/permissions.ts`; `GET /auth/me` returns the caller's
permissions).

| Role | Scope |
|---|---|
| OWNER | Everything, including `danger_zone.manage` |
| ADMIN | Everything except the owner-only danger zone |
| MANAGER | Operations, enquiries, reviews, reports, menu |
| HOST | Reservations, waitlist, customers view |
| KITCHEN | Orders queue, 86 board |
| STAFF | Limited read |
| CUSTOMER | Own account only: bookings, orders, rewards, preferences, profile |

The table is a summary — `ROLE_PERMISSIONS` in
`src/modules/auth/permissions.ts` is authoritative.

## Endpoint catalogue (379 routes: 377 under `/api/v1` + 2 health)

Generated from the controllers (round-11 sweep: every
`@Controller` class in `src/`, including controllers defined
inside service/module files such as loyalty, careers, customers,
dashboard, reviews, audit-logs and observability; spec files
excluded). Paths below are relative to `/api/v1`, except
`health/*`, which lives outside the prefix. Swagger (`/api/docs`)
is the live contract for payloads. Screen-by-screen mapping:
[../architecture/screen-to-api-mapping.md](../architecture/screen-to-api-mapping.md).

### `health` (2)

```
GET /health/live
GET /health/ready
```

### `auth` (12)

```
POST /auth/register
POST /auth/login
POST /auth/refresh
POST /auth/logout
POST /auth/forgot-password
POST /auth/reset-password
POST /auth/verify-email
POST /auth/resend-verification
GET /auth/me
PATCH /auth/me
POST /auth/change-password
DELETE /auth/me
```

### `public/careers` (4)

```
GET /public/careers
GET /public/careers/:id
POST /public/careers/resume-upload
POST /public/careers/applications
```

### `public/catering` (1)

```
GET /public/catering
```

### `public/contact` (1)

```
POST /public/contact
```

### `public/content` (1)

```
GET /public/content/:key
```

### `public/enquiries` (2)

```
POST /public/enquiries/estimate
POST /public/enquiries
```

### `public/events` (7)

```
GET /public/events
GET /public/events/past
GET /public/events/:id
POST /public/events/:id/bookings
POST /public/events/bookings/:bookingId/confirm-stub
POST /public/events/bookings/:bookingId/cancel
POST /public/events/bookings/:bookingId/payment-intent
```

### `public/faq` (1)

```
GET /public/faq
```

### `public/gallery` (1)

```
GET /public/gallery
```

### `public/gift-card-orders` (2)

```
POST /public/gift-card-orders
POST /public/gift-card-orders/:paymentId/confirm-stub
```

### `public/gift-cards` (3)

```
GET /public/gift-cards/catalog
POST /public/gift-cards/balance
POST /public/gift-cards/corporate-enquiries
```

### `public/loyalty` (1)

```
GET /public/loyalty/rules
```

### `public/media` (1)

```
GET /public/media/:id/file
```

### `public/menu` (2)

```
GET /public/menu
GET /public/menu/items/:slug
```

### `public/newsletter` (5)

```
POST /public/newsletter
POST /public/newsletter/confirm
GET /public/newsletter/confirm
POST /public/newsletter/unsubscribe
GET /public/newsletter/unsubscribe
```

### `public/orders` (6)

```
POST /public/orders/quote
POST /public/orders
POST /public/orders/:code/track
POST /public/orders/:code/reorder
POST /public/orders/:code/payment-intent
POST /public/orders/:code/cancel
```

### `public/press` (1)

```
GET /public/press
```

### `public/private-dining` (1)

```
GET /public/private-dining
```

### `public/promotions` (1)

```
POST /public/promotions/validate
```

### `public/reservations` (7)

```
POST /public/reservations/availability
POST /public/reservations
GET /public/reservations/:code
POST /public/reservations/:code/lookup
POST /public/reservations/:code/resume-payment
POST /public/reservations/:code/cancel
POST /public/reservations/:code/modify
```

### `public/restaurant` (1)

```
GET /public/restaurant
```

### `public/reviews` (3)

```
GET /public/reviews
POST /public/reviews
POST /public/reviews/:id/helpful
```

### `public/roi` (1)

```
POST /public/roi/calculate
```

### `public/staff-invites` (2)

```
POST /public/staff-invites/validate
POST /public/staff-invites/accept
```

Invite-token validate/accept for new staff accounts (public
because the invitee has no account yet; the token is the secret).

### `public/story` (1)

```
GET /public/story
```

### `public/theme` (1)

```
GET /public/theme
```

Guest theme read: active colours/fonts, `presetKey`, `version`,
`updatedAt`, plus the preset catalogue. Cached with ETag/304
(see Public caching above).

### `public/waitlist` (6)

```
POST /public/waitlist
GET /public/waitlist/:code
POST /public/waitlist/:code/lookup
POST /public/waitlist/:code/claim
POST /public/waitlist/:code/extend
POST /public/waitlist/:code/leave
```

### `account` (8)

```
GET /account/reservations
GET /account/reservations/:id
POST /account/reservations/:id/modify
POST /account/reservations/:id/cancel
GET /account/orders
GET /account/orders/:id
POST /account/orders/:id/reorder
POST /account/orders/:id/cancel
```

Signed-in customer's own reservations/orders only
(ownership-scoped; modify/cancel follow the same deposit and
state rules as the guest routes). Loyalty and preferences live
under `account/loyalty` and `account/preferences` below.

Account reservation rows (list and detail, including past
bookings) carry `depositPaidCents` and `loyaltyPointsEarned`.
`depositPaidCents` is the net deposit actually captured
(captured deposit payments minus succeeded refunds; includes
deposit applied to the bill at completion and any forfeited
deposit; 0 when none was captured or it was fully refunded) —
deposit only, **not total spend**: the in-person bill total is
not recorded, so label it as deposit, never as spend/total.
`loyaltyPointsEarned` is the points earned for that booking
(`EARN_RESERVATION` ledger entries; the earn basis is the
deposit credit applied at completion), 0 until earned.

### `account/loyalty` (3)

```
GET /account/loyalty
GET /account/loyalty/transactions
POST /account/loyalty/redeem-quote
```

### `account/preferences` (2)

```
GET /account/preferences
PATCH /account/preferences
```

### `admin/audit-logs` (2)

```
GET /admin/audit-logs
GET /admin/audit-logs/:id
```

### `admin/careers` (8)

```
GET /admin/careers/roles
POST /admin/careers/roles
PATCH /admin/careers/roles/:id
DELETE /admin/careers/roles/:id
GET /admin/careers/applications
GET /admin/careers/applications/:id
GET /admin/careers/applications/:id/resume
PATCH /admin/careers/applications/:id
```

### `admin/catering` (5)

```
GET /admin/catering/packages
GET /admin/catering/packages/:id
POST /admin/catering/packages
PATCH /admin/catering/packages/:id
DELETE /admin/catering/packages/:id
```

### `admin/content` (33)

```
GET /admin/content/content-blocks
POST /admin/content/content-blocks
PATCH /admin/content/content-blocks/:id
DELETE /admin/content/content-blocks/:id
GET /admin/content/gallery
POST /admin/content/gallery
PATCH /admin/content/gallery/:id
DELETE /admin/content/gallery/:id
GET /admin/content/faq
POST /admin/content/faq
PATCH /admin/content/faq/:id
DELETE /admin/content/faq/:id
GET /admin/content/team
POST /admin/content/team
PATCH /admin/content/team/:id
DELETE /admin/content/team/:id
GET /admin/content/timeline
POST /admin/content/timeline
PATCH /admin/content/timeline/:id
DELETE /admin/content/timeline/:id
GET /admin/content/suppliers
POST /admin/content/suppliers
PATCH /admin/content/suppliers/:id
DELETE /admin/content/suppliers/:id
GET /admin/content/press
POST /admin/content/press
PATCH /admin/content/press/:id
DELETE /admin/content/press/:id
GET /admin/content/newsletter
GET /admin/content/newsletter/export
GET /admin/content/contact-messages
GET /admin/content/contact-messages/:id
PATCH /admin/content/contact-messages/:id
```

### `admin/customers` (8)

```
GET /admin/customers
GET /admin/customers/segments
POST /admin/customers
GET /admin/customers/:id
PATCH /admin/customers/:id
GET /admin/customers/:id/data-export
POST /admin/customers/:id/anonymize
POST /admin/customers/:id/delete
```

### `admin/dashboard` (4)

```
GET /admin/dashboard/summary
GET /admin/dashboard/checklist
PATCH /admin/dashboard/checklist/:id
POST /admin/dashboard/checklist
```

### `admin/enquiries` (12)

```
GET /admin/enquiries
GET /admin/enquiries/config
PATCH /admin/enquiries/config
GET /admin/enquiries/:id
PATCH /admin/enquiries/:id
POST /admin/enquiries/:id/quote
PATCH /admin/enquiries/:id/assign
GET /admin/enquiries/add-ons
GET /admin/enquiries/add-ons/:id
POST /admin/enquiries/add-ons
PATCH /admin/enquiries/add-ons/:id
DELETE /admin/enquiries/add-ons/:id
```

### `admin/events` (10)

```
GET /admin/events
POST /admin/events
GET /admin/events/bookings
PATCH /admin/events/:id
DELETE /admin/events/:id
POST /admin/events/:id/tiers
PATCH /admin/events/tiers/:tierId
DELETE /admin/events/tiers/:tierId
POST /admin/events/bookings/:bookingId/cancel
POST /admin/events/bookings/:bookingId/check-in
```

### `admin/exports` (4)

```
POST /admin/exports
GET /admin/exports
GET /admin/exports/:id
GET /admin/exports/:id/download
```

### `admin/gift-cards` (15)

```
GET /admin/gift-cards
GET /admin/gift-cards/config
PATCH /admin/gift-cards/config
GET /admin/gift-cards/:id
GET /admin/gift-cards/:id/transactions
POST /admin/gift-cards/issue
POST /admin/gift-cards/corporate-orders
POST /admin/gift-cards/:id/adjust
POST /admin/gift-cards/:id/resend-delivery
POST /admin/gift-cards/:id/disable
GET /admin/gift-cards/designs
GET /admin/gift-cards/designs/:id
POST /admin/gift-cards/designs
PATCH /admin/gift-cards/designs/:id
DELETE /admin/gift-cards/designs/:id
```

### `admin/loyalty` (5)

```
GET /admin/loyalty/config
PATCH /admin/loyalty/config
GET /admin/loyalty/members
GET /admin/loyalty/members/:userId
POST /admin/loyalty/members/:userId/adjust
```

### `admin/media` (3)

```
POST /admin/media/upload
GET /admin/media
DELETE /admin/media/:id
```

### `admin/menu` (52)

```
GET /admin/menu/menus
POST /admin/menu/menus
PATCH /admin/menu/menus/:id
DELETE /admin/menu/menus/:id
GET /admin/menu/sections
POST /admin/menu/sections
PATCH /admin/menu/sections/:id
DELETE /admin/menu/sections/:id
GET /admin/menu/categories
POST /admin/menu/categories
PATCH /admin/menu/categories/:id
DELETE /admin/menu/categories/:id
GET /admin/menu/items
GET /admin/menu/items/:id
POST /admin/menu/items
PATCH /admin/menu/items/:id
DELETE /admin/menu/items/:id
GET /admin/menu/variants
POST /admin/menu/variants
PATCH /admin/menu/variants/:id
DELETE /admin/menu/variants/:id
GET /admin/menu/modifier-groups
POST /admin/menu/modifier-groups
PATCH /admin/menu/modifier-groups/:id
DELETE /admin/menu/modifier-groups/:id
GET /admin/menu/modifier-options
POST /admin/menu/modifier-options
PATCH /admin/menu/modifier-options/:id
DELETE /admin/menu/modifier-options/:id
GET /admin/menu/allergens
POST /admin/menu/allergens
PATCH /admin/menu/allergens/:id
DELETE /admin/menu/allergens/:id
GET /admin/menu/dietary-tags
POST /admin/menu/dietary-tags
PATCH /admin/menu/dietary-tags/:id
DELETE /admin/menu/dietary-tags/:id
GET /admin/menu/schedules
POST /admin/menu/schedules
PATCH /admin/menu/schedules/:id
DELETE /admin/menu/schedules/:id
POST /admin/menu/items/:id/86
PUT /admin/menu/items/:id/allergens
PUT /admin/menu/items/:id/dietary-tags
PUT /admin/menu/items/:id/modifier-groups
POST /admin/menu/menus/reorder
POST /admin/menu/sections/reorder
POST /admin/menu/categories/reorder
POST /admin/menu/items/reorder
POST /admin/menu/variants/reorder
POST /admin/menu/modifier-groups/reorder
POST /admin/menu/modifier-options/reorder
```

### `admin/metrics` (1)

```
GET /admin/metrics
```

### `admin/notifications` (7)

```
GET /admin/notifications/templates
POST /admin/notifications/templates
PATCH /admin/notifications/templates/:id
DELETE /admin/notifications/templates/:id
GET /admin/notifications/logs
POST /admin/notifications/logs/:id/retry
POST /admin/notifications/test-send
```

### `admin/orders` (4)

```
GET /admin/orders
GET /admin/orders/:id
POST /admin/orders/:id/status
POST /admin/orders/:id/cancel
```

### `admin/outbox` (2)

```
GET /admin/outbox/dead-letter
POST /admin/outbox/dead-letter/:id/retry
```

### `admin/payments` (3)

```
GET /admin/payments
GET /admin/payments/:id
POST /admin/payments/:id/refund
```

### `admin/permissions` (1)

```
GET /admin/permissions
```

### `admin/private-dining` (10)

```
GET /admin/private-dining/suites
GET /admin/private-dining/suites/:id
POST /admin/private-dining/suites
PATCH /admin/private-dining/suites/:id
DELETE /admin/private-dining/suites/:id
GET /admin/private-dining/set-menus
GET /admin/private-dining/set-menus/:id
POST /admin/private-dining/set-menus
PATCH /admin/private-dining/set-menus/:id
DELETE /admin/private-dining/set-menus/:id
```

### `admin/promotions` (5)

```
GET /admin/promotions
GET /admin/promotions/:id
POST /admin/promotions
PATCH /admin/promotions/:id
DELETE /admin/promotions/:id
```

### `admin/refunds` (1)

```
GET /admin/refunds
```

### `admin/reports` (5)

```
GET /admin/reports/revenue
GET /admin/reports/reservations
GET /admin/reports/gift-cards
GET /admin/reports/payments
GET /admin/reports/customers
```

### `admin/reservations` (8)

```
GET /admin/reservations
GET /admin/reservations/:id
POST /admin/reservations
PATCH /admin/reservations/:id
POST /admin/reservations/:id/status
GET /admin/reservations/:id/notes
POST /admin/reservations/:id/notes
DELETE /admin/reservations/:id/notes/:noteId
```

Reservation notes are internal staff annotations (`reservations.read`
to list, `reservations.update` to add/delete): always `isInternal`,
audited, and never present on public or account reservation views.
Admin reservation detail also carries `notes`, `notesCount` and
`latestNote`.

### `admin/restaurant-config` (53)

```
GET /admin/restaurant-config/settings
GET /admin/restaurant-config/settings/:key
POST /admin/restaurant-config/settings
PATCH /admin/restaurant-config/settings/:key
DELETE /admin/restaurant-config/settings/:key
GET /admin/restaurant-config/profile
PUT /admin/restaurant-config/profile
GET /admin/restaurant-config/locations
POST /admin/restaurant-config/locations
PATCH /admin/restaurant-config/locations/:id
DELETE /admin/restaurant-config/locations/:id
GET /admin/restaurant-config/locations/:id/settings
PUT /admin/restaurant-config/locations/:id/settings
PATCH /admin/restaurant-config/walk-in-wait
GET /admin/restaurant-config/hours
PUT /admin/restaurant-config/hours
GET /admin/restaurant-config/special-dates
POST /admin/restaurant-config/special-dates
PATCH /admin/restaurant-config/special-dates/:id
DELETE /admin/restaurant-config/special-dates/:id
GET /admin/restaurant-config/service-periods
POST /admin/restaurant-config/service-periods
PATCH /admin/restaurant-config/service-periods/:id
DELETE /admin/restaurant-config/service-periods/:id
GET /admin/restaurant-config/reservation-policies
POST /admin/restaurant-config/reservation-policies
PATCH /admin/restaurant-config/reservation-policies/:id
DELETE /admin/restaurant-config/reservation-policies/:id
GET /admin/restaurant-config/cancellation-policies
POST /admin/restaurant-config/cancellation-policies
PATCH /admin/restaurant-config/cancellation-policies/:id
DELETE /admin/restaurant-config/cancellation-policies/:id
GET /admin/restaurant-config/tax
POST /admin/restaurant-config/tax
PATCH /admin/restaurant-config/tax/:id
DELETE /admin/restaurant-config/tax/:id
GET /admin/restaurant-config/fees
POST /admin/restaurant-config/fees
PATCH /admin/restaurant-config/fees/:id
DELETE /admin/restaurant-config/fees/:id
GET /admin/restaurant-config/dining-areas
POST /admin/restaurant-config/dining-areas
PATCH /admin/restaurant-config/dining-areas/:id
DELETE /admin/restaurant-config/dining-areas/:id
GET /admin/restaurant-config/tables
POST /admin/restaurant-config/tables
PATCH /admin/restaurant-config/tables/:id
DELETE /admin/restaurant-config/tables/:id
GET /admin/restaurant-config/table-combinations
POST /admin/restaurant-config/table-combinations
PATCH /admin/restaurant-config/table-combinations/:id
DELETE /admin/restaurant-config/table-combinations/:id
GET /admin/restaurant-config/availability-data
```

### `admin/reviews` (6)

```
GET /admin/reviews
GET /admin/reviews/stats
POST /admin/reviews/:id/moderate
POST /admin/reviews/:id/reply
PATCH /admin/reviews/:id/pin
PATCH /admin/reviews/:id/recovery
```

### `admin/roi` (1)

```
POST /admin/roi/calculate
```

### `admin/roles` (1)

```
GET /admin/roles
```

### `admin/staff` (9)

```
GET /admin/staff
GET /admin/staff/:id
POST /admin/staff
POST /admin/staff/invite
POST /admin/staff/:id/resend-invite
PATCH /admin/staff/:id
PATCH /admin/staff/:id/roles
POST /admin/staff/:id/deactivate
POST /admin/staff/:id/reactivate
```

Staff administration (invite, roles, deactivate/reactivate) with
last-owner and self-lockout guards; deactivation revokes sessions.
The role/permission catalogue is at `GET /admin/roles` and
`GET /admin/permissions`. Invitees validate/accept via
`public/staff-invites` below.

### `admin/theme` (3)

```
GET /admin/theme
PUT /admin/theme
POST /admin/theme/preset/:key
```

Theme editor: reads need `settings.read`; the custom `PUT` (full
theme, `#RRGGBB` hex, allowlisted heading/body fonts) and preset
apply need `settings.manage`. Writes are audit-logged and
invalidate the public theme cache on that instance immediately.
Presets: `charcoal-gold` (default; legacy `ember-classic` input still accepted), `deep-green-gold`,
`navy-copper`, `burgundy-cream`, `slate-amber`, `forest-brass`.

### `admin/waitlist` (5)

```
GET /admin/waitlist
POST /admin/waitlist/:id/notify
POST /admin/waitlist/:id/seat
POST /admin/waitlist/:id/remove
POST /admin/waitlist/:id/expire
```

### `payments` (3)

```
POST /payments/stripe/webhook
GET /payments/:id/status
POST /payments/:id/confirm-status
```
