# Template Reuse Guide — new restaurant client from this codebase

This API ships as the **Ember & Oak** demo, but every client-specific
value in code paths (brand name, reference-code prefix, timezone,
currency, mail/seed addresses) resolves from configuration
(`src/config/brand.ts`, validated in `src/config/env.schema.ts`).
Rebranding a new client is **env + seed + admin settings**, not code
edits. Work through this checklist top to bottom; items marked
**before first seed** cannot be fixed by re-seeding later (the seed
is non-destructive: existing rows are preserved with `update: {}`).

## 1. Brand environment variables (before first seed)

Copy `.env.example` to `.env` and set:

| Variable | Default (demo) | Notes |
|---|---|---|
| `RESTAURANT_NAME` | `Ember & Oak` | Display name in emails, SMS, Stripe descriptions, exports, Swagger title, seed profile |
| `RESTAURANT_CODE_PREFIX` | `EO` | Reference codes: `EO-RES-1042`, `EO-ORD-…`, `EO-GIFT-…`, `EO-APP-…`, `EO-PD/CAT/CORP/MSG/EVT/RSVP-…`. 2–6 letters/digits, starts with a letter |
| `RESTAURANT_TIMEZONE` | `America/New_York` | IANA zone; fallback when a location/profile row has none (reports, dashboard, quiet hours, loyalty birthdays, gift-card expiry) |
| `RESTAURANT_CURRENCY` | `USD` | ISO 4217; money formatting symbol + order-quote currency |
| `RESTAURANT_LOCALE` | `en-US` | BCP-47 locale for money formatting |
| `RESTAURANT_DOMAIN` | `emberandoak.com` (demo only) | Bare domain; derives default seed/mail addresses (below). Unset on a rebranded deployment it derives a `<brand>.example.com` placeholder — never the demo domain — until you set the real one |

Derived automatically when left unset (explicit values always win):
`SEED_OWNER_EMAIL=owner@<domain>`, `SEED_OWNER_NAME="<name> Owner"`,
`SEED_DEMO_CUSTOMER_EMAIL=demo@<domain>`,
`MAIL_FROM="<name> <no-reply@<domain>>"`,
`STRIPE_CURRENCY=<currency lowercased>`.

Invalid brand values (bad prefix/timezone/currency/domain) fail boot
with a field-level message — fix the env, don't patch code.

### Changing the code prefix on a live database

Safe, with one visible effect: **new** codes use the new prefix and
their sequences restart at 1000 under it. Existing codes keep working
forever — lookups are exact-string, sequence allocation only scans
the current prefix, and the guest-code attempt limiter buckets any
prefix shape (legacy `EO-…` and new alike). Set the prefix before
launch anyway so guests never see two brands.

### Currency caveat

Money is integer minor units ("cents") everywhere. A currency with a
different minor-unit exponent (zero-decimal JPY/KRW, three-decimal
KWD) needs a code change to the `/100` formatting and pricing
assumptions — do not just set `RESTAURANT_CURRENCY=JPY` and launch.
Two-decimal currencies (USD, GBP, EUR, BDT, …) work via env alone.
Also set the profile/location currency in admin (step 4) to match.

## 2. Seed identity (before first seed)

The seed reads the same `RESTAURANT_*` vars, plus optional overrides:

| Variable | Default |
|---|---|
| `SEED_OWNER_EMAIL` / `SEED_OWNER_NAME` | derived (above) — the real owner login |
| `SEED_CONTACT_EMAIL` | `hello@<domain>` (profile + location + notification staff inbox) |
| `SEED_LOCATION_SLUG` | `ember-and-oak-nyc` for the demo brand, else slugified restaurant name |
| `SEED_CITY` | `New York` |
| `SEED_DEMO_CUSTOMER_EMAIL` | `demo@<domain>` |
| `SEED_*_PASSWORD` (owner/demo/manager/host/kitchen/staff) | unset = random, printed once at creation; production seed refuses unless `SEED_ALLOW_PRODUCTION=true` **and** every password is set (12+ chars) |

Staff seed emails derive from the domain (`manager@<domain>`,
`host@<domain>`, `kitchen@<domain>`, `staff@<domain>`) and employee
codes from the prefix (`EO-001` → e.g. `CB-001`). Notification
templates seed with a `{restaurantName}` placeholder that renders the
configured name at send time.

### Seed content you must replace (sample data)

The seed dataset is a labelled sample. Before launch, replace via
Admin (preferred) or by editing `prisma/seed.ts` **before** the first
seed on the client database:

- [ ] Profile copy: tagline, description, cuisine, price range, logo/hero image URLs, phone, social links, SEO title/description
- [ ] Location: street address, state, postal code, country, phone, parking/transit/accessibility notes (sample NYC values ship)
- [ ] Opening hours, service periods, areas/tables/combinations
- [ ] Tax configuration (ships as sample NYC 8.875%) and fees (delivery)
- [ ] Menu: sections, dishes, prices, photos, dietary/allergen tags (sample dishes; on a rebranded seed the demo-brand names are neutralised automatically, e.g. "Signature Steak")
- [ ] Gift-card designs (ships "House Classic" on a rebranded seed), set menus, private-dining suites/packages
- [ ] Events, FAQs, team members, careers roles, reviews (128 sample reviews — delete/replace; never present as real)
- [ ] Loyalty demo account/points, sample waitlist parties
- [ ] Demo customer account: change its password or delete it; rotate or remove sample staff accounts you don't use

## 3. Core environment (every deployment)

- [ ] `DATABASE_URL` — client's own PostgreSQL (direct, non-pooled string; see `docs/deployment/README.md`)
- [ ] `JWT_ACCESS_SECRET` — long random, unique per client (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
- [ ] `GIFT_CARD_HMAC_SECRET` — long random, unique per client, **required in production**; rotating it invalidates outstanding gift-card redemption secrets, so set it once before selling cards
- [ ] `NODE_ENV=production`, `PORT`, `API_PUBLIC_URL`, `FRONTEND_URL`
  — boot fails in production if `FRONTEND_URL` is missing or not a
  public https URL (reset/verify/invite links are built from it);
  `API_PUBLIC_URL`, when set, must likewise be public https (not
  http, not localhost/127.0.0.1) or be left unset
- [ ] `CORS_ORIGINS` — exact frontend origin(s), https in production;
  boot fails if any origin is localhost/loopback or http (the
  `http://localhost:3000` dev default must never reach production)
- [ ] `TRUST_PROXY` — hop count behind the client's load balancer (`1` typical), never `true` in production
- [ ] `NEWSLETTER_TOKEN_SECRET` (optional; falls back to JWT secret) and `PUBLIC_WEB_URL` if newsletter links differ from `FRONTEND_URL` — in production `PUBLIC_WEB_URL`/`APP_URL`, when set, must be public https (not http, not localhost) or boot fails; leave unset if unused. Same for `S3_ENDPOINT`/`S3_PUBLIC_BASE_URL` when set: https required in production, or boot fails

## 4. Branding & admin settings (after first seed)

Env names the deployment; the database drives what guests see. Log in
as owner and set, under Admin → Restaurant config / Content /
Settings:

- [ ] Restaurant profile: name, tagline, logo, hero, contact email/phone, **currency, locale, timezone** (must match env)
- [ ] Location(s): name, slug, address, timezone, hours, special dates, walk-in wait
- [ ] Site identity setting (`site.identity`): restaurant name + tagline shown by the frontend
- [ ] **Theme** (Admin → Settings → Theme, or the API below): the seed
  ships the charcoal/gold/cream house theme; pick a preset or
  set the client's own colours/fonts before launch (see "Theme" below)
- [ ] Notification settings (`notifications.config`): quiet-hours timezone, `staffEmail` (staff inbox for `contact.received` and serious `payment.alert` emails; falls back to the restaurant profile email)
- [ ] Notification templates (Admin → Notifications): review every subject/body; `{restaurantName}` is substituted automatically, other placeholders (`{code}`, `{name}`, …) are per-event — test-send each channel. Keep SMS templates within the 6-segment cap (longer sends are refused, not truncated)
- [ ] Policies: reservation/cancellation policy text, deposit rules, dress code, children policy
- [ ] Ordering/loyalty/gift-card/enquiry config settings: fees, points, amounts, SLA hours
- [ ] Content blocks: announcement, hero, story — and the legal blocks (step 6)
- [ ] Feature flags: online ordering, waitlist SMS, corporate gift cards

### Theme (colours + fonts, no code edit)

The active theme is one `site.theme` setting row, seeded with the
Charcoal + Gold default; re-seeding never overwrites an admin's theme
(`update: {}`). Guests read it from `GET /api/v1/public/theme`
(active colours/fonts, `presetKey`, `version`, `updatedAt`, plus the
preset catalogue; ETag/304 cached, admin writes invalidate at once
on that instance). Admins use:

- `GET /api/v1/admin/theme` (`settings.read`) — active theme, presets,
  heading/body font allowlists.
- `POST /api/v1/admin/theme/preset/:key` (`settings.manage`) — one-click
  preset: `charcoal-gold` (default; legacy `ember-classic` input still accepted), `deep-green-gold`, `navy-copper`,
  `burgundy-cream`, `slate-amber`, `forest-brass`
  (`src/modules/theme/theme.presets.ts`).
- `PUT /api/v1/admin/theme` (`settings.manage`) — full custom theme:
  `primary`, `secondary`, `accent`, `background`, `surface`, `text`,
  `mutedText` (each `#RRGGBB`) + allowlisted `headingFont`/`bodyFont`.
  Clears the preset marker (`presetKey: null`); writes are audit-logged.

For a new client, applying a preset or one custom `PUT` is the whole
rebrand of colours/fonts — do not edit `theme.presets.ts` per client
unless you are adding a preset for every future client.

## 5. Domain & integrations (client's own accounts/keys)

- [ ] Domain + DNS: `api.<client-domain>` → API host, TLS on; frontend domain → `FRONTEND_URL`/`CORS_ORIGINS` (both must be the public https addresses in production — a missing/http/localhost value fails the boot, see §3)
- [ ] **Stripe** (client's account): `STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (all three, same account/mode — production refuses to boot on a partial set or a test/live mismatch; the publishable key is served to the browser via `GET /public/restaurant` for Stripe.js, the other two stay server-only); register webhook endpoint `https://api.<domain>/api/v1/payments/stripe/webhook`; confirm `STRIPE_CURRENCY` matches `RESTAURANT_CURRENCY`; test keys first, then live. All three empty still boots, but in production stub payments are hard-disabled, so payments are disabled (no payment can be taken) until Stripe is configured — stub/demo mode exists only outside production; never launch expecting payments without the keys
- [ ] **Email/SMTP**: `SMTP_HOST/PORT/SECURE/USER/PASS`, `MAIL_FROM` on a domain the client controls with SPF/DKIM/DMARC set up, or mail lands in spam. Empty host = log-only
- [ ] **SMS/Twilio**: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` (client's number, A2P registration where required). Empty = log-only
- [ ] **Storage**: `STORAGE_DRIVER=local` + persistent `UPLOAD_DIR` volume works today. `s3` is **not wired yet** — selecting it makes uploads fail loudly (503) until an S3 client is added behind `StorageService`; don't promise S3 to a client yet. `MAX_UPLOAD_MB` as needed
- [ ] Optional: `SENTRY_DSN` (hook only, no SDK bundled), `METRICS_ENABLED`, `LOG_LEVEL`, `SWAGGER_ENABLED` (off in production unless explicitly `true`)

## 6. Legal & trust content (owner-supplied, never invented)

- [ ] Privacy Policy and Terms content blocks (ship as unpublished placeholders)
- [ ] Press quotes/awards (ship as placeholder — only publish real, attributable quotes)
- [ ] Gift-card terms (expiry/refund wording must match `giftcards.config`), cancellation/no-show policy, allergen disclaimer, accessibility statement
- [ ] Cookie/consent copy on the frontend; marketing consent defaults are off in the API — keep them that way

## 7. Go-live verification (run all, in order)

```bash
npm ci
npm run db:generate           # Prisma client first: typecheck/build need it
npm run typecheck
npm run lint
npm test                      # full unit suite must be green
npm run build
npm run docs:openapi:check    # committed OpenAPI snapshot is not stale
npm run db:migrate            # prisma migrate deploy, client's DATABASE_URL
npm run db:seed               # first boot only; save printed passwords
npm start                     # or the host's start command
```

Then against the running API:

```bash
curl -s https://api.<domain>/health/live
curl -s https://api.<domain>/health/ready
curl -s https://api.<domain>/api/v1/public/restaurant   # brand/profile guests see
```

Manual smoke checklist:

- [ ] Owner login works; demo/sample accounts rotated or removed
- [ ] Create a reservation → code uses the client prefix (e.g. `CB-RES-1000-…`), confirmation email/SMS shows the client name
- [ ] Place a test order + Stripe test payment → webhook received, order paid, refund works
- [ ] Buy + redeem a gift card; enquiry, waitlist, careers application codes all carry the client prefix
- [ ] Password-reset and verification emails arrive from `MAIL_FROM` with the client name, links point at the client frontend
- [ ] Dashboard/reports "today" matches the restaurant timezone; amounts show the client currency
- [ ] No demo content visible anywhere public (sample reviews, NYC address, placeholder legal/press)

## If you extend the template (naming conventions)

Keep new code shaped like the existing code so the next client
inherits it cleanly (full map: `docs/architecture/project-structure.md`):

- **Validation naming:** each module's runtime input checks live in
  `src/modules/<module>/<module>.validation.ts` (Zod schemas, strict
  unknown-key rejection, exact field-level errors), run through
  `ZodValidationPipe` from `src/common/validation/`. A large module
  may add a topic-named second file (e.g.
  `reservations/reservation-notes.validation.ts`); the one historical
  exception is `promotions/promo-validation.ts` (promo maths +
  validation). `health/` takes no input and `reports/` reuses the
  dashboard date-range validation, so neither has a validation file.
  Shared pieces: `src/common/validation/zod-helpers.ts` (IDs, cents,
  phones, list queries) and `header-validation.ts` (Idempotency-Key,
  guest phone headers). `src/config/env.schema.ts` keeps its name on
  purpose: it validates server settings, not request data.
- **DTOs** (`.dto.ts`) are Swagger documentation shapes only; the
  validation file is the real runtime check. Big DTO sets split into
  a `dto/` folder with an `index.ts` barrel (`menu/dto/`,
  `restaurant-config/dto/`, `auth/dto/`).
- **Utils:** pure helpers used by several modules live in
  `src/common/utils/<name>.util.ts` (`money`, `security`,
  `state-machine`, `request-context`, `authenticated-user`,
  `shutdown`) — no Nest, no database. A helper used by one module
  stays in that module (e.g. `orders/pricing.ts`,
  `auth/password.util.ts`). Nest framework pieces keep their own
  folders (`guards/`, `filters/`, `pipes/`, `decorators/`,
  `interceptors/`, `middleware/`, `cache/`) and never move to `utils/`.
- **Split services:** large modules split by job —
  `<module>-admin/-queries/-commands.service.ts`, `<module>.facade.ts`,
  `*.commands.ts`, `*.types.ts` — with the original
  `<module>.service.ts` re-exporting the public names, so imports
  elsewhere never change.

## Intentionally NOT configurable

These look brand-flavoured but are internal constants — leave them:

- HMAC/hash domain strings (`ember-oak:gift-card-hmac:v1`,
  `ember-oak:review-helpful-ip:v1`) and the observability
  `Symbol.for('ember-oak.http-counted')`: changing them invalidates
  existing gift-card hashes / review-vote dedupe for no guest-visible
  benefit.
- Prisma schema defaults (`America/New_York`, `USD`/`usd`): only
  apply to rows created without values; seed + admin set real values.
- Sample seed dish/design names (demo brand only; neutralised on a rebranded seed):
  content, replaced per step 2 — not code paths.
