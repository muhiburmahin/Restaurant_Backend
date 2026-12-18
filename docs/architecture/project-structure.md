# Project Structure — Where Everything Lives

This is a simple map of the API code. Use it when you ask:
"Where do I put this new file?" or "Where is the code for X?"

The API is one NestJS app. It is split into feature modules
(orders, menu, reservations, ...) plus shared code that every
module can use.

## Top level

```text
apps/api/
  src/            all application code (see below)
  prisma/         database schema, migrations, seed data
  test/           end-to-end tests
  scripts/        OpenAPI export (export-openapi.mjs) + manual
                  verification scripts (real database checks)
  docs/           architecture, API, database and deployment docs
  .env.example    every environment variable, explained
  package.json    dependencies and commands (npm only)
```

## `src/` — the application

```text
src/
  main.ts         starts the app: port, security headers, CORS,
                  Swagger docs, graceful shutdown
  app.module.ts   connects all modules together; registers the
                  global guards, interceptors and error filter
  config/         settings from environment variables
  database/       Prisma (database) module and service
  integrations/   outside services: Stripe, email, SMS, file storage
  common/         shared code used by many modules (see below)
  modules/        one folder per feature (see below)
```

### `src/config/`

- `env.schema.ts` — checks environment variables at startup.
  If a value is missing or wrong, the app stops with a clear message.
- `brand.ts` — restaurant name, currency and locale settings.
- `swagger.ts` — Swagger/OpenAPI setup for `/api/docs` and the
  committed `docs/api/openapi.json` snapshot.

Note: this file keeps the name `env.schema.ts` on purpose. It checks
server settings, not request data, so it is not a module validation file.

### `src/database/` and `src/integrations/`

- `database/` — the Prisma client. Services use it to read and
  write PostgreSQL. Nothing else should open its own DB connection.
- `integrations/` — one folder per outside service (`stripe/`,
  `email/`, `sms/`, `storage/`). Modules call these services;
  they never call Stripe or SMTP directly.

## `src/modules/` — feature modules

There are 26 feature folders: `account`, `audit-logs`, `auth`,
`careers`, `customers`, `dashboard`, `enquiries`, `events`,
`exports`, `gift-cards`, `health`, `loyalty`, `media`, `menu`,
`notifications`, `orders`, `payments`, `promotions`,
`public-content`, `reports`, `reservations`, `restaurant-config`,
`reviews`, `staff`, `theme`, `waitlist`.
Each folder owns one feature: its routes, its business rules and
its input checks. A module should not reach into another module's
tables; it calls the other module's service instead.

### Anatomy of one module

Not every module has every file, but the names always mean the same:

```text
src/modules/orders/
  orders.controller.ts   HTTP routes: reads the request, calls the
                         service, returns the response. No business
                         rules here.
  orders.service.ts      business rules and database work:
                         pricing, stock, status changes, emails.
  orders.dto.ts          DTO classes for Swagger documentation:
                         they describe request/response shapes.
  orders.validation.ts   Zod validation schemas: the real runtime
                         check of incoming data (body, query, params).
                         Bad data is rejected here with exact
                         field-level error messages.
  orders.module.ts       Nest wiring: which controller and service
                         belong to this module.
  orders.spec.ts         unit tests for the service.
  orders-zod-validation.spec.ts
                         tests for the validation schemas.
  pricing.ts             pure helper used only by this module
                         (example: order price maths).
  orders-checkout.commands.ts / orders-lifecycle.commands.ts /
  orders-queries.ts / orders-pricing-presenter.ts
                         post-split parts of a large service (below).
```

Rules of thumb:

- **Controller** = thin. It only connects HTTP to the service.
- **Service** = the brain. All business decisions live here.
- **DTO** (`.dto.ts`) = documentation shape for Swagger.
- **Validation** (`.validation.ts`) = the actual input check.
  Every module with input data has a main validation file named
  `<module>.validation.ts` (a large module may add a second,
  topic-named one, for example `reservation-notes.validation.ts`). Shared building blocks for these
  schemas live in `src/common/validation/` (see below).
- **Module** (`.module.ts`) = wiring only, no logic.
- **Pure helpers** used by one module stay inside that module
  (for example `orders/pricing.ts`, `auth/password.util.ts`,
  `reservations/reservation-engine.ts`). Only helpers used by
  several modules move to `src/common/utils/`.
- **Tests** sit next to the code they test and end in `.spec.ts`.

Every `*.service.ts`, `*.facade.ts` and `*.validation.ts` file
(plus `promotions/promo-validation.ts`) starts with a short
plain-English header saying what the file does, so the owner can
open any of them and know its job in seconds (round 12).

### Naming check — every module folder (round 12)

Standard names are `<module>.controller.ts`, `<module>.service.ts`,
`<module>.dto.ts`, `<module>.validation.ts` and
`<module>.module.ts`. Checked folder by folder, the 26 modules
fall into three groups:

- **Fully standard** (all five files, standard names):
  `account`, `enquiries` (plus an extra `catalogue.dto.ts` and
  `enquiries-catalogue.service.ts` for the suites/set-menus
  catalogue), `orders`, `payments`, `promotions` (plus
  `promo-validation.ts`, the pure promo maths — not input
  checking), `reservations` (plus a second validation file,
  `reservation-notes.validation.ts`), `staff`, `waitlist`.
- **Standard names, split service:** `events` and `notifications`
  have all five standard files, but `<module>.service.ts` is only
  a re-export barrel; the service class lives in
  `<module>.facade.ts` and the work in `<module>-*.service.ts`
  files. This keeps old imports working without import cycles.
- **Documented exceptions** (kept on purpose; renaming would churn
  imports for no behaviour gain — the header comment in each file
  says so too):
  - `audit-logs` — no service/controller/dto file; the controller,
    `AuditLogQueryDto` and module all live in
    `audit-logs.module.ts`. Validation is standard.
  - `auth` — DTOs live in `dto/auth.dto.ts` (a `dto/` folder)
    instead of `auth.dto.ts`; the other four files are standard.
  - `careers`, `dashboard`, `exports`, `loyalty`, `reviews` — no
    separate controller/dto/module files; the DTOs, controllers
    and module class live inside `<module>.service.ts`.
    Validation is standard.
  - `customers` — DTO and validation are standard, but the
    controllers and module class live inside
    `customers.service.ts`.
  - `gift-cards` — controller, service, DTO and validation are
    standard, but there is no `gift-cards.module.ts`; the module
    class lives at the end of `gift-cards.controller.ts`.
  - `health` — only `health.controller.ts` + `health.module.ts`.
    It takes no input and has no business logic, so it needs no
    service, DTO or validation file.
  - `media` — no `media.dto.ts`; the one DTO (`UploadMediaDto`)
    lives in `media.controller.ts`. The other files are standard.
  - `menu`, `restaurant-config` — DTOs are split by area under a
    `dto/` folder, re-exported by a plain `dto.ts` barrel instead
    of `<module>.dto.ts`; the other files are standard.
  - `public-content` — DTOs live in plain `dto.ts` instead of
    `public-content.dto.ts`; the other files are standard.
  - `reports` — no controller/dto/module/validation files; the
    controller and module live inside `reports.service.ts`, and
    date-range input is checked by reusing `rangeQuerySchema`
    from `dashboard/dashboard.validation.ts` (`reports/date-range.ts`
    is only the range maths helper).
  - `theme` — no `theme.dto.ts`; the request type
    (`UpdateThemeDto`) is inferred from the Zod schema in
    `theme.validation.ts`. The other files are standard.

New modules should use the five standard names; add to the
exception list above only with a reason written here.

### Post-split layout (rounds 9–10)

Large services were split by job, never by layer. The original
`<module>.service.ts` stays as the public face and re-exports the
names other modules import, so splits never ripple:

- **By job:** `reservations-commands/-queries/-admin.service.ts`
  (+ `reservation-engine.ts`, `reservation-presenter.ts`,
  `reservation-context/-deposit.service.ts`, `reservations.types.ts`),
  `events-booking/-capacity/-queries/-admin.service.ts`,
  `notifications-delivery/-outbox/-admin.service.ts`,
  `staff-admin/-invites/-context.service.ts` (+ `staff-roles.ts`),
  `enquiries-catalogue.service.ts` (+ `enquiries-estimate.ts`).
- **Commands/queries/presenters:** `orders-checkout.commands.ts`,
  `orders-lifecycle.commands.ts`, `orders-queries.ts`,
  `orders-pricing-presenter.ts`; `gift-cards-issue/-purchase/
  -redeem/-admin.commands.ts` (+ `gift-cards.shared.ts`,
  `gift-card-money.ts`); `menu-admin-catalogue/-options.commands.ts`,
  `menu-public.queries.ts`, `menu-presenter.ts`,
  `menu-availability.ts`.
- **Plain part-files** where a class split was not needed:
  `payments-intents/-webhooks/-settlement/-refunds.ts`
  (+ `payments-shared.ts`, `webhook-logic.ts`),
  `restaurant-config-settings/-hours/-policies/-tables.ts`
  (+ `restaurant-config-shared.ts`, `open-status.ts`),
  `notifications.types.ts`, `events-helpers.ts`, `events.facade.ts`,
  `notifications.facade.ts`.
- **DTO folders:** `menu/dto/`, `restaurant-config/dto/` and
  `auth/dto/` hold per-area `.dto.ts` files behind an `index.ts`
  barrel; the module-level `dto.ts` (`menu/dto.ts`,
  `restaurant-config/dto.ts`) re-exports them. Other modules keep a
  single `<module>.dto.ts` (enquiries adds `catalogue.dto.ts`).

## `src/common/` — shared code

Code that many modules need lives here, grouped by job:

```text
src/common/
  common.module.ts   wiring for the shared services below
  utils/             pure helpers (no Nest, no database) — see below
  validation/        shared Zod helpers + the validation pipe
  dto/               shared DTOs (pagination, list queries)
  errors/            AppError type and stable error codes
  filters/           turns errors into the standard error response
  guards/            who may call a route (login + permissions)
  cache/             public GET cache: ETag/304, TTL, invalidation
  decorators/        route markers (@Public, @RequirePermissions,
                     @AuthenticatedOnly, @AuthThrottle, @CurrentUser,
                     envelope/Swagger markers)
  interceptors/      response envelope and request logging
  middleware/        per-request HTTP steps: request ID, compression,
                     timeout, content-type checks
  pipes/             Nest pipes
  idempotency/       safe retries: same key = same result
  outbox/            reliable background events saved with the data
  jobs/              scheduled background jobs
  logging/           structured JSON logs with secret redaction
  observability/     metrics and health signals
```

The Nest folders (`filters/`, `guards/`, `pipes/`, `decorators/`,
`interceptors/`, `middleware/`) follow normal NestJS naming.
Do not move files out of them into `utils/` — they are framework
pieces, not pure helpers.

### `src/common/validation/` — shared validation

- `zod-validation.pipe.ts` — the pipe that runs a module's
  validation schema on each request and returns field-level errors.
- `zod-helpers.ts` — reusable schema pieces (IDs, money in cents,
  phone numbers, list queries, strict objects). Module validation
  files compose these instead of re-writing the same checks.
- `header-validation.ts` — format checks for headers the API reads
  (Idempotency-Key, guest phone headers); error messages never echo
  the offending value.

So validation has two layers: shared pieces here, and each
module's own rules in `src/modules/<module>/<module>.validation.ts`.

### `src/common/utils/` — pure helpers

Small functions and types with no Nest or database dependency.
They are easy to unit-test and safe to import from anywhere.
File names end in `.util.ts`:

| File | What it does |
| --- | --- |
| `money.util.ts` | Money maths and formatting. Money is always integer cents; this is the only rounding/formatting code. |
| `security.util.ts` | Code normalising, CSV formula-injection safety, IP checks, upload sniffing, gift-card HMAC helpers. |
| `state-machine.util.ts` | Allowed status changes (orders, reservations, waitlist). An invalid move throws a clear 409 error. |
| `request-context.util.ts` | Carries the request ID through logs, audit rows and outbox events. |
| `authenticated-user.util.ts` | The `AuthenticatedUser` type attached to a request after login. Types only, no logic. |
| `shutdown.util.ts` | Graceful shutdown: stop new traffic, finish current requests, then close. |

Add a new helper here only when several modules need it and it
does not depend on Nest or the database. Otherwise keep it inside
its module.

## Where do I put new code?

| I am adding... | Put it in... |
| --- | --- |
| A new feature (routes + rules) | New folder in `src/modules/` with controller, service, dto, validation, module and spec files |
| A check on incoming data | That module's `<module>.validation.ts`, using pieces from `src/common/validation/zod-helpers.ts` |
| A business rule | That module's service file |
| A pure helper for one module | Inside that module's folder |
| A pure helper for many modules | `src/common/utils/<name>.util.ts` |
| A call to an outside service | `src/integrations/<service>/` |
| A new environment variable | `src/config/env.schema.ts` and `.env.example` |
| A database table or column | `prisma/schema.prisma`, then a migration |
| A test | Next to the code it tests, named `*.spec.ts` |

## Naming rules

- Files are `kebab-case`: `gift-cards.validation.ts`. Split parts
  keep the module prefix: `orders-checkout.commands.ts`,
  `reservations-admin.service.ts`, `payments-webhooks.ts`.
- The suffix says the job: `.controller.ts`, `.service.ts`,
  `.dto.ts`, `.validation.ts`, `.module.ts`, `.util.ts`,
  `.spec.ts` (tests), `.guard.ts`, `.pipe.ts`, `.decorator.ts`,
  `.filter.ts`, `.interceptor.ts`, `.middleware.ts`.
- Main validation file per module: `<module>.validation.ts`.
  (These files were called `<module>.schemas.ts` before the
  round-8 rename; the code inside did not change.)
- Shared pure helpers end in `.util.ts` and live in
  `src/common/utils/`.

See also [module-map.md](module-map.md) for what each module does,
and [README.md](README.md) for the architecture overview.
