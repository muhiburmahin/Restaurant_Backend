# Owner Handover — Ember & Oak Restaurant Backend

> Simple guide for the owner. English first, then Bengali (বাংলা) in short.
> Full technical detail: `../README.md`, `deployment/README.md`,
> `deployment/backup-rollback.md`, `TEMPLATE-REUSE-GUIDE.md`,
> `architecture/project-structure.md`, `api/README.md`.

---

## 1. What was built / কী তৈরি হয়েছে

**English**

- This is the **backend (server) only** for one restaurant. There is no
  website/frontend in this package. The frontend is a separate app; it
  talks to this API over HTTPS.
- Technology: **NestJS + TypeScript + Prisma + PostgreSQL**. **npm only**
  (made for Windows). No Redis, no queue server — low cost, one small
  server is enough.
- Size today: **379 routes** (377 under `/api/v1` + 2 health checks),
  **26 feature modules**, database schema **94 models / 47 enums**,
  migrations `0001`–`0007`.
- Guests can: see menu, restaurant info, gallery/FAQ/story, book a table
  (availability, deposit, change/cancel, waitlist), order online, use
  promotions and gift cards, join loyalty, book events, ask for private
  dining/catering, write reviews, apply for jobs, contact, subscribe to
  newsletter. A guest needs only **name + phone**; email is optional.
- Customers with an account can: see/change/cancel their own bookings
  and orders, reorder, see loyalty points, edit profile, delete account.
- Admin can manage almost everything: dashboard, reservations, orders,
  payments/refunds, menu, restaurant settings (profile, locations,
  hours, policies, tax/fees, areas/tables), content, media, promotions,
  gift cards, loyalty, enquiries, events, reviews, careers, customers,
  staff + roles/permissions, **theme (colours/fonts)**, notifications,
  reports, exports, audit logs.
- Safety built in: strong password hashing (Argon2id), rotating login
  tokens, deny-by-default permissions (53 keys; nobody gets access
  unless given), exact field-level validation errors, rate
  limiting, double-booking blocked inside PostgreSQL itself,
  Stripe webhook handling.
- Without real keys it still runs safely: outside production Stripe
  is a labelled stub (no real charge); in production stub payments
  are hard-disabled, so empty Stripe keys mean payments are disabled
  until Stripe is configured. Email/SMS = log only. Nothing fake is
  charged or sent.
- Checked by **1,752 automated tests (171 suites)**; typecheck, lint,
  build and the OpenAPI snapshot (379 operations / 632 schemas) are clean.
  Every JSON success response is now typed in OpenAPI (375/375), so the
  frontend can generate its client types from the snapshot instead of
  hand-writing them; error responses also declare their `details`
  shapes, every response (4,916: success, 304 and error alike)
  declares the `x-request-id` header, and all 183 of 183 request
  bodies carry field examples — every field exemplified, with the
  assembled examples proven against their Zod schemas — and all
  584 of 584 parameters carry examples too.
- Good to know: admin gift-card issue / corporate orders accept an
  `Idempotency-Key` header, so a retry never issues twice (a replay
  never shows the secret code again — it is shown once only). Serious
  payment problems email staff automatically (`payment.alert`; set the
  inbox as `staffEmail` in `notifications.config`, else the restaurant
  profile email is used). SMS messages are capped at 6 segments, so a
  too-long template is refused instead of sending an expensive SMS.
  Order `scheduledFor` must include a timezone offset (for example
  `2027-01-01T19:00:00-05:00`). Export creation is limited to
  10/minute and export files are sent `private, no-store` (browsers
  must not cache them).
- Birthday points catch up: if the server was down, a birthday in the
  last 7 days still gets that year's points (older than 7 days, no).
- Slow email/SMS no longer causes duplicate notifications; a test
  email that fails for a short time is queued and sent again.

**বাংলা (সংক্ষেপে)**

- এটা শুধু **backend (সার্ভার)** — একটা রেস্টুরেন্টের জন্য। ওয়েবসাইট/frontend
  এই প্যাকেজে নেই, সেটা আলাদা অ্যাপ।
- প্রযুক্তি: **NestJS + TypeScript + Prisma + PostgreSQL**, শুধু **npm**
  (Windows-এর জন্য)। Redis/queue নেই, তাই খরচ কম।
- এখন আছে: **379টা route, 26টা module**, ডাটাবেসে 94টা model।
- গেস্ট মেনু দেখতে, টেবিল বুক করতে, অর্ডার করতে, গিফট কার্ড/লয়ালটি ব্যবহার
  করতে পারবে — শুধু **নাম + ফোন** লাগবে, ইমেইল optional।
- Admin থেকে প্রায় সবকিছু চালানো যায়: বুকিং, অর্ডার, মেনু, সেটিংস,
  staff, **theme (রং/ফন্ট)**, রিপোর্ট ইত্যাদি।
- আসল key না দিলে Stripe-এ টাকা কাটবে না, ইমেইল/SMS শুধু log হবে — নিরাপদ।
- যাচাই: **1,752টা automated test (171 suite)** পাস; 379টা route,
  OpenAPI-তে 632টা schema, সব JSON success response typed (375/375) —
  frontend এখন snapshot থেকে type generate করতে পারবে।
- Gift card issue-তে `Idempotency-Key` দিলে retry-তে দুইবার issue হবে না
  (secret code একবারই দেখায়)। Payment-এ বড় সমস্যা হলে staff-কে
  automatically email যাবে (`staffEmail` সেটিং)। SMS সর্বোচ্চ 6 segment।
  Order-এর `scheduledFor`-এ timezone offset লাগবে। Export মিনিটে
  সর্বোচ্চ 10টা, আর browser cache করবে না (`private, no-store`)।
- সার্ভার বন্ধ থাকলে গত 7 দিনের birthday-র points পরে দেওয়া হয়
  (7 দিনের বেশি পুরনো হলে নয়)। ধীর email/SMS-এ duplicate
  notification যাবে না; test email সাময়িক fail হলে queue থেকে
  আবার পাঠানো হয়।

---

## 2. How to run on Windows, step by step / Windows-এ চালানো

**English**

You need: **Node.js 20 or newer**, and a **PostgreSQL database**.
Easiest database: install **Docker Desktop**, then one command starts
PostgreSQL with settings that already match `.env.example`.
(Neon/Supabase free database or your own PostgreSQL also works — only
`DATABASE_URL` changes.)

Open PowerShell (or cmd) **inside this folder** — the folder that has
`package.json` — and run:

```powershell
docker compose up -d        # start local PostgreSQL (skip if you use Neon)
npm install
copy .env.example .env
```

Now open `.env` in Notepad/VS Code and set at least:

- `DATABASE_URL` — already correct for the Docker option. Change it only
  if you use your own PostgreSQL/Neon/Supabase.
- `JWT_ACCESS_SECRET` — empty on purpose; you must fill it. Generate one:

  ```powershell
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```

  Copy the output into `.env` as the value. The app will not start
  without it, and the error message names the wrong variable exactly.

Then:

```powershell
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
npm run start:dev
```

- **Watch the seed output and save the passwords it prints — shown once
  only** (see section 3).
- Open in browser: API `http://localhost:4000/api/v1`,
  docs (Swagger) `http://localhost:4000/api/docs`,
  health `http://localhost:4000/health/live` and `/health/ready`.
- Stop the server: `Ctrl + C`. Stop the database: `docker compose down`
  (data stays; `docker compose down -v` **deletes** local data).
- If PowerShell says "running scripts is disabled", use `npm.cmd` /
  `npx.cmd`, or use cmd instead.
- If `npx prisma generate` cannot download Prisma engines on your
  network, add this line to `.env` and retry:
  `PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma`
- Useful commands later: `npm run build` then `npm run start`
  (production mode), `npm test` (unit tests, no database needed),
  `npm run typecheck`, `npm run lint`, `npm run db:studio`
  (see/edit database in browser).

**বাংলা (সংক্ষেপে)**

1. লাগবে **Node.js 20+** আর **PostgreSQL**। সবচেয়ে সহজ: **Docker Desktop**
   install করে `docker compose up -d` — ডাটাবেস তৈরি।
2. এই ফোল্ডারে PowerShell খুলে: `npm install`, তারপর
   `copy .env.example .env`।
3. `.env` খুলে `JWT_ACCESS_SECRET` বসান (উপরের `node -e ...` কমান্ডে তৈরি
   হয়)। Docker ব্যবহার করলে `DATABASE_URL` বদলাতে হবে না।
4. তারপর: `npx prisma generate` → `npx prisma migrate deploy` →
   `npx prisma db seed` → `npm run start:dev`।
5. **Seed-এর সময় ছাপা password গুলো সঙ্গে সঙ্গে লিখে রাখুন — একবারই দেখায়।**
6. ব্রাউজারে খুলুন: `http://localhost:4000/api/docs` (সব API-র তালিকা)।
7. বন্ধ করতে `Ctrl + C`। PowerShell npm আটকালে `npm.cmd` ব্যবহার করুন।

---

## 3. Admin accounts / Admin অ্যাকাউন্ট

**English**

Seed creates these logins. **There are no default/known passwords.**
Each password comes from `.env` (`SEED_*_PASSWORD`) if you set it,
otherwise it is generated randomly and **printed once** during seed.

| Role | Email | Password |
|---|---|---|
| Owner (full access) | `owner@emberandoak.com` | `SEED_OWNER_PASSWORD`, else printed once |
| Manager | `manager@emberandoak.com` | `SEED_MANAGER_PASSWORD`, else printed once |
| Host | `host@emberandoak.com` | `SEED_HOST_PASSWORD`, else printed once |
| Kitchen | `kitchen@emberandoak.com` | `SEED_KITCHEN_PASSWORD`, else printed once |
| Staff | `staff@emberandoak.com` | `SEED_STAFF_PASSWORD`, else printed once |
| Demo customer | `demo@emberandoak.com` | `SEED_DEMO_CUSTOMER_PASSWORD`, else printed once |

- Emails change automatically if you rebrand (section 5):
  `owner@<your-domain>` etc.
- Lost a password? Re-running seed will **not** print or reset it
  (existing accounts are never touched). Use the forgot-password flow,
  or reset it directly in the database.
- Re-running seed is safe: your edited settings, prices, passwords and
  roles are preserved.
- **Before real launch:** change/remove the demo customer and any sample
  staff accounts you do not use.
- Production seed is refused unless `SEED_ALLOW_PRODUCTION=true` **and**
  every `SEED_*_PASSWORD` is set (12+ characters). After seeding
  production once, remove those values from the host.

**বাংলা (সংক্ষেপে)**

- Owner: `owner@emberandoak.com`; আরও আছে manager/host/kitchen/staff আর
  demo customer — উপরের টেবিলে সব আছে।
- **কোনো জানা/default password নেই।** `.env`-এ না দিলে seed-এর সময়
  random password তৈরি হয়ে **একবার ছাপা হয়** — লিখে রাখুন।
- Password হারালে seed আবার চালালে ফেরত পাবেন না; forgot-password
  ব্যবহার করুন।
- আসল launch-এর আগে demo/sample অ্যাকাউন্ট বদলে ফেলুন বা মুছে দিন।

---

## 4. Change theme (colours + fonts) / Theme বদলানো

**English**

No code edit needed. The theme is one setting in the database; guests
read it from `GET /api/v1/public/theme`. Log in as owner/admin with
`settings.manage` permission, then use the admin theme screen (frontend)
or these API calls:

- See current theme + presets + allowed fonts:
  `GET /api/v1/admin/theme`
- One-click preset (6 ready-made):
  `POST /api/v1/admin/theme/preset/<key>` where key is one of
  `charcoal-gold` (default, charcoal/gold/cream; legacy
  `ember-classic` input still accepted), `deep-green-gold`,
  `navy-copper`, `burgundy-cream`, `slate-amber`, `forest-brass`.
- Fully custom: `PUT /api/v1/admin/theme` with 7 colours
  (`primary`, `secondary`, `accent`, `background`, `surface`, `text`,
  `mutedText` — each like `#RRGGBB`) plus `headingFont` and `bodyFont`
  from the allowed list. This clears the preset name.
- Every change is audit-logged, and guests see it immediately on
  that server (its cache is cleared; with more than one API
  instance, other instances may serve the old theme until the
  cache TTL, default 60s, expires).
- Re-running seed never overwrites your theme.
- Preset definitions live in `src/modules/theme/theme.presets.ts` —
  edit that file only if you want a new preset for every future client.

**বাংলা (সংক্ষেপে)**

- কোড বদলাতে হবে না। Admin হিসেবে login করে theme screen থেকে, অথবা API
  দিয়ে: `POST /api/v1/admin/theme/preset/<key>` — ৬টা তৈরি preset আছে
  (`charcoal-gold`, `deep-green-gold`, `navy-copper`, `burgundy-cream`,
  `slate-amber`, `forest-brass`)।
- নিজের রং চাইলে `PUT /api/v1/admin/theme`-এ ৭টা রং (`#RRGGBB`) আর
  heading/body font পাঠান।
- বদল সঙ্গে সঙ্গে গেস্টরা দেখতে পাবে। Seed আবার চালালেও আপনার theme
  মুছবে না।

---

## 5. Rebrand for a new client / নতুন ক্লায়েন্টের জন্য নাম বদলানো

**English**

This is a reusable template: **env + seed + admin settings**, not code
edits. Full checklist: `TEMPLATE-REUSE-GUIDE.md`. Short version:

1. **Before the first seed** on the client's database, set in `.env`:
   `RESTAURANT_NAME`, `RESTAURANT_CODE_PREFIX` (e.g. `CB` → codes like
   `CB-RES-1000`), `RESTAURANT_TIMEZONE`, `RESTAURANT_CURRENCY`,
   `RESTAURANT_LOCALE`, `RESTAURANT_DOMAIN`. Seed emails, mail-from and
   Stripe currency then derive automatically. (These must be set before
   first seed — seed never overwrites existing rows, so fixing later
   means manual admin edits.)
2. Also before first seed: client's own `DATABASE_URL`, fresh random
   `JWT_ACCESS_SECRET` and `GIFT_CARD_HMAC_SECRET` (unique per client),
   and decide all `SEED_*_PASSWORD` values.
3. Seed once, save printed passwords.
4. In Admin, replace all sample content: profile (name, tagline, logo,
   phone, currency/timezone to match env), location address, hours,
   tables, **tax (sample ships as NYC 8.875%)**, menu dishes/prices/
   photos, gift-card designs, events, FAQs, team, careers, and the
   **128 sample reviews (delete/replace — never show as real)**.
5. Pick the client's theme (section 4). Review notification templates
   and test-send each channel. Set `staffEmail` in
   `notifications.config` so payment alerts (`payment.alert`) reach
   staff; keep SMS templates within 6 segments.
6. Client's own accounts/keys: domain + DNS, Stripe, SMTP email,
   Twilio SMS (section 8). Never reuse another client's keys.
7. Warning: two-decimal currencies (USD, GBP, EUR, BDT…) work by env
   alone. Zero-decimal currencies (JPY, KRW) need a code change first —
   do not just set the env and launch.

**বাংলা (সংক্ষেপে)**

- নতুন ক্লায়েন্ট = কোড বদল নয়; **`.env` + seed + Admin সেটিংস**।
  পুরো checklist: `TEMPLATE-REUSE-GUIDE.md`।
- **প্রথম seed-এর আগেই** `.env`-এ বসান: `RESTAURANT_NAME`,
  `RESTAURANT_CODE_PREFIX`, `RESTAURANT_TIMEZONE`,
  `RESTAURANT_CURRENCY`, `RESTAURANT_LOCALE`, `RESTAURANT_DOMAIN`।
  পরে বদলানো কঠিন, কারণ seed পুরনো data overwrite করে না।
- ক্লায়েন্টের নিজের database, নিজের secret, নিজের Stripe/email/SMS key।
- Admin থেকে সব sample content বদলান: ঠিকানা, মেনু, দাম, tax (sample
  8.875%), আর **128টা sample review মুছে ফেলুন** — আসল বলে দেখাবেন না।
- Theme বেছে নিন (section 4)।

---

## 6. Deploy (put it online) / অনলাইনে তোলা

**English**

Suggested low-cost shape: **Railway** (or any Node host) for the API +
**Neon** PostgreSQL + your domain (`api.<domain>`). No Redis/queue.
Full guide: `deployment/README.md`.

1. Create accounts (Railway, Neon), buy/own the domain. In Neon copy the
   **direct (non-pooled)** connection string for `DATABASE_URL` —
   migrations need a direct connection; there is no `DIRECT_URL`.
2. Set production env on the host (never commit a real `.env`):
   `NODE_ENV=production`, `DATABASE_URL`, `JWT_ACCESS_SECRET`,
   `GIFT_CARD_HMAC_SECRET` (required in production; set once before
   selling gift cards — changing it breaks existing gift-card codes),
   `CORS_ORIGINS` (exact frontend address, https), `API_PUBLIC_URL`,
   `FRONTEND_URL`, `PUBLIC_WEB_URL`, `TRUST_PROXY=1`. Leave `PORT`
   unset (host injects it) and `SWAGGER_ENABLED` unset (docs off in
   production). These URLs are checked at boot: in production the
   app **refuses to start** if `FRONTEND_URL` is missing or is not a
   public https address (reset/verify/invite links are built from
   it), if `CORS_ORIGINS` contains a localhost or http origin, or if
   `API_PUBLIC_URL` / `PUBLIC_WEB_URL` / `APP_URL` / `S3_ENDPOINT` /
   `S3_PUBLIC_BASE_URL` is set to an http or localhost value — set
   the real public https addresses, or leave the optional ones unset.
   Do not copy the localhost values from `.env.example` into
   production; they are for local development only.
3. Build/start commands:
   - Build: `npm ci && npx prisma generate && npm run build`
   - Start: `npx prisma migrate deploy && npm run start`
   - Health check path: `/health/ready` (it also checks migrations are
     applied — an unmigrated deploy gets no traffic).
   - Host termination grace period: **at least 60 seconds**.
4. First boot only: set `SEED_ALLOW_PRODUCTION=true` + every
   `SEED_*_PASSWORD` (12+ chars), run `npm run db:seed` once, save
   passwords, then **remove those env values** from the host.
5. Never run `prisma migrate dev` or `db push` in production.
   Migrations are forward-only.
6. After deploy check: `/health/live`, `/health/ready`,
   `GET /api/v1/public/menu`, owner login, one test reservation/order.
7. Uploads: `STORAGE_DRIVER=local` needs a **persistent volume** for
   `UPLOAD_DIR`, or uploads are lost on redeploy. S3 is **not wired
   yet** (selecting it fails uploads with a clear 503) — do not promise
   S3 to a client yet.
8. After deploying this version, old failed gift-card delivery
   emails are retried again — even very old ones, oldest first, up
   to 50 at a time. So a small burst of very late gift-card emails
   is possible. If you do not want that, clean those old failed
   rows before deploying.
9. Anonymizing (erasing) a customer now also invalidates **all**
   not-yet-expired personal-data export files (orders,
   reservations, customers, gift cards, enquiries, reviews) —
   including exports other admins made. That is on purpose, so
   an erased person cannot still be downloaded from an old
   export; admins simply generate a fresh export when needed.
   On the **first deploy of this version**, also consider
   purging the existing personal-data exports: files made
   before this version may still contain people who were
   anonymized earlier, until they expire (7 days).
10. Background-job health is visible in admin metrics
    (`GET /api/v1/admin/metrics`): each job shows when it last
    succeeded and a `stale` flag. `stale` means **overdue**, not
    proven broken — with more than one server instance, check
    all instances; only worry if every instance shows stale.
11. Notification mails state the cancellation/hold/no-show
    terms as they were at booking time, not the current
    policy — so changing policy later does not rewrite what a
    guest was promised. If you would rather mails always show
    the current policy, ask for that switch.

**বাংলা (সংক্ষেপে)**

- কম খরচের সাজানো: **Railway** (API) + **Neon** (PostgreSQL) + নিজের
  domain। পুরো গাইড: `deployment/README.md`।
- Neon থেকে **direct (non-pooled)** `DATABASE_URL` নিন।
- Host-এ production env বসান: `NODE_ENV=production`, দুইটা secret
  (`JWT_ACCESS_SECRET`, `GIFT_CARD_HMAC_SECRET`), `CORS_ORIGINS`,
  `FRONTEND_URL` ইত্যাদি। আসল `.env` কখনো git-এ দেবেন না।
  Production-এ `FRONTEND_URL` অবশ্যই public https হতে হবে (না দিলে
  বা localhost/http দিলে app চালুই হবে না — boot fail); `CORS_ORIGINS`-এ
  localhost/http থাকলেও, আর `API_PUBLIC_URL`/`PUBLIC_WEB_URL`/
  `APP_URL`/`S3_ENDPOINT`/`S3_PUBLIC_BASE_URL` http বা localhost
  সেট করা থাকলেও boot fail হবে। `.env.example`-এর localhost মান
  শুধু local development-এর জন্য, production-এ কপি করবেন না।
- Build: `npm ci && npx prisma generate && npm run build`;
  Start: `npx prisma migrate deploy && npm run start`;
  health check: `/health/ready`।
- Production seed একবারই, সব password দিয়ে; পরে seed env গুলো host
  থেকে সরিয়ে ফেলুন।
- Upload-এর জন্য persistent volume লাগবে; **S3 এখনো তৈরি নয়**।
- এই version deploy করার পর পুরনো failed gift-card delivery email
  আবার পাঠানো হবে — অনেক পুরনোগুলোও, সবচেয়ে পুরনো আগে, একবারে
  সর্বোচ্চ 50টা। তাই অনেক দেরিতে কিছু gift-card email যেতে পারে।
  না চাইলে deploy-এর আগে ওই পুরনো failed row গুলো পরিষ্কার করুন।
- কোনো customer-কে anonymize (মুছে ফেলা) করলে এখন সব
  personal-data export ফাইলও বাতিল হয়ে যাবে — অন্য admin-এর
  তৈরি export-ও। এটা ইচ্ছা করেই, যাতে মুছে ফেলা ব্যক্তিকে পুরনো
  export থেকে download করা না যায়; দরকার হলে admin নতুন export
  তৈরি করবে। **এই version প্রথম deploy করার সময়** আগের তৈরি
  personal-data export গুলো purge করে দেওয়ার কথা ভাবুন —
  পুরনো ফাইলে আগে anonymize করা ব্যক্তির তথ্য expiry (7 দিন)
  পর্যন্ত থাকতে পারে।
- Background job ঠিকমতো চলছে কিনা admin metrics-এ দেখা যাবে
  (`GET /api/v1/admin/metrics`): প্রতিটা job-এর শেষ success-এর
  সময় আর `stale` flag আছে। `stale` মানে **দেরি হয়েছে**, নষ্ট
  হয়ে গেছে এমন নয় — একাধিক server instance থাকলে সবগুলো
  দেখুন; সবগুলোতেই stale দেখালে তখন চিন্তা করুন।
- Notification mail-এ cancellation/hold/no-show-এর শর্ত booking-এর
  সময়েরটাই থাকে, বর্তমান policy নয় — পরে policy বদলালেও গেস্টকে
  দেওয়া প্রতিশ্রুতি বদলায় না। Mail-এ সবসময় বর্তমান policy দেখাতে
  চাইলে সেই switch-টা চেয়ে নিন।

---

## 7. Backup & restore / Backup নেওয়া ও ফেরত আনা

**English**

Full runbook: `deployment/backup-rollback.md`. Short version:

- A backup is **only the database**. It does not include uploaded files
  (`UPLOAD_DIR` — copy that folder separately), `.env` secrets (keep in
  your password manager), or Stripe/SMTP/Twilio data.
- Primary backup: Neon's automatic backups / point-in-time restore —
  verify it is on, and test creating a restore branch.
- Second copy, manual dump (needs PostgreSQL client tools):

  ```powershell
  $env:DATABASE_URL = "<direct connection string, query params removed>"
  pg_dump --format=custom --file=backups/ember-oak-YYYYMMDD.dump $env:DATABASE_URL
  ```

  Caveat: remove Prisma-only query params (`?connection_limit=...`,
  `?schema=...`) or `pg_dump` rejects the URL; keep `sslmode=require`
  if your host needs it.
- Dumps contain guest personal data and password hashes: encrypt them,
  store off the API machine, limit who can read them. Suggested: keep
  daily dumps 14 days, weekly 8 weeks, monthly 12 months.
- Before every production deploy with a migration: take a fresh dump
  (or note the Neon restore timestamp).
- Restore (incident): **stop the API first** (a restored database would
  otherwise re-send pending notifications/payment side-effects; usually
  clear pending `OutboxEvent` rows), restore into an **empty** database
  with `pg_restore --no-owner --no-privileges`, run
  `npx prisma migrate deploy`, restore `UPLOAD_DIR`, confirm secrets
  match, start, check `/health/ready` = 200, then reconcile Stripe
  payments made after the dump time. Never restore over the live DB.
- Rollback a bad deploy: redeploy the previous build. If a migration is
  the problem, restore the pre-deploy backup — there is no "migrate
  down".
- **Test a restore monthly** into a throwaway database. An untested
  backup is a guess.

**বাংলা (সংক্ষেপে)**

- Backup মানে **শুধু database**। Upload করা ফাইল (`UPLOAD_DIR`) আলাদা
  করে copy রাখুন; secret password manager-এ রাখুন।
- Neon-এর automatic backup চালু আছে কিনা যাচাই করুন — এটাই প্রধান backup।
- নিজে dump নিতে: উপরের `pg_dump` কমান্ড (URL থেকে Prisma-র query param
  বাদ দিয়ে)।
- Dump-এ গেস্টের ব্যক্তিগত তথ্য থাকে — encrypt করে নিরাপদ জায়গায় রাখুন।
- Restore-এর আগে **API বন্ধ করুন**, খালি database-এ restore করুন, তারপর
  `npx prisma migrate deploy` চালিয়ে `/health/ready` যাচাই করুন।
- মাসে একবার restore test করুন। পুরো runbook:
  `deployment/backup-rollback.md`।

---

## 8. Where things are in the code / কোডে কী কোথায়

**English**

All paths below are inside this `apps/api` folder. Full map:
`docs/architecture/project-structure.md`.

| What | Where |
|---|---|
| Feature modules (26) | `src/modules/<name>/` — account, audit-logs, auth, careers, customers, dashboard, enquiries, events, exports, gift-cards, health, loyalty, media, menu, notifications, orders, payments, promotions, public-content, reports, reservations, restaurant-config, reviews, staff, theme, waitlist |
| **Validation** (input checking, Zod) | Each module: `src/modules/<name>/<name>.validation.ts` (e.g. `menu/menu.validation.ts`). Exceptions: `promotions/promo-validation.ts`, extra `reservations/reservation-notes.validation.ts`; `health` takes no input, `reports` reuses dashboard's. Shared helpers: `src/common/validation/` (`zod-helpers.ts`, `header-validation.ts`, `zod-validation.pipe.ts`) |
| **Utils** (shared small helpers) | `src/common/utils/*.util.ts` — `money`, `security`, `state-machine`, `request-context`, `authenticated-user`, `shutdown`. One-module-only helpers stay in that module (e.g. `orders/pricing.ts`) |
| Shared framework pieces | `src/common/` — guards, filters, pipes, decorators, interceptors, middleware, cache, idempotency, outbox, jobs, logging, observability, errors |
| Settings / env checking | `src/config/env.schema.ts` (every env variable), `src/config/brand.ts` (restaurant name/prefix/domain), `.env.example` (annotated list) |
| Database | `prisma/schema.prisma`, `prisma/migrations/` (0001–0007), `prisma/seed.ts` (sample data + accounts), `src/database/` |
| Outside services | `src/integrations/` — `stripe/`, `email/`, `sms/`, `storage/` |
| Theme presets | `src/modules/theme/theme.presets.ts` |
| API docs | `docs/api/README.md`, Swagger `/api/docs`, snapshot `docs/api/openapi.json` (refresh: `npm run docs:openapi`) |
| Check scripts (test DB only) | `scripts/verify-db.mjs`, `verify-http-concurrency.mjs`, `verify-invariants.mjs` — read each file's header first |
| Tests | `*.spec.ts` next to the code (127 spec files), e2e in `test/` |

Naming rule to keep: validation file = `<module>.validation.ts`, DTO
files (`.dto.ts`) are only Swagger documentation shapes — the validation
file is the real runtime check. Large modules split services by job
(`-admin` / `-queries` / `-commands`) behind the original
`<module>.service.ts`, so imports elsewhere never change.

**বাংলা (সংক্ষেপে)**

- সব feature: `src/modules/<নাম>/` (26টা module — উপরের টেবিলে তালিকা)।
- **Validation** (input যাচাই, Zod): প্রতিটা module-এ
  `<নাম>.validation.ts`; shared অংশ `src/common/validation/`-এ।
- **Utils** (ছোট shared helper): `src/common/utils/*.util.ts`।
- Env/সেটিংস যাচাই: `src/config/env.schema.ts`; নাম/brand:
  `src/config/brand.ts`; সব env-এর তালিকা `.env.example`-এ।
- Database: `prisma/schema.prisma`, migration `prisma/migrations/`,
  sample data `prisma/seed.ts`।
- Stripe/email/SMS/storage: `src/integrations/`।
- Theme preset: `src/modules/theme/theme.presets.ts`।

---

## 9. Known owner-only items / শুধু মালিকের করণীয় ও জানা সীমা

**English**

Only you (the owner) can do these — nobody else should hold your
passwords or keys:

1. Buy/own the domain; create Railway + Neon accounts; copy the direct
   `DATABASE_URL`.
2. Generate and store the secrets: `JWT_ACCESS_SECRET`,
   `GIFT_CARD_HMAC_SECRET` (production-required; rotating it breaks
   existing gift-card codes; rotating the JWT secret logs everyone out).
3. Decide every seed password before the first production seed; save
   generated ones when printed.
4. Stripe account (test keys first), register webhook
   `https://api.<domain>/api/v1/payments/stripe/webhook`, then live
   keys. Set all three — `STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET` — from the same account/mode (production
   refuses a partial or test/live-mismatched set); the publishable key
   is served to the browser via `GET /public/restaurant` for Stripe.js,
   the secret/webhook keys stay server-only. All three empty still
   boots, but in production that is not stub mode: stub payments are
   hard-disabled there, so payments are disabled and no payment can
   be taken until Stripe is configured — never launch expecting to
   take payments without the keys.
5. SMTP mailbox on a domain you control, with SPF/DKIM/DMARC, or mail
   lands in spam. Empty = email log-only.
6. Twilio number for SMS (with A2P registration where required).
   Empty = SMS log-only.
7. Supply real content — never invented for you: Privacy Policy, Terms,
   press quotes/awards (ship as unpublished placeholders), gift-card
   terms, cancellation/no-show policy, allergen disclaimer, real menu/
   photos/prices, and remove the 128 sample reviews before launch.
8. Decide: persistent volume for uploads, backup schedule + monthly
   restore drill, and when to remove demo/sample accounts.

Known limits (honest list):

- **S3 storage is not wired yet** — local disk + persistent volume only;
  selecting `s3` fails uploads with 503. Do not promise S3 yet.
- **Sentry is a hook only** — no SDK bundled; `SENTRY_DSN` alone does
  nothing yet. MFA and captcha are also hooks/not built.
- Single restaurant by design (no multi-tenancy). One seeded location;
  a second location is modelled but not a multi-branch product.
- More than one API instance: public cache is per-instance, so an admin
  edit may take up to the cache TTL (default 60s) to show on other
  instances. Fine for one instance.
- Zero-decimal currencies (JPY/KRW) need a code change (section 5).
- Sample seed data is a demo (Monday closed, $25/guest deposit for 6+,
  8.875% tax, demo loyalty points) — replace before launch.

**বাংলা (সংক্ষেপে)**

শুধু আপনিই (মালিক) এগুলো করবেন — password/key অন্য কাউকে দেবেন না:

1. Domain কেনা, Railway + Neon অ্যাকাউন্ট, direct `DATABASE_URL` নেওয়া।
2. দুইটা secret তৈরি ও সংরক্ষণ (`JWT_ACCESS_SECRET`,
   `GIFT_CARD_HMAC_SECRET`)।
3. Production seed-এর আগে সব password ঠিক করা।
4. Stripe অ্যাকাউন্ট + webhook; তিনটা key-ই বসান (`STRIPE_PUBLISHABLE_KEY`,
   `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` — একই account/mode);
   publishable key frontend `GET /public/restaurant` থেকে পাবে।
   Key না দিলে production-এ payment বন্ধ থাকবে (stub শুধু
   production-এর বাইরে; production-এ stub hard-disabled)।
5. নিজের domain-এর SMTP email (SPF/DKIM/DMARC সহ), নাহলে spam-এ যাবে।
6. SMS-এর জন্য Twilio নম্বর।
7. আসল content দেওয়া: Privacy/Terms, press quote, আসল মেনু/ছবি/দাম;
   launch-এর আগে 128টা sample review মুছা। এগুলো বানিয়ে দেওয়া হয়নি।

জানা সীমা: **S3 storage এখনো তৈরি নয়** (local disk + volume),
**Sentry শুধু hook** (SDK নেই), একটাই রেস্টুরেন্টের জন্য তৈরি
(multi-tenant নয়), sample data demo — launch-এর আগে বদলাতে হবে।

---

## Quick links / দরকারি লিংক (ফাইল)

- Run + features + troubleshooting: `../README.md`
- Deploy: `deployment/README.md` · Backup: `deployment/backup-rollback.md`
- New client checklist: `TEMPLATE-REUSE-GUIDE.md`
- Code map: `architecture/project-structure.md`
- API catalogue: `api/README.md` · Webhooks: `api/webhooks.md`
