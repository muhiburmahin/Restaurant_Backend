# Screen → API Mapping

Design contract: 42 frames / 27 screen groups (design spec §3). Prefix for
all endpoints: `/api/v1` (health at `/health/*`). Full catalogue and
conventions: [../api/README.md](../api/README.md). "Admin" endpoints
require staff permissions; guest endpoints are public or code+phone based.
Guest tracking/lookup sends the phone in the request body, never the URL.

## Public

| # | Screen | API |
|---|---|---|
| 1 | Home | `GET /public/restaurant` (status, walk-in wait, hours), `POST /public/reservations/availability`, `GET /public/menu`, `GET /public/reviews`, `GET /public/gallery`, `GET /public/content/home`, `POST /public/newsletter` |
| 2 | Menu | `GET /public/menu` (menus/sections/categories/items, dietary/allergen data) |
| 3 | Ordering / Checkout | `POST /public/orders/quote`, `POST /public/promotions/validate`, `POST /public/gift-cards/balance`, `POST /public/orders`, `POST /public/orders/:code/payment-intent`, `POST /public/orders/:code/track`, `POST /public/orders/:code/reorder`, `POST /public/orders/:code/cancel` |
| 4 | Our Story / Chef | `GET /public/story`, `GET /public/content/story` |
| 5 | Gallery | `GET /public/gallery?category=` |
| 6 | Private Dining | `GET /public/private-dining`, `POST /public/enquiries/estimate`, `POST /public/enquiries` |
| 7 | Events | `GET /public/events`, `GET /public/events/past`, `GET /public/events/:id`, `POST /public/events/:id/bookings`, `POST /public/events/bookings/:bookingId/payment-intent`, `POST /public/events/bookings/:bookingId/cancel` |
| 8 | Catering | `GET /public/catering`, `POST /public/enquiries/estimate`, `POST /public/enquiries` |
| 9 | Gift Cards | `GET /public/gift-cards/catalog`, `POST /public/gift-card-orders`, `POST /public/gift-cards/balance`, corporate via `POST /public/gift-cards/corporate-enquiries` |
| 10 | Reservations | `POST /public/reservations/availability`, `POST /public/reservations`, `GET /public/reservations/:code`, `POST /public/reservations/:code/lookup`, `POST /public/reservations/:code/modify`, `POST /public/reservations/:code/cancel`, `POST /public/reservations/:code/resume-payment` |
| 11 | Waitlist | `POST /public/waitlist`, `GET /public/waitlist/:code`, `POST /public/waitlist/:code/lookup`, `POST /public/waitlist/:code/claim`, `POST /public/waitlist/:code/extend`, `POST /public/waitlist/:code/leave` |
| 12 | Visit / Contact | `GET /public/restaurant`, `POST /public/contact` |
| 13 | Loyalty / Rewards | `GET /account/loyalty`, `GET /account/loyalty/transactions`, `POST /account/loyalty/redeem-quote` (signed in), `POST /auth/register` |
| 14 | Careers | `GET /public/careers`, `GET /public/careers/:id`, `POST /public/careers/resume-upload`, `POST /public/careers/applications` |
| 15 | Press / Awards | `GET /public/press`, `GET /public/content/press` (owner-supplied placeholders) |
| 16 | FAQ | `GET /public/faq?search=` |
| 17 | Newsletter | `POST /public/newsletter` (double opt-in), `GET/POST /public/newsletter/confirm`, `GET/POST /public/newsletter/unsubscribe` |
| 18 | 404 | Web-only (brand voice, Book/Menu CTA) |
| 19 | Privacy / Terms | `GET /public/content/privacy`, `GET /public/content/terms` (placeholder until owner copy) |
| — | Owner ROI calculator | `POST /public/roi/calculate` (pure maths, no persistence of invented prices) |

## Account

| # | Screen | API |
|---|---|---|
| 20 | Login / Register / Forgot | `POST /auth/login`, `POST /auth/register`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/verify-email`, `POST /auth/resend-verification`, `POST /auth/refresh`, `POST /auth/logout` |
| 20 | My Account (profile/preferences/points) | `GET/PATCH /auth/me`, `POST /auth/change-password`, `GET/PATCH /account/preferences`, `GET /account/loyalty` |

Note: there are no `/account/reservations` or `/account/orders` list
endpoints; account booking/order history is not exposed as its own
route in this build (guest code+phone tracking covers lookup).

## Admin

| # | Screen | API |
|---|---|---|
| 21 | Dashboard | `GET /admin/dashboard/summary`, `GET/POST /admin/dashboard/checklist`, `PATCH /admin/dashboard/checklist/:id`, `PATCH /admin/restaurant-config/walk-in-wait`, owner toggles via `PATCH /admin/restaurant-config/settings/:key`, `GET /admin/metrics` |
| 22 | Reservations + waitlist queue | `GET/POST /admin/reservations`, `GET/PATCH /admin/reservations/:id`, `POST /admin/reservations/:id/status`, `GET /admin/waitlist`, `POST /admin/waitlist/:id/notify`, `POST /admin/waitlist/:id/seat`, `POST /admin/waitlist/:id/remove`, `POST /admin/waitlist/:id/expire` |
| 23 | Orders pipeline | `GET /admin/orders`, `GET /admin/orders/:id`, `POST /admin/orders/:id/status`, `POST /admin/orders/:id/cancel`, payments `GET /admin/payments`, `POST /admin/payments/:id/refund`, `GET /admin/refunds` |
| 24 | Menu Manager / 86 board | `GET/POST /admin/menu/items`, `PATCH/DELETE /admin/menu/items/:id`, `POST /admin/menu/items/:id/86`, menus/sections/categories/variants/modifier-groups/modifier-options/allergens/dietary-tags/schedules CRUD + reorder under `/admin/menu/*` |
| 25 | Customers | `GET/POST /admin/customers`, `GET /admin/customers/segments`, `GET/PATCH /admin/customers/:id`, `GET /admin/customers/:id/data-export`, `POST /admin/customers/:id/anonymize`, `POST /admin/customers/:id/delete`, loyalty `GET /admin/loyalty/members`, `POST /admin/loyalty/members/:userId/adjust` |
| 26 | Enquiries inbox; Events & Gift Cards | `GET /admin/enquiries`, `GET/PATCH /admin/enquiries/:id`, `POST /admin/enquiries/:id/quote`, `PATCH /admin/enquiries/:id/assign`, events/tiers/bookings under `/admin/events/*`, gift cards under `/admin/gift-cards/*` (issue/corporate-orders/adjust/resend-delivery/disable), promotions under `/admin/promotions/*` |
| 27 | Reviews moderation | `GET /admin/reviews`, `GET /admin/reviews/stats`, `POST /admin/reviews/:id/moderate`, `POST /admin/reviews/:id/reply`, `PATCH /admin/reviews/:id/pin`, `PATCH /admin/reviews/:id/recovery` |
| 28 | Reports | `GET /admin/reports/revenue`, `GET /admin/reports/reservations`, `GET /admin/reports/gift-cards`, `GET /admin/reports/payments`, `GET /admin/reports/customers`, exports `POST/GET /admin/exports`, `GET /admin/exports/:id/download` |
| 29 | Settings | `/admin/restaurant-config/*` (settings/profile/locations/hours/special-dates/service-periods/policies/tax/fees/areas/tables/combinations), content under `/admin/content/*`, careers under `/admin/careers/*`, media `/admin/media/*`, notifications `/admin/notifications/*`, `GET /admin/audit-logs` |

Canonical sample data the seed reproduces (walk-in wait 25 min, Monday
closed, deposit $25/guest for 6+ and Chef's Counter, loyalty 717 pts demo
balance, reviews 4.7 from 128, tax 8.875%) is implemented in
`prisma/seed.ts`; see [phase1-analysis-and-build-plan.md](phase1-analysis-and-build-plan.md)
for the original design canon.
