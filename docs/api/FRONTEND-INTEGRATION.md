# Frontend Integration Guide — Ember & Oak API

How the (not yet built) web frontend must talk to this API. Every claim
below was checked against the source and the committed OpenAPI snapshot
(`docs/api/openapi.json`, 379 operations / 631 schemas) on 2026-12-18. Anything not
verifiable from this repo is marked **UNVERIFIED**. Route catalogue and
conventions live in [README.md](./README.md); HTTP status contract in
[http-status.md](./http-status.md); Stripe webhook contract in
[webhooks.md](./webhooks.md). This file is the client-behaviour layer on
top of those.

Base: `http://localhost:4000` locally, prefix `/api/v1` (health probes
`/health/live`, `/health/ready` sit outside the prefix). Every response
carries `x-api-version: v1` and `x-request-id`. CORS is an allowlist
(`CORS_ORIGINS`, no wildcard); `exposedHeaders` lists `x-request-id`,
`ETag`, `X-Cache`, `Cache-Control`, `Content-Disposition` and the
rate-limit headers (§13), so cross-origin browser JS can read the
cache validators, download filenames and throttle state. The OpenAPI document declares a relative `servers: [{url:
"/"}]` — paths already include `/api/v1`, so do not append it again.

## 1. Envelope and errors

Success (all JSON endpoints):

```json
{ "success": true, "data": { }, "requestId": "req_…" }
```

Failure:

```json
{ "success": false, "statusCode": 400, "code": "VALIDATION_ERROR",
  "errorCode": "VALIDATION_ERROR", "message": "…",
  "details": [ { "field": "partySize", "messages": ["…"] } ],
  "requestId": "req_…", "path": "/api/v1/…", "timestamp": "…" }
```

- `code` and `errorCode` always carry the same stable machine-readable
  value; branch on it, never on `message` text. Full code list:
  README.md §Conventions (also the `ErrorEnvelopeDto` enum in OpenAPI).
- `details` is present only when the error carries it, and its shape
  varies by error kind — the frontend must handle all of these:
  - validation: `[{ field, messages[] }]` — map to form fields;
    `message` is then `"Validation failed. Check the highlighted fields."`
    or the exact domain message.
  - field-scoped domain errors: `{ field: "scheduledFor", … }` (often
    with extra keys, e.g. `depositRequiredCents` on `policyAccepted`).
  - state/version conflicts: `{ entity, from, to }` /
    `{ entity, currentVersion, expectedVersion }` on 409
    `INVALID_STATE_TRANSITION` / `VERSION_CONFLICT`.
  - absent entirely for plain errors (404, 401, most 403/409).
- Unknown request properties are rejected (strict Zod objects) —
  send exactly the DTO fields. Optional fields are truly optional;
  only `*`-required fields must be sent. Bodies must be
  `application/json` (`+json` ok), urlencoded, or multipart — else 415;
  oversized is 413. Validation is always 400, never 422.
- 5xx messages are generic by design; show `requestId` in any
  "something went wrong" UI so support can find the server log line.
- File downloads (CSV/PDF exports, media files, resumes) stream raw
  with no envelope. A 304 (public cache, §8) has no body at all.

## 2. Auth flow

Endpoints: `POST /auth/register|login|refresh|logout|forgot-password|
reset-password|verify-email|resend-verification`, `GET|PATCH|DELETE
/auth/me`, `POST /auth/change-password`.

- Register and login return `data: { user, tokens }` where
  `tokens = { accessToken, refreshToken, tokenType: "Bearer",
  expiresIn }` — note `expiresIn` is a **duration string** exactly as
  configured (`"15m"`, `"900s"`, `"1h"`), not seconds; parse the unit
  suffix or just refresh on 401 — and `user = { id, email, phone, firstName, lastName,
  role, roles[], permissions[], status, emailVerified, createdAt }`.
  `GET /auth/me` returns the same `user` shape — use `permissions[]`
  (53-key catalogue; dot keys like `payments.refund`) to gate
  admin UI; role names alone are not the authority.
- Access token: JWT, default 15 min (`JWT_ACCESS_EXPIRES_IN`, 60s–1h).
  Send `Authorization: Bearer <accessToken>`. No cookies anywhere, so
  no CSRF handling; token storage choice is the frontend's
  (**UNVERIFIED** — no frontend exists yet; in-memory access token +
  refresh token in the most protected store available is the safe
  default, since a stolen refresh token is a session).
- Refresh: `POST /auth/refresh { refreshToken }` returns a **new**
  token pair **directly as `data`** (flat, not nested under `tokens`,
  and no `user`) and revokes the old refresh token (rotation; refresh
  lifetime default 30 days, absolute family cap 90 days however often
  it rotates). The frontend must replace both tokens atomically and
  serialise refreshes — two parallel refreshes with the same token
  look like theft: reuse of a revoked token revokes the **whole
  session family** and forces re-login everywhere in that family.
  On refresh 401, clear tokens and route to login; do not retry.
- `pwdAt`: access tokens embed the account's password-change stamp
  (exact millisecond). Changing/resetting the password (also
  deactivation, anonymisation) instantly invalidates every previously
  issued access token even if unexpired — the next call 401s, refresh
  will not resurrect it. Frontend: treat a sudden 401 after a password
  change as "log in again", not as a transient error.
- `INVITED` accounts cannot authenticate at all: login, refresh,
  forgot-password and verification links are all closed until the
  staff invite is accepted (§11). Login failure for an INVITED account
  is 403 `ACCOUNT_SUSPENDED` with an "use the invitation link"
  message. Suspended/deactivated accounts get the same code; locked
  accounts (5 failed logins → 15 min lock) get 429 `ACCOUNT_LOCKED`
  with the minutes remaining in the message (not a timestamp). Unknown email and wrong
  password are indistinguishable (401 `INVALID_CREDENTIALS`) — do not
  build "email not found" UX.
- Registration succeeds and returns tokens even before email
  verification (`emailVerified: false`); verification mail is
  resendable. Welcome loyalty points land on verification, not signup.
- Logout: `POST /auth/logout` needs a valid Bearer access token
  (authenticated route) plus optionally the refresh token in the body:
  with it, that session is revoked; without it, all of the user's
  sessions. If the access token already expired the call 401s — the
  refresh session then lives until expiry/reuse detection, so still
  clear local tokens. Always clear local
  tokens regardless of the response.
- Deny-by-default: every route is public, authenticated-only, or
  permission-gated. A 403 `FORBIDDEN` on an admin screen means the
  permission is missing — hide/disable the control rather than
  retrying.

## 3. Guest code + phone proof

Guests need no account to browse, reserve, order, buy gift cards,
enquire, join the waitlist, or apply (name + phone; email optional).
Guest-facing records return a reference code (`EO-RES-…`, `EO-ORD-…`,
…; prefix is configurable). Every guest lookup/mutation then requires
**code + the booking phone number together** — the code alone proves
nothing:

- Reservations: `POST /public/reservations/:code/lookup|resume-payment|
  cancel|modify` with `{ phone, … }` in the body. The legacy
  `GET /public/reservations/:code` takes the phone in the
  `x-reservation-phone` header (query `?phone=` is deprecated — never
  put phone numbers in URLs; they land in logs/history).
- Orders: `POST /public/orders/:code/track|reorder|payment-intent|
  cancel` with phone in the body.
- Waitlist: `POST /public/waitlist/:code/lookup|claim|extend|leave`;
  legacy GET uses `x-waitlist-phone`.
- Phone matching is digits-only with a leading US `1` stripped, so
  formatting differences are fine; numbers must be 10–15 digits.
- Wrong code/phone pairs on **reservations and orders** are
  rate-limited durably: 10 failed verifications per rolling 10
  minutes (counted per code-prefix and per phone), then locked out
  for the window — the error tells the guest to call the restaurant.
  Waitlist lookups have no durable limiter, only the per-IP throttle
  (§13). Frontend: don't auto-retry lookups, and surface that message
  verbatim.
- Optional auth linking differs by endpoint — do not assume symmetry:
  - **Reservations**: a valid Bearer token links the booking to the
    account (My Account); no/invalid token simply books as guest.
    The body's `userId` is ignored on the public path, and the
    account phone need not match the guest phone.
  - **Orders/quote**: a Bearer token alone does **not** link the
    order (except that redeeming points attaches the owner). To link,
    also send `userId` = the signed-in account's own id; a `userId`
    that mismatches the token is 401, and one whose account phone
    doesn't match `guestPhone` is a 400 on field `userId` (not a
    silent guest booking). Loyalty redemption (`pointsToRedeem`)
    requires the signed-in owner on both quote and create.
- Account past bookings (`GET /account/reservations` and
  `GET /account/reservations/:id`) carry `depositPaidCents` and
  `loyaltyPointsEarned`. `depositPaidCents` is the net deposit
  actually captured (captured deposit payments minus succeeded
  refunds; includes deposit applied to the bill at completion
  and any forfeited deposit; 0 when none was captured or it was
  fully refunded) — deposit only, **not total spend**: the
  in-person bill total is not recorded, so label it as deposit
  in the UI, never as spend/total. `loyaltyPointsEarned` is the
  points earned for that booking (`EARN_RESERVATION` ledger
  entries; the earn basis is the deposit credit applied at
  completion), 0 until earned.

## 4. Pagination, sorting, search

List endpoints accept `?page=1&limit=20` (limit max 100, page max
10000), `?sort=createdAt:desc` (comma-separated, max 3 fields,
allowlisted per endpoint — an unlisted field is a 400 naming the
allowed fields), and `?search=…` where supported. Response:

```json
"data": { "items": [ … ],
          "meta": { "page": 1, "limit": 20, "total": 137,
                    "totalPages": 7, "hasNextPage": true,
                    "hasPreviousPage": false } }
```

`totalPages` is 0 when `total` is 0. Some admin lists add zero-filled
facets alongside (`statusCounts`, reservations also `coversByStatus`,
dashboard `timeSeries`/`alerts`) — every status key is present even at
0, scoped to all filters except status itself. A few payloads are not
paginated lists (menu, theme, restaurant profile, dashboard summary);
check README.md per endpoint. There is no cursor pagination and no
unbounded list — always page.

## 5. Idempotency keys

Send `Idempotency-Key: <uuid>` (1–128 chars, starts alphanumeric, then
letters/digits and `. _ ~ : -`; exactly one header) on: order
placement, reservation creation, gift-card purchase, enquiry creation,
event booking, career application, admin payment refund, admin
gift-card issue and corporate orders.

- Generate one key per user intent (per checkout attempt), reuse it on
  every retry of that attempt (double-click, network retry, 504
  retry), and mint a fresh key when the user changes the order.
- Same key + same body replays the original response; same key +
  different body is 409 `IDEMPOTENCY_CONFLICT`. Keys are bound to the
  caller (account or guest), method and path, and expire after 24h.
  A concurrent duplicate while the first is still running also 409s —
  wait and retry with the same key rather than minting a new one.
- **Gift-card issue/corporate replays never re-show redemption
  secrets.** The secret is shown once in the first response and is
  never stored (only its HMAC hash + last 4). A replay returns the
  original card/batch with a `note` saying so; the recovery path is
  `POST /admin/gift-cards/:id/resend-delivery`, which emails a fresh
  secret (invalidating the old one). Frontend must capture/display
  the secret from the first response and warn the admin it won't be
  shown again.
- Admin refund also takes an `idempotencyKey` in the body DTO; a
  `FAILED` refund is not replayed forever — retrying it re-attempts.

## 6. Money, tax, pricing

- All money is **integer cents** in every payload (`totalCents`,
  `amountCents`, …). Never send prices; the server prices quote
  (`POST /public/orders/quote`) and checkout. Display formatting
  (currency, locale) comes from the restaurant profile
  (`RESTAURANT_CURRENCY`/`RESTAURANT_LOCALE` seeded defaults USD/en-US).
- Tax rate is **milli-percent**: `taxRateMilliPercent: 8875` = 8.875%.
  Tax = half-up rounding of `(subtotal − promo discount) × rate /
  100000`, computed per order. Don't recompute totals client-side for
  anything except a preview, and label previews as estimates — the
  quote response is the truth.
- Checkout stacking order is fixed: promo → gift card → loyalty
  points. Tip and delivery fee are added before gift/points; points
  redeem in whole blocks capped at the remainder.

## 7. Time and timezone

- Instants are ISO-8601 UTC in responses. Business dates are
  `YYYY-MM-DD`; wall-clock times (opening hours, slots) are interpreted
  in the restaurant timezone stored on the location record (seeded
  `America/New_York`; `RESTAURANT_TIMEZONE` is only the fallback —
  there is no per-request timezone negotiation). The frontend must
  render reservation/order times in the restaurant timezone, not the
  visitor's, and say so in the UI ("times shown in restaurant local
  time" — wording is a design decision, **UNVERIFIED**).
- Order `scheduledFor` **must carry an explicit UTC offset**
  (`2027-01-01T19:00:00-05:00`); a naive timestamp is a 400 naming the
  field. It must be ≥15 minutes ahead and ≤7 days ahead, and the
  kitchen must be open then; omit it for ASAP. Build it from the
  restaurant-timezone wall clock the user picked, with that zone's
  offset for that date (DST-aware), not the browser's offset.
- Reservation availability takes a business date + party size and
  returns slots; hold/deadline fields (`holdExpiresAt`) are UTC
  instants — count down against them, don't recompute.

## 8. Public cache, ETag, theme

Cached public GETs (12): `/public/menu`, `/public/menu/items/:slug`,
`/public/content/:key`, `/public/gallery`, `/public/faq`,
`/public/story`, `/public/press`, `/public/theme`,
`/public/restaurant`, `/public/private-dining`, `/public/catering`,
`/public/gift-cards/catalog`. They send `ETag`,
`Cache-Control: public, max-age=<ttl>, must-revalidate` and
`X-Cache: HIT|MISS` (TTL default 60s, menu capped at 30s because
availability is live, `/public/restaurant` cached for 30s,
catalogue routes 60s; config/theme admin writes invalidate the
restaurant entry, and suite/set-menu/add-on/catering/design admin
writes plus config changes invalidate the catalogue entries — a
gift-card config change also invalidates the restaurant entry).
Revalidation: unchanged payloads answer `304` with no body — treat
304 as "keep showing what you have". Browser `fetch` cannot set
`If-None-Match` manually (it is a forbidden header name and is
silently dropped), so in the browser rely on the HTTP cache /
Next.js fetch cache honouring `ETag` + `Cache-Control`; only
server-side fetches (Node) can send `If-None-Match: <etag>`
explicitly. The operator can lower every TTL (or disable storage
with 0) via `PUBLIC_CACHE_TTL_SECONDS`; the per-route caps above
are maxima, so always honour the returned `max-age`.
Content blocks are keyed: `GET /public/content/:key` accepts
`HOME`, `STORY`, `VISIT`, `LOYALTY`, `PRESS`, `PRIVACY`, `TERMS`,
`FOOTER` and `ANNOUNCEMENT` (announcement strip) — homepage, footer
and legal pages read these; an unknown key 404s. Requests carrying `Authorization`/`Cookie`
bypass the cache and get `private, no-store`, so don't attach tokens
to public reads. Admin writes invalidate immediately on the instance
that served them; other instances may serve stale until TTL expiry
(no Redis by design) — a just-edited menu item can lag up to ~30–60s
for guests.

Theme: `GET /public/theme` returns
`data: { active: { primary, secondary, accent, background, surface,
text, mutedText, headingFont, bodyFont, presetKey, version,
updatedAt }, presets: [{ key, name, theme }] }`. Colours are
uppercase `#RRGGBB`, safe to drop into CSS custom properties.
`presetKey` is `null` for admin custom colours. Presets:
`charcoal-gold` (default), `deep-green-gold`, `navy-copper`,
`burgundy-cream`, `slate-amber`, `forest-brass`. Admin reads
(`GET /admin/theme`, `settings.read`) additionally return
`fonts: { heading[], body[] }` allowlists; writes are
`PUT /admin/theme` (full theme, all seven colours + both fonts,
`settings.manage`) and `POST /admin/theme/preset/:key`.

Font loading is the frontend's job: the API only returns family names
from a fixed allowlist — heading: Playfair Display, Cormorant
Garamond, Fraunces, Lora, Libre Baskerville, Marcellus; body: Inter,
Jost, Montserrat, Work Sans, Source Sans 3, Karla. The web app must
load **all twelve** (or at least every family a preset/custom theme
can select) or a theme switch silently falls back. Adding a font =
allowlist change in `theme.validation.ts` **and** loading it in the
web app. Use `active.version`/`updatedAt` + ETag revalidation to pick
up theme changes without a hard refresh.

## 9. State machines (summary)

Invalid transitions return 409 `INVALID_STATE_TRANSITION` with
`details: { entity, from, to }` and a message listing allowed moves.
Drive buttons/steppers from these maps; don't invent states.

- **Order**: `NEW → ACCEPTED → PREPARING → READY → OUT_FOR_DELIVERY →
  DELIVERED` (delivery) or `READY → COLLECTED` (pickup);
  `CANCELLED` from `NEW|ACCEPTED|PREPARING` only. Payment status is
  separate (`UNPAID|PENDING|PAID|PAY_AT_PICKUP|REFUNDED|
  PARTIALLY_REFUNDED|FAILED|…`).
- **Reservation**: `PENDING → CONFIRMED → SEATED → COMPLETED`;
  `CANCELLED` from `PENDING|CONFIRMED`; `NO_SHOW` from `CONFIRMED`.
  A deposit-required booking starts `PENDING` with a 15-minute
  `holdExpiresAt`; unpaid holds expire and release the table.
  No-deposit bookings start `CONFIRMED`.
- **Event booking**: free/full logic aside — `WAITLISTED` when full,
  `PENDING_PAYMENT` for paid seats until payment succeeds →
  `CONFIRMED` → `ATTENDED` (check-in) or `NO_SHOW`; `CANCELLED` from
  `CONFIRMED|PENDING_PAYMENT|WAITLISTED|NO_SHOW`. Waitlist promotion
  moves a paid booking to `PENDING_PAYMENT` with a fresh hold.
- **Waitlist**: `WAITING → NOTIFIED → CLAIMED → SEATED`; `LEFT` from
  `WAITING|NOTIFIED|CLAIMED`; `EXPIRED|REMOVED` per map
  (`WAITING→NOTIFIED|LEFT|REMOVED|EXPIRED`,
  `NOTIFIED→CLAIMED|LEFT|EXPIRED|REMOVED`,
  `CLAIMED→SEATED|LEFT|EXPIRED`). Hold default 10 min, one extension
  of +5 min (both policy-configurable); claim/extend after the
  deadline fail — show the countdown from `holdExpiresAt`.
- **Payment**: `UNPAID|PENDING → PAID` (or `DEPOSIT_HELD` for
  reservation deposits, `PAY_AT_PICKUP`); `FAILED` can be retried;
  refunds move to `PARTIALLY_REFUNDED|REFUNDED`. Refund rows:
  `PENDING → SUCCEEDED|FAILED|CANCELLED` — only `SUCCEEDED` refunds
  count against the balance, `PENDING` reserves it.

## 10. Stripe payment flow

- The API creates the PaymentIntent server-side and returns
  `clientSecret` + `stub: boolean` (order/reservation-deposit/
  gift-card/event payment-intent endpoints; also embedded in create
  responses where a payment is due). The frontend confirms with
  Stripe.js/Elements using that `clientSecret`. The publishable key
  comes from the API: `GET /public/restaurant` carries
  `stripePublishableKey: string | null`, `paymentsEnabled: boolean`
  and `paymentsStub: boolean` (round 21C; owner sets
  `STRIPE_PUBLISHABLE_KEY` alongside the secret/webhook keys, same
  Stripe account/mode — production refuses a partial or
  mode-mismatched set). The three fields are a tri-state; handle all
  of it, never guess:
  - key non-null, `paymentsEnabled: true`, `paymentsStub: false` —
    real payments; initialise Stripe.js with the key.
  - key `null`, `paymentsEnabled: false`, `paymentsStub: true` —
    stub/demo (no secret configured; a publishable key set alone is
    withheld).
  - key `null`, `paymentsEnabled: false`, `paymentsStub: false` —
    misconfigured dev (secret without publishable; production
    refuses to boot): real intents exist but the browser cannot
    confirm them — show payments unavailable, never stub-confirm.
  The frontend needs no publishable-key config of its own.
- `stub: true` means demo mode (no Stripe keys configured): no real
  charge exists. Stub completion differs by flow: gift-card orders
  and event bookings have explicit `confirm-stub` endpoints, while
  orders and reservation deposits complete through
  `POST /payments/:id/confirm-status` (its response then carries
  `demoConfirmed: true`). There is no order/reservation
  `confirm-stub` route — do not invent one.
  Stub is hard-disabled in production and whenever real keys are set.
  Frontend should label stub mode clearly in non-production builds
  and never call `confirm-stub` when `stub` is false.
- **The browser result is never proof of payment.** A payment is only
  marked paid by the verified Stripe webhook or by
  `POST /payments/:id/confirm-status`, which re-reads the intent from
  Stripe server-side. After Stripe.js confirms, call confirm-status,
  then poll `GET /payments/:id/status` (`{ paymentId, purpose,
  status, amountCents, currency, stub, orderId, reservationId,
  giftCardId }`) until `PAID`/`DEPOSIT_HELD`/`FAILED` — webhook
  settlement is asynchronous and can lag or arrive out of order.
  Poll interval/backoff is a frontend choice (**UNVERIFIED**; a few
  seconds with a cap and a "we'll email you" fallback is sane).
  Purpose side effects (gift-card issuance, order confirmation,
  loyalty) run exactly once on settlement, whichever path wins.
- Refunds are admin-only (`POST /admin/payments/:id/refund`,
  `payments.refund`-gated — the sole refund gate for every
  purpose, orders included — idempotency-keyed). Only captured payments
  (`PAID`/`DEPOSIT_HELD`) can be refunded. The refund row starts
  `PENDING`; final state arrives via webhook (`charge.refunded` is
  authoritative). Admin UI must show refund-pending as its own state,
  not as money already returned. Chargebacks claw back like refunds
  and raise a staff-only alert email — nothing for the guest UI to do.
- Amounts/currency are verified server-side against the local payment
  on every webhook/confirm; the frontend cannot influence them.

## 11. Staff accept-invite page (required frontend route)

Invite emails link to **`${FRONTEND_URL}/staff/accept-invite?token=…`**
— the frontend must implement exactly this route or invites dead-end.
Token TTL is 3 days, single-use.

1. On load, `POST /public/staff-invites/validate { token }` →
   `{ email, firstName, lastName, roles[], expiresAt }` for the
   "you've been invited as …" screen. Invalid/used token → 400
   `TOKEN_INVALID`; expired → 400 `TOKEN_EXPIRED` ("ask an admin to
   resend"). Show those states distinctly.
2. Collect a new password (optional first/last name corrections) and
   `POST /public/staff-invites/accept { token, password, … }`. This
   flips the account `INVITED → ACTIVE`, marks email verified, and
   revokes all prior sessions/tokens. Response is
   `{ message, email, roles }` — **no tokens**; route to login.
3. Never log the token, put it in analytics, or keep it in the URL
   after accept (replace history). Resend is admin-side
   (`POST /admin/staff/:id/resend-invite`); the page itself cannot
   resend. The same `${FRONTEND_URL}` base is used for the other auth
   email links, which the frontend must also implement:
   `/reset-password?token=…` (1-hour token) and
   `/verify-email?token=…` (24-hour token), per
   `auth-email-tokens.ts`. Newsletter confirm/unsubscribe links use
   `PUBLIC_WEB_URL` (legacy alias `APP_URL`) instead and land on
   **`${PUBLIC_WEB_URL}/newsletter/confirm?token=…`** and
   **`/newsletter/unsubscribe?token=…`** — with `PUBLIC_WEB_URL` set
   to the frontend origin (the documented setup) the frontend must
   implement those two pages too, calling
   `POST /public/newsletter/confirm|unsubscribe { token }` and
   showing the result; they are required routes just like the three
   auth pages above.

## 12. Reviews and the verified badge

`POST /public/reviews` accepts optional `reservationCode` +
`reservationPhone`. The "verified visit" badge (`isVerified`) is
granted only when **all** hold: the reservation exists, is
`COMPLETED`, no verified review has claimed that code before, **and**
proof is presented — `reservationPhone` matches the booking phone, or
the signed-in account owns the reservation. Code alone (or a wrong
phone) still posts as an ordinary unverified review, does not burn
the one verified slot, and the response reveals nothing about whether
the code was valid — so the frontend must not promise the badge, only
offer the fields ("booked with us? add your reservation code and the
phone you booked with"). Reviews start `PENDING` (moderation); the
create response is `{ id, status, isVerified, message }`.
`POST /public/reviews/:id/helpful` counts once per account or guest
IP hash; repeats return `alreadyVoted: true`.

## 13. Rate limits

Per-IP throttling: global default 120/min (`THROTTLE_LIMIT` per
`THROTTLE_TTL_SECONDS`, default 60s); credential endpoints
(login/register/refresh/reset/verify/change-password) 10/min
(`AUTH_THROTTLE_LIMIT`); guest code endpoints (reservations/orders/
waitlist) 30/min; several public writes are tighter (newsletter/
contact 5–10/min, resume upload 5/min, promo validate and gift-card
balance 20/min, review create 10/min, export creation 10/min, payment
status/confirm-status 30/min — so payment polling faster than ~2s
will throttle itself). Health probes are exempt. Exceeding returns
429 `RATE_LIMITED` (login lockout is the separate 429
`ACCOUNT_LOCKED`, §2). Frontend: debounce
search/validate-as-you-type, never poll faster than a few seconds,
and back off on 429 instead of retrying immediately. The throttler
does emit headers (verified in the installed
`@nestjs/throttler`): `X-RateLimit-Limit` / `-Remaining` / `-Reset`
on responses and `Retry-After` (seconds) on 429, with `-auth`
suffixed variants (`X-RateLimit-Limit-auth`, `Retry-After-auth`, …)
for the credential limiter; all are in CORS `exposedHeaders` so
browser JS can read them cross-origin. They are not declared in
OpenAPI (§17), so read them off the raw response.

## 14. File uploads

- Admin media: `POST /admin/media/upload` (`uploads.create`),
  multipart, field name `file`, plus optional `altText`/`credit`
  (≤300 chars). One file per request. Images (JPEG/PNG/WebP/GIF) and
  PDF; the real type is sniffed from magic bytes — renaming a file
  doesn't fool it, and a mismatched/unsupported type is rejected.
  Size cap `MAX_UPLOAD_MB` (default 10 MB; the interceptor hard-caps
  at 10 MB regardless of a larger env value). Metadata (EXIF etc.)
  is stripped server-side. Served back via `GET /public/media/:id/file`.
- Career resume: `POST /public/careers/resume-upload`, multipart
  `file`, **PDF only, 5 MB cap** (tighter than media), returns an
  asset id to reference in `POST /public/careers/applications`.
  The uploaded asset **expires after 24 hours** and is single-use —
  upload at apply time, don't cache the id across sessions. Private — downloadable only by
  admin (`GET /admin/careers/applications/:id/resume`).
- Multipart limits are tight (≤10 fields, ≤12 parts, 4 KB/field) —
  send only the documented fields. Storage driver is local disk;
  `STORAGE_DRIVER=s3` is not wired and uploads fail loudly (503)
  until it is. JSON body cap is `BODY_LIMIT_KB` (default 1024 KB).

## 15. Real-time: none — poll

There is **no WebSocket gateway and no SSE endpoint** in this API
(no socket.io/`@Sse`/`text/event-stream` producer in `src/`; the
compression middleware merely excludes that content type). Order
tracking, kitchen queue, waitlist position, dashboard and payment
settlement are all poll-based: re-GET the resource (guest track/
lookup with code+phone, admin lists, payment status). Keep polling
inside the rate limits (§13) and stop at terminal states (§9).
Poll cadence per screen is a frontend decision (**UNVERIFIED**).

## 16. Environment the frontend needs

Verified from `.env.example` / env schema (API-side values the
frontend deployment must agree with):

| Variable | Side | Notes |
|---|---|---|
| API base URL | frontend | e.g. `http://localhost:4000` + `/api/v1`. Name is frontend's choice (**UNVERIFIED**, e.g. `NEXT_PUBLIC_API_URL` if Next.js). |
| `FRONTEND_URL` | API | Base for invite/auth email links; must equal the deployed frontend origin or §11 links break. |
| `CORS_ORIGINS` | API | Must list the frontend origin exactly (scheme+host+port, no path, no `*`). |
| Stripe publishable key | API → frontend | Served as `stripePublishableKey` on `GET /public/restaurant` (§10); owner sets `STRIPE_PUBLISHABLE_KEY` on the API, matched to its Stripe account/mode. No frontend key config. |
| `API_PUBLIC_URL` | API | Public API origin used in generated links. |

Everything else (`DATABASE_URL`, `JWT_*`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, SMTP/Twilio, storage) is server-only and must
never reach the frontend bundle. Currency/locale/timezone/brand come
from API payloads at runtime, not frontend env.

## 17. Typed generation status and remaining OpenAPI gaps (ranked)

Measured on the committed snapshot (round 56): **379
operations, 632 component schemas** (248 after round 22; 631
before round 56 added `JobStatusDto`), 183
operations with request bodies. Request DTOs are typed, and
responses are now **fully typed**: **375 of the 375 JSON success
responses** declare a typed envelope (`allOf` over
`SuccessEnvelopeDto` with an exact `data` DTO); **0** still
declare only the generic `SuccessEnvelopeDto`. The other 4
operations are non-JSON file downloads (career-application
resume, newsletter export, export download, public media file)
with no JSON success body. Generate the client from the snapshot
for every JSON endpoint — no hand-written response types are
needed. How it got there: 29 typed after rounds 21B–22B
(auth/payments, public reads, checkout/guest flows), **+39**
account/dashboard/reports in round 23 (→ 68), **+292** admin in
round 24 (→ 360), and the **last 15** generic declarations typed
in round 25 (→ 375/375).

Also closed in rounds 25–28 and 36:

- **Error `details` variants**: `ErrorEnvelopeDto.details` now
  declares a `oneOf` — validation array
  (`ValidationErrorDetailDto[]`, `{ field, messages[] }`),
  field-tied object (`FieldErrorDetailDto` plus extra context
  keys), and field-less conflict/context object
  (`ConflictErrorDetailDto` plus extra keys, never carrying
  `field`). Discriminate on array-vs-object and presence of
  `field` (§1).
- **Error `x-request-id` header** (round 25): all **4,525**
  declared error responses (4xx/5xx) declare the `x-request-id`
  response header, matching the runtime.
- **Success `x-request-id` header** (round 27): post-processing
  merges the same header into every success response alongside
  any cache headers — **379/379** success responses (including
  the 4 file downloads) and **12/12** `304`s declare it, so
  `x-request-id` is declared on **4,916/4,916** responses. It
  matches the envelope `requestId` when an envelope is present;
  304s and file downloads have no envelope.
- **Scalar formats/patterns** (round 26): **134** annotations
  added — `email` ×33, `uri-reference` ×32, `date-time` ×13,
  `date` ×12, `HH:MM` pattern ×42, promo-code pattern ×2.
  Masked emails, unvalidated URLs and guest codes are
  deliberately left unannotated.
- **Request-body examples** (rounds 27–28): **183 of 183**
  request bodies carry field examples and **every field is
  exemplified** (round 27 reached 69/183 with 14 high-value
  public endpoints fully exemplified; round 28 completed the
  rest). All 183 assembled example bodies pass their Zod
  schemas, so an example in the snapshot is a payload the API
  actually accepts.
- **Request integer typing** (round 36): every request `*Cents`
  field is now declared `integer` with its minimum/maximum (57
  scalar fields, plus `amountOptionsCents` as an array of integers
  and the `minAmountCents` query parameter) — previously 42 were
  `number`/`object` even though runtime Zod validation requires
  whole cents, so a generated client typed `tipCents: 10.5` and the
  API 400'd it. The same fix covers the other whole-number request
  fields (`quantity`, `seats`, `partySize`, `pointsToRedeem`,
  `*Minutes`, `percentOff`, `sortOrder`, …) and declares
  `nullable: true` where null is accepted. Genuinely fractional
  fields (card-fee/commission/shift percents, `deliveryRadiusMiles`,
  latitude/longitude) remain `number`. No `int64` format is needed:
  the largest bound is 1,000,000,000 cents, inside int32.

Already fixed earlier (rounds 21A + 22C), for reference:
public-cache routes declare `ETag`/`X-Cache`/`Cache-Control` on
200 + 304 and the `If-None-Match` request header; CORS
`exposedHeaders` includes them plus `x-request-id` and
`Content-Disposition`; every `@Headers` parameter (8 sites) is
declared exactly once, optional; `Idempotency-Key` is declared
once, optional, on all 9 idempotent routes; `authorization` is
optional on public order create/quote and reservation create;
a relative `servers: [{ url: "/" }]` is declared — paths already
include `/api/v1`, so do not append it again. Parameter examples
are complete (588/588 at this re-check; 584/584 in round 29A;
request-body examples 183/183,
rounds 27–28).

**Remaining gaps** — none of these block typed generation; they
affect polish/ergonomics only:

1. **Remaining plain scalars**: after round 26's 134
   format/pattern annotations, some scalar fields still carry
   no `format`/`pattern` — e.g. `phone`/`guestPhone`, reference
   and pickup codes, and hex colours are plain `string`, and
   money (`*Cents`, request and response) / `taxRateMilliPercent`
   are plain `integer` with the unit only in the field name
   (round 36 closed the request side — see above). A few
   payloads are free-form JSON by design (`settings`, profile
   `seo`/`socialLinks`, content-block `data`, export `filters`):
   generated types are `Record<string, unknown>`, so the frontend
   must narrow them defensively. Validate/display
   these per this guide (§§ on integer cents, phone proof,
   restaurant-timezone rendering) rather than trusting a
   generated branded type. Nullable fields are declared
   (`nullable: true`) in the typed DTOs; absent-vs-null still
   follows §1 (optional fields may be absent, never assume
   `null` unless the schema says nullable).
2. **Undeclared runtime headers**: `x-request-id` is now
   declared on every response (round 27), but `x-api-version: v1`
   and the rate-limit headers the runtime sends (§13) are still
   undeclared in OpenAPI. Read those headers directly; do not
   expect the generated client to surface them.
Keep re-checking generated types whenever
`npm run docs:openapi:check` flags a snapshot change — the
snapshot, not this guide, is the machine-readable contract.
