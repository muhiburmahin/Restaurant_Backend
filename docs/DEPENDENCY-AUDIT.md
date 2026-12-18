# Dependency audit — round 9 (2026-12-18)

Scope: `apps/api` direct dependencies (`package.json` / `package-lock.json`).
Rule applied: patch/minor upgrades inside the current major only; no blind
major upgrades. Exact pins were kept exact; the one caret range
(`compression`) stayed a caret range.

## `npm audit` could not run in this environment

`npm audit` and `npm audit --json` both fail before any analysis:

```
403 Forbidden - POST https://registry.npmjs.org/-/npm/v1/security/audits/quick - policy_denied
```

The sandbox registry proxy permits package/metadata GETs but denies the
audit POST endpoints (also `/-/npm/v1/security/advisories/bulk` during
install, hence `--no-audit` on installs). So there is **no machine audit
result** for this round. Instead:

- the known install-time warning (multer 1.x) was fixed (below);
- every direct dependency was compared against the registry
  (`npm view <pkg> versions`, `npm outdated`) and moved to the latest
  release inside its current major, except the documented skips;
- key transitive packages in the lockfile were inspected by hand
  (express, body-parser, qs, path-to-regexp, cookie, send, serve-static,
  busboy, jsonwebtoken, cors — all on current lines after the upgrade).

Re-run a real `npm audit` from an unrestricted network before release;
treat this document as "upgraded + manually reviewed", not "audit clean".

## Fixed: multer 1.x (known vulnerable) → 2.5.0

- Before: `@nestjs/platform-express@11.1.0` pinned `multer@1.4.5-lts.2`.
  The registry marks multer 1.x deprecated: *"Multer 1.x is impacted by a
  number of vulnerabilities, which have been patched in 2.x."*
- This is a real surface, not dead code: file uploads run through
  `FileInterceptor` in `src/modules/media/media.controller.ts` and
  `src/modules/careers/careers.service.ts` (resume upload).
- Fix: `@nestjs/platform-express` 11.1.0 → **11.2.14** (same major; peer
  range `@nestjs/common`/`@nestjs/core` `^11.0.0`), which bundles
  `multer@2.5.0`, `express@5.2.1`, `path-to-regexp@8.4.2`, `cors@2.8.6`.
  No `overrides` hack and no direct multer dependency were added — multer
  stays a transitive dependency of the Nest platform package, so future
  Nest patch releases keep carrying it forward.
- Verified in tree: `npm ls multer` → `multer@2.5.0` (single copy).

## Upgraded (same major, latest in line)

Runtime:

| Package | From | To |
|---|---|---|
| @nestjs/common | 11.1.0 | 11.2.14 |
| @nestjs/core | 11.1.0 | 11.2.14 |
| @nestjs/platform-express | 11.1.0 | 11.2.14 |
| @nestjs/config | 4.0.2 | 4.0.4 |
| @nestjs/jwt | 11.0.0 | 11.0.2 |
| @nestjs/swagger | 11.2.0 | 11.4.8 |
| @nestjs/throttler | 6.4.0 | 6.8.0 |
| class-validator | 0.14.2 | 0.14.4 |
| compression | ^1.8.1 | ^1.8.2 |
| helmet | 8.1.0 | 8.3.1 |
| nodemailer | 6.9.16 | 6.10.1 |
| rxjs | 7.8.1 | 7.8.2 |
| zod | 3.24.1 | 3.25.76 |

Dev:

| Package | From | To |
|---|---|---|
| @nestjs/testing | 11.1.0 | 11.2.14 |
| @nestjs/cli | 11.0.0 | 11.0.24 |
| @types/express | 5.0.0 | 5.0.6 |
| @types/nodemailer | 6.4.17 | 6.4.24 |
| ts-jest | 29.2.5 | 29.4.15 |
| typescript | 5.7.3 | 5.9.3 |
| eslint / @eslint/js | 9.17.0 | 9.39.5 |
| typescript-eslint | 8.18.0 | 8.76.0 |
| @types/node | 22.10.2 | 22.20.8 |
| prettier | 3.4.2 | 3.10.3 |

Already at latest in line, unchanged: `argon2@0.41.1` (see skips),
`class-transformer@0.5.1`, `reflect-metadata@0.2.2`,
`@types/compression@^1.8.1`, `@types/jest@29.5.14`, `jest@29.7.0`,
`ts-node@10.9.2`.

### Code change forced by an upgrade

`@nestjs/jwt@11.0.2` (via current `@types/jsonwebtoken`) types
`expiresIn` as `StringValue | number`, so the env string
`JWT_ACCESS_EXPIRES_IN` no longer typechecks in
`src/modules/auth/auth.service.ts`. The sign call now passes numeric
seconds via the existing `parseAccessTokenTtlSeconds()` (the env schema
already validates the format and the ≤ 1h cap at boot; fallback 900s =
the 15m default). Behaviour is identical for `900s`/`15m`/`1h`; a bare
`"900"` previously went through `ms` as 900 **milliseconds** and now
correctly means 900 seconds, matching the env parser's documented
meaning.

## Skipped, and why

Same-major updates deliberately **not** taken:

- **`stripe` 17.5.0 → 17.7.0 (skipped).** Stripe SDK minor releases bump
  the default Stripe API version sent with requests, and
  `src/integrations/stripe/stripe.service.ts` does not pin `apiVersion`.
  Upgrading would silently change the API version for live payment
  calls. Pin an explicit `apiVersion` first, then upgrade deliberately.
- **`prisma` / `@prisma/client` 6.19.0 → 6.19.3 (skipped, network).**
  The `prisma@6.19.3` CLI tarball download repeatedly died with
  `ECONNRESET` in this environment (3 attempts). `@prisma/client@6.19.3`
  alone installed fine, but a client/CLI patch mismatch is worse than
  staying put, so the client was put back to 6.19.0 to keep the pair
  matched. Retry on an unrestricted network; it is a patch-only move.
- **`argon2` 0.41.1 → 0.43+/0.45.3 (skipped).** For 0.x packages a minor
  bump is the breaking-change slot, and this is a native module on the
  password-hash verification path. 0.41.1 is the latest 0.41.x. Upgrade
  only with a dedicated test pass proving existing hashes still verify.
- **`class-validator` 0.14.4 → 0.15.1 (skipped).** Same 0.x reasoning:
  validation semantics are load-bearing across every DTO. Took the
  0.14.x patch line instead.
- **`@types/node` stays on the 22 line** (22.20.8). `engines` is
  `node >=20`; jumping types to 24/26 would typecheck against APIs the
  minimum supported runtime may not have.

Major upgrades available but **not** taken blind (each needs its own
migration pass): NestJS 11 → 12 (common/core/platform-express/testing/
cli/jwt/swagger, and `@nestjs/config` 4 → 12), Prisma 6 → 7,
zod 3 → 4, helmet 8 → 9, nodemailer 6 → 10, stripe 17 → 23,
jest 29 → 30 (+ `@types/jest` 30), eslint 9 → 10, typescript 5 → 7.
`npm outdated` after this round lists only those majors plus the skips
above.

Known-old transitives that remain, all dev-only or upstream-pinned:
`glob@7`/`minimatch@3` under jest 29 (clears with the jest 30 major),
and `debug@2.6.9`/`ms@2.0.0` bundled by `compression@1.8.2` (latest
compression; nothing newer to move to).

## Verification

- `npm run typecheck` — green (after the jwt `expiresIn` fix above).
- `npm run lint` — green, no warnings, on eslint 9.39.5.
- Targeted suites (menu, restaurant-config, media, careers, auth, env
  schema, http-round8, code-quality-round6, api-contract/security
  rounds): 17 suites / 218 tests passed.
- Full suite after upgrades: **77/77 suites, 736/736 tests passed**
  (baseline before this round: 75/76 suites, 714 tests; the one baseline
  failure was a transient mid-edit state in `orders.service.ts` from
  parallel work, not a dependency issue).
- `npm run build` (`nest build`, cli 11.0.24) — green.

---

# Round 20B re-check (2026-12-18, ~09:13–09:20 Asia/Dhaka)

## `npm audit` retry — still blocked, NOT clean

Retried 2026-12-18 03:13 UTC (`npm audit`, registry
`https://registry.npmjs.org/`, npm 10.9.4, node v24.22.1):

```
npm warn audit 403 Forbidden - POST https://registry.npmjs.org/-/npm/v1/security/audits/quick - policy_denied
{ detail: 'POST /-/npm/v1/security/audits/quick not permitted by policy',
  error: 'policy_denied',
  policy: 'zz_managed_internal_spaces_package_registries',
  rule: 'POST /-/npm/v1/security/audits/quick' }
npm error audit endpoint returned an error   (exit 1)
```

Same proxy policy as round 9. There is still **no machine audit
result**; do not describe this tree as audit-clean. Re-run
`npm audit` from an unrestricted network before release.

## `npm outdated` (same run)

23 rows, every row `Wanted == Current` (exact pins; nothing is
behind inside its pinned range). All `Latest` values are major
jumps (or 0.x minor jumps) already listed as deliberate skips in
round 9, with these current latest values: NestJS 12.7.2 line
(`@nestjs/config` 12.1.1, `@nestjs/jwt` 12.0.5, `@nestjs/swagger`
12.1.3, `@nestjs/cli` 12.0.15), stripe 23.4.0, zod 4.6.7,
helmet 9.0.0, nodemailer 10.6.7 (+ `@types/nodemailer` 8.0.2),
jest 30.5.2 (+ `@types/jest` 30.0.0), eslint 10.17.0
(`@eslint/js` 10.0.1), typescript 7.1.2, `@types/node` 26.6.12,
argon2 0.45.3, class-validator 0.15.1. Caution: `prisma`'s
`latest` dist-tag currently points at a prerelease
(`8.0.0-rc.45`) while `@prisma/client` latest is 7.10.1 — never
`npm install prisma@latest` blind; always pin the pair.

## Stripe: `apiVersion` now pinned; SDK upgrade still deliberate

- Installed `stripe@17.5.0` defaults to API version
  **`2024-12-18.acacia`** (verified at runtime:
  `new Stripe(key).getApiField('version')`, and
  `node_modules/stripe/cjs/apiVersion.js`).
- `src/integrations/stripe/stripe.service.ts` now passes
  `apiVersion: STRIPE_API_VERSION` (`'2024-12-18.acacia'`) in
  client construction. Identical to the previous default, so no
  live behaviour change; the pin makes any future SDK bump fail
  typecheck until the version move is deliberate (SDK types only
  accept that release's `LatestApiVersion`). Covered by
  `src/modules/payments/stripe-api-version.spec.ts`.
- This unblocks the round-9 skip reason, but the upgrade itself
  was **not** taken, even same-major: `stripe@17.7.0` defaults to
  `2025-02-24.acacia`, so it is still an API-version move, not a
  pure patch. Latest `stripe@23.4.0` defaults to
  `2026-12-16.endive` (engines `node >=20`, matching this
  package). Tarball inspection: `Charge.refunds`
  (`ApiList<Refund>`) and `amount_refunded` still exist in the
  v23 types, as do `paymentIntents.create` with
  `automatic_payment_methods`, `refunds.create`, and
  `webhooks.constructEvent`/`generateTestHeaderString` — so the
  code's surface and the `charge.refunded` refund-list shape
  assumption (`webhook-logic.ts`) survive on paper. Breaking
  majors in between include 18 (`2025-03-31.basil`: `invoice`
  removed from Charge/PaymentIntent — unused here), 19–21
  (V2/event-notification rework), 22 (TypeScript restructure),
  23 (Node 18 dropped). Unit tests + typecheck cannot prove a
  six-major / acacia→endive jump safe for live money, and webhook
  payload shape follows the **webhook endpoint's** configured API
  version in the Stripe Dashboard, not this client pin — that
  endpoint version is not recorded anywhere in this repo.
- Upgrade path when taken: (1) record the Dashboard webhook
  endpoint API version; (2) bump SDK + `STRIPE_API_VERSION`
  together after reviewing the Stripe API changelog for
  PaymentIntent/Charge/Refund/Dispute; (3) run the payments
  suites + typecheck; (4) verify in Stripe test mode end-to-end
  (intent create/confirm, refund, `charge.refunded` webhook
  payload incl. refunds list) before live keys.

## Prisma 6.19.3 patch retry — network still fails, tree untouched

Two attempts of
`npm install prisma@6.19.3 @prisma/client@6.19.3 --save-exact --no-audit --no-fund`
(2026-12-18 03:15 and 03:16 UTC) both failed in
`node_modules/@prisma/engines` postinstall with
`Error: aborted … code: 'ECONNRESET'` (engine binary download
reset; same failure class as round 9). npm wrote nothing:
`package.json` / `package-lock.json` sha256 identical before and
after (`9c14b7d5…` / `6671c7e4…`), installed pair still
`prisma@6.19.0` + `@prisma/client@6.19.0`, generated client
intact, `npx prisma --version` healthy. No revert was needed.
Retry on an unrestricted network (or pre-seed the engines
download); keep CLI/client patch-matched. It remains a
patch-only move with no code change expected, but
`prisma generate` + typecheck + targeted tests must pass on the
machine where the install actually succeeds.

## Round 20B verification

- Targeted jest: `stripe-api-version`, `payments`,
  `money-round18` — 3 suites / 28 tests passed.
- `npm run typecheck` — green. ESLint on the two touched
  source/test files — green.
- `package.json` / `package-lock.json` — unchanged this round
  (no dependency upgrade was proven safe to land here).

## Prisma 7 upgrade note — seed config moves (round 28)

`package.json#prisma` (here: `"prisma": { "seed": "ts-node
--transpile-only prisma/seed.ts" }`, which is what makes
`prisma db seed` / `npm run db:seed` work on Prisma 6.19.0) is
**deprecated and removed in Prisma 7**. Before any Prisma 6 → 7
upgrade, move the seed command to the Prisma 7 config
(`prisma.config.ts`) and re-verify `prisma db seed` end-to-end;
do not assume the `package.json` block keeps working. No change
is needed while the pair stays pinned at 6.19.0.
