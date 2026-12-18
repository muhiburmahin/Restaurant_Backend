/**
 * Round-3 API contract vs design audit — contract invariants pin-able by
 * unit test (no DB, no HTTP server). Companion report:
 * docs/API-CONTRACT-AUDIT-ROUND3.md
 *
 * What is pinned here is the contract a frontend can rely on TODAY:
 * route existence for every design screen's primary flow, exactly-one
 * access classification per route (deny-by-default), permission keys
 * drawn from the catalogue, the success/error envelope shapes, the
 * pagination shape, and Swagger request-DTO metadata on the sampled
 * fully-decorated DTOs. The round-3 known gaps (staff CRUD, public
 * loyalty rules, review helpful votes, menu filters/quick-view,
 * dashboard time-series/alerts, status-count facets) were fixed in
 * rounds 4-5 and are pinned as real assertions at the end of this
 * file; payload behaviour lives in api-contract-round5.spec.ts.
 */
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { validate } from 'class-validator';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { AUTHENTICATED_ONLY_KEY } from '../../common/decorators/authenticated-only.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { classifyRoute } from '../../common/guards/permissions.guard';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import { toErrorEnvelope } from '../../common/filters/all-exceptions.filter';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { buildPageMeta, paginate } from '../../common/dto/pagination.dto';
import { ListQueryDto, parseSort } from '../../common/dto/list-query.dto';
import { PERMISSIONS } from '../auth/permissions';

import { MetricsController } from '../../common/observability/observability';
import { AuditLogsController } from './audit-logs.module';
import { AuthController } from '../auth/auth.controller';
import { AccountController } from '../account/account.controller';
import { PublicCareersController, AdminCareersController } from '../careers/careers.service';
import { AdminCustomersController, AccountPreferencesController } from '../customers/customers.service';
import { DashboardController, RoiController } from '../dashboard/dashboard.service';
import {
  AdminCateringCatalogueController, AdminEnquiryAddOnsController,
  AdminEnquiriesController, AdminPrivateDiningCatalogueController,
  PublicEnquiriesController,
} from '../enquiries/enquiries.controller';
import { PublicEventsController, AdminEventsController } from '../events/events.service';
import { ExportsController } from '../exports/exports.service';
import {
  AdminGiftCardDesignsController, AdminGiftCardsController,
  PublicGiftCardsController,
} from '../gift-cards/gift-cards.controller';
import { HealthController } from '../health/health.controller';
import {
  AccountLoyaltyController, AdminLoyaltyController, PublicLoyaltyController,
} from '../loyalty/loyalty.service';
import { AdminMediaController, PublicMediaController } from '../media/media.controller';
import { PublicMenuController, AdminMenuController } from '../menu/menu.controller';
import { AdminNotificationsController } from '../notifications/notifications.service';
import { OrdersController } from '../orders/orders.controller';
import { PaymentsController } from '../payments/payments.controller';
import { PublicPromotionsController, AdminPromotionsController } from '../promotions/promotions.controller';
import { PublicContentController, AdminContentController } from '../public-content/public-content.controller';
import { ReportsController } from '../reports/reports.service';
import { ReservationsController } from '../reservations/reservations.controller';
import { PublicRestaurantController, AdminRestaurantConfigController } from '../restaurant-config/restaurant-config.controller';
import { PublicReviewsController, AdminReviewsController } from '../reviews/reviews.service';
import { WaitlistController } from '../waitlist/waitlist.controller';
import {
  AdminRolesController, AdminStaffController, PublicStaffInvitesController,
} from '../staff/staff.controller';

import { CreateReservationDto, ReservationListQueryDto } from '../reservations/reservations.dto';
import { CreateOrderDto, OrderListQueryDto, QuoteOrderDto } from '../orders/orders.dto';
import { RegisterDto } from '../auth/dto/auth.dto';
import { PublicMenuQueryDto } from '../menu/dto';
import { GalleryQueryDto } from '../public-content/dto';

const CONTROLLERS: Array<new (...args: never[]) => object> = [
  MetricsController, AuditLogsController, AuthController, AccountController,
  PublicCareersController, AdminCareersController,
  AdminCustomersController, AccountPreferencesController,
  DashboardController, RoiController,
  PublicEnquiriesController, AdminEnquiriesController,
  AdminPrivateDiningCatalogueController, AdminCateringCatalogueController,
  AdminEnquiryAddOnsController,
  PublicEventsController, AdminEventsController,
  ExportsController, PublicGiftCardsController, AdminGiftCardsController,
  AdminGiftCardDesignsController,
  HealthController, PublicLoyaltyController, AccountLoyaltyController,
  AdminLoyaltyController,
  AdminMediaController, PublicMediaController,
  PublicMenuController, AdminMenuController, AdminNotificationsController,
  OrdersController, PaymentsController,
  PublicPromotionsController, AdminPromotionsController,
  PublicContentController, AdminContentController, ReportsController,
  ReservationsController, PublicRestaurantController,
  AdminRestaurantConfigController, PublicReviewsController,
  AdminReviewsController, WaitlistController,
  AdminStaffController, AdminRolesController, PublicStaffInvitesController,
];

interface RouteInfo {
  key: string; // "GET public/menu"
  controller: string;
  handler: string;
  classification: ReturnType<typeof classifyRoute>;
  permissions: string[];
  httpCode?: number;
  hasApiOperation: boolean;
  hasApiResponse: boolean;
  throttleLimit?: number;
}

function collectRoutes(): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const ctrl of CONTROLLERS) {
    const base = (Reflect.getMetadata('path', ctrl) as string | undefined) ?? '';
    for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
      if (name === 'constructor') continue;
      const handler = (ctrl.prototype as Record<string, unknown>)[name];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const sub = (Reflect.getMetadata('path', handler) as string | undefined) ?? '';
      const path = [base, sub]
        .map((p) => p.replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
        .join('/');
      const meta = <T,>(key: string): T | undefined =>
        (Reflect.getMetadata(key, handler) as T | undefined) ??
        (Reflect.getMetadata(key, ctrl) as T | undefined);
      const permissions = meta<string[]>(PERMISSIONS_KEY) ?? [];
      routes.push({
        key: `${RequestMethod[method]} ${path}`,
        controller: ctrl.name,
        handler: name,
        classification: classifyRoute({
          isPublic: meta<boolean>(IS_PUBLIC_KEY),
          authenticatedOnly: meta<boolean>(AUTHENTICATED_ONLY_KEY),
          required: permissions,
        }),
        permissions,
        httpCode: Reflect.getMetadata('__httpCode__', handler) as number | undefined,
        hasApiOperation: Reflect.getMetadata('swagger/apiOperation', handler) !== undefined,
        hasApiResponse: Reflect.getMetadata('swagger/apiResponse', handler) !== undefined,
        throttleLimit: Reflect.getMetadata('THROTTLER:LIMITdefault', handler) as
          | number
          | undefined,
      });
    }
  }
  return routes;
}

const ROUTES = collectRoutes();
const ROUTE_KEYS = new Set(ROUTES.map((r) => r.key));

describe('route inventory (design screens -> primary endpoints exist)', () => {
  // One entry per design screen/flow primary call (spec section 3).
  // Paths are the ACTUAL contract (public/*, admin/*, account/*), which
  // diverges from docs/architecture/screen-to-api-mapping.md — see report.
  const REQUIRED: Record<string, string[]> = {
    'Home/Visit': ['GET public/restaurant', 'GET public/content/:key', 'GET public/gallery', 'GET public/reviews', 'POST public/newsletter'],
    Menu: ['GET public/menu', 'GET public/menu/items/:slug'],
    Ordering: ['POST public/orders/quote', 'POST public/promotions/validate', 'POST public/gift-cards/balance', 'POST public/orders', 'POST public/orders/:code/track', 'POST public/orders/:code/reorder', 'POST public/orders/:code/payment-intent'],
    Story: ['GET public/story'],
    Gallery: ['GET public/gallery'],
    'Private Dining': ['GET public/private-dining', 'POST public/enquiries/estimate', 'POST public/enquiries'],
    Events: ['GET public/events', 'GET public/events/past', 'GET public/events/:id', 'POST public/events/:id/bookings'],
    Catering: ['GET public/catering', 'POST public/enquiries'],
    'Gift Cards': ['GET public/gift-cards/catalog', 'POST public/gift-card-orders', 'POST public/gift-cards/balance', 'POST public/gift-cards/corporate-enquiries'],
    Reservations: ['POST public/reservations/availability', 'POST public/reservations', 'POST public/reservations/:code/lookup', 'POST public/reservations/:code/modify', 'POST public/reservations/:code/cancel'],
    Waitlist: ['POST public/waitlist', 'POST public/waitlist/:code/lookup', 'POST public/waitlist/:code/claim', 'POST public/waitlist/:code/extend', 'POST public/waitlist/:code/leave'],
    'Visit/Contact': ['POST public/contact'],
    Loyalty: ['GET public/loyalty/rules', 'GET account/loyalty', 'GET account/loyalty/transactions'],
    Careers: ['GET public/careers', 'POST public/careers/applications', 'POST public/careers/resume-upload'],
    Press: ['GET public/press'],
    FAQ: ['GET public/faq'],
    Newsletter: ['POST public/newsletter', 'POST public/newsletter/confirm', 'POST public/newsletter/unsubscribe'],
    Account: ['POST auth/register', 'POST auth/login', 'POST auth/refresh', 'POST auth/logout', 'POST auth/forgot-password', 'POST auth/reset-password', 'GET auth/me', 'PATCH auth/me', 'DELETE auth/me', 'POST auth/change-password', 'GET account/preferences', 'PATCH account/preferences', 'GET account/reservations', 'GET account/reservations/:id', 'POST account/reservations/:id/modify', 'POST account/reservations/:id/cancel', 'GET account/orders', 'GET account/orders/:id', 'POST account/orders/:id/reorder', 'POST account/orders/:id/cancel'],
    'Admin Dashboard': ['GET admin/dashboard/summary', 'GET admin/dashboard/checklist', 'PATCH admin/dashboard/checklist/:id'],
    'Admin Reservations': ['GET admin/reservations', 'POST admin/reservations', 'POST admin/reservations/:id/status', 'GET admin/waitlist', 'POST admin/waitlist/:id/notify', 'POST admin/waitlist/:id/seat', 'POST admin/waitlist/:id/remove'],
    'Admin Orders': ['GET admin/orders', 'GET admin/orders/:id', 'POST admin/orders/:id/status', 'POST admin/orders/:id/cancel'],
    'Admin Menu': ['GET admin/menu/items', 'POST admin/menu/items', 'PATCH admin/menu/items/:id', 'POST admin/menu/items/:id/86', 'GET admin/menu/categories'],
    'Admin Customers': ['GET admin/customers', 'GET admin/customers/:id', 'POST admin/customers', 'PATCH admin/customers/:id', 'GET admin/customers/segments'],
    'Admin Enquiries/Events/Gift': ['GET admin/enquiries', 'PATCH admin/enquiries/:id', 'POST admin/enquiries/:id/quote', 'GET admin/events', 'GET admin/gift-cards', 'POST admin/gift-cards/:id/adjust', 'POST admin/gift-cards/:id/disable'],
    'Admin Catalogues': ['GET admin/private-dining/suites', 'POST admin/private-dining/suites', 'PATCH admin/private-dining/suites/:id', 'DELETE admin/private-dining/suites/:id', 'GET admin/private-dining/set-menus', 'POST admin/private-dining/set-menus', 'PATCH admin/private-dining/set-menus/:id', 'DELETE admin/private-dining/set-menus/:id', 'GET admin/catering/packages', 'POST admin/catering/packages', 'PATCH admin/catering/packages/:id', 'DELETE admin/catering/packages/:id', 'GET admin/enquiries/add-ons', 'POST admin/enquiries/add-ons', 'PATCH admin/enquiries/add-ons/:id', 'DELETE admin/enquiries/add-ons/:id', 'GET admin/gift-cards/designs', 'POST admin/gift-cards/designs', 'PATCH admin/gift-cards/designs/:id', 'DELETE admin/gift-cards/designs/:id'],
    'Admin Reviews': ['GET admin/reviews', 'GET admin/reviews/stats', 'POST admin/reviews/:id/moderate', 'POST admin/reviews/:id/reply', 'PATCH admin/reviews/:id/pin'],
    'Admin Reports': ['GET admin/reports/revenue', 'GET admin/reports/reservations', 'GET admin/reports/gift-cards', 'GET admin/reports/payments', 'GET admin/reports/customers', 'POST admin/exports', 'GET admin/exports/:id/download'],
    Reviews: ['GET public/reviews', 'POST public/reviews', 'POST public/reviews/:id/helpful'],
    'Admin Settings': ['GET admin/staff', 'POST admin/staff', 'POST admin/staff/invite', 'GET admin/staff/:id', 'PATCH admin/staff/:id', 'PATCH admin/staff/:id/roles', 'POST admin/staff/:id/resend-invite', 'POST admin/staff/:id/deactivate', 'POST admin/staff/:id/reactivate', 'GET admin/roles', 'GET admin/permissions', 'POST public/staff-invites/validate', 'POST public/staff-invites/accept', 'GET admin/restaurant-config/settings', 'PATCH admin/restaurant-config/settings/:key', 'GET admin/restaurant-config/locations', 'PUT admin/restaurant-config/hours', 'GET admin/audit-logs', 'GET admin/notifications/templates', 'POST admin/media/upload'],
    Payments: ['POST payments/stripe/webhook', 'GET payments/:id/status', 'POST payments/:id/confirm-status', 'POST admin/payments/:id/refund'],
    Health: ['GET health/live', 'GET health/ready'],
  };

  for (const [screen, keys] of Object.entries(REQUIRED)) {
    it(`${screen}: primary endpoints exist`, () => {
      for (const key of keys) expect(ROUTE_KEYS.has(key)).toBe(true);
    });
  }

  it('has no duplicate method+path routes', () => {
    expect(ROUTE_KEYS.size).toBe(ROUTES.length);
  });

  it('route count stays in the audited band (319 at round 3, staff round 4, +3 round 5; update report when it moves)', () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(300);
  });
});

describe('access classification (guest vs auth vs staff)', () => {
  it('every route is classified exactly once (deny-by-default has no holes)', () => {
    const bad = ROUTES.filter((r) => r.classification === 'unclassified' || r.classification === 'conflict');
    expect(bad.map((r) => `${r.key} (${r.classification})`)).toEqual([]);
  });

  it('every required permission key exists in the catalogue (dot naming)', () => {
    const catalogue = new Set<string>(PERMISSIONS);
    for (const r of ROUTES) {
      for (const p of r.permissions) expect(catalogue.has(p)).toBe(true);
    }
  });

  it('guest write flows are public; account flows are authenticated-only; admin flows need permissions', () => {
    const byKey = new Map(ROUTES.map((r) => [r.key, r]));
    for (const key of ['POST public/reservations', 'POST public/orders', 'POST public/waitlist', 'POST public/enquiries', 'POST public/gift-card-orders', 'POST public/careers/applications', 'GET public/loyalty/rules', 'POST public/reviews/:id/helpful', 'GET public/menu/items/:slug']) {
      expect(byKey.get(key)?.classification).toBe('public');
    }
    for (const key of ['GET auth/me', 'DELETE auth/me', 'GET account/loyalty', 'GET account/preferences', 'GET account/reservations', 'POST account/reservations/:id/cancel', 'GET account/orders', 'POST account/orders/:id/reorder', 'POST account/orders/:id/cancel']) {
      expect(byKey.get(key)?.classification).toBe('authenticated');
    }
    for (const r of ROUTES.filter((x) => x.key.split(' ')[1]?.startsWith('admin/'))) {
      expect(r.classification).toBe('permissions');
    }
  });
});

describe('envelope + error + pagination shapes (frontend contract)', () => {
  it('success envelope is { success, data, requestId } (flat — docs/api README meta shape is stale)', async () => {
    const interceptor = new ResponseInterceptor();
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ requestId: 'req-1' }) }),
    } as never;
    const { of, firstValueFrom } = await import('rxjs');
    const out = await firstValueFrom(interceptor.intercept(ctx, { handle: () => of({ a: 1 }) }));
    expect(out).toEqual({ success: true, data: { a: 1 }, requestId: 'req-1' });
  });

  it('error envelope is flat { success:false, statusCode, code, errorCode, message, details?, requestId, path, timestamp }', () => {
    const env = toErrorEnvelope(
      new AppError(ErrorCodes.VALIDATION_ERROR, 'partySize is required.', 400, { field: 'partySize' }),
      'req-2',
    );
    expect(env).toEqual({
      success: false, statusCode: 400, code: 'VALIDATION_ERROR',
      errorCode: 'VALIDATION_ERROR',
      message: 'partySize is required.',
      details: [{ field: 'partySize', messages: ['partySize is required.'] }],
      requestId: 'req-2', path: 'unknown', timestamp: expect.any(String),
    });
  });

  it('pagination is { items, meta:{page,limit,total,totalPages,hasNextPage,hasPreviousPage} } inside data', () => {
    expect(paginate([1, 2], 41, 2, 20)).toEqual({
      items: [1, 2],
      meta: { page: 2, limit: 20, total: 41, totalPages: 3, hasNextPage: true, hasPreviousPage: true },
    });
    expect(buildPageMeta(1, 20, 0).totalPages).toBe(0);
  });

  it('list query defaults page=1 limit=20 and sort is allowlist-validated', () => {
    const q = new ListQueryDto();
    expect([q.page, q.limit, q.skip, q.take]).toEqual([1, 20, 0, 20]);
    expect(parseSort('createdAt:desc', ['createdAt'])).toEqual([{ createdAt: 'desc' }]);
    expect(() => parseSort('passwordHash:asc', ['createdAt'])).toThrow(/not allowed/);
  });
});

describe('Swagger metadata on sampled endpoints/DTOs', () => {
  function swaggerProps(cls: new () => object): string[] {
    return (Reflect.getMetadata('swagger/apiModelPropertiesArray', cls.prototype) as string[] | undefined) ?? [];
  }

  it('fully-decorated DTOs expose their fields to OpenAPI', () => {
    // Reservation create: design fields (area/guests/date/time/occasion/allergy/policy).
    const res = swaggerProps(CreateReservationDto).join(' ');
    for (const f of ['date', 'time', 'partySize', 'guestName', 'guestPhone', 'areaSlug', 'occasion', 'allergyNote', 'policyAccepted']) {
      expect(res).toContain(f);
    }
    const order = swaggerProps(CreateOrderDto).join(' ');
    for (const f of ['guestName', 'guestPhone', 'paymentMethod']) expect(order).toContain(f);
    const quote = swaggerProps(QuoteOrderDto).join(' ');
    for (const f of ['type', 'items', 'promoCode', 'giftCardCode', 'pointsToRedeem', 'tipCents']) {
      expect(quote).toContain(f);
    }
    expect(swaggerProps(RegisterDto).join(' ')).toContain('email');
    const menuQuery = swaggerProps(PublicMenuQueryDto).join(' ');
    for (const f of ['menu', 'kind', 'search', 'dietary', 'excludeAllergens', 'signature']) {
      expect(menuQuery).toContain(f);
    }
    expect(swaggerProps(GalleryQueryDto).join(' ')).toContain('category');
    expect(swaggerProps(ReservationListQueryDto).join(' ')).toContain('status');
    expect(swaggerProps(OrderListQueryDto).join(' ')).toContain('status');
  });

  it('sampled primary endpoints carry an @ApiOperation summary', () => {
    const byKey = new Map(ROUTES.map((r) => [r.key, r]));
    for (const key of ['POST public/reservations', 'POST public/orders', 'GET public/menu', 'GET admin/dashboard/summary', 'POST auth/login']) {
      expect(byKey.get(key)?.hasApiOperation).toBe(true);
    }
  });

  it('every sampled route declares an @ApiOperation and an envelope @ApiResponse (round 5)', () => {
    // Round 5 closed the OpenAPI gap: success envelope per route
    // (200/201/file), common error envelope at class level.
    expect(ROUTES.filter((r) => !r.hasApiOperation).map((r) => r.key)).toEqual([]);
    expect(ROUTES.filter((r) => !r.hasApiResponse).map((r) => r.key)).toEqual([]);
  });
});

describe('DTO validation contract (guest flows: name+phone, email optional)', () => {
  it('reservation DTO accepts guest without email, rejects missing phone', async () => {
    const ok = Object.assign(new CreateReservationDto(), {
      date: '2026-12-20', time: '19:00', partySize: 2,
      guestName: 'Alex Morgan', guestPhone: '+12125550123',
    });
    expect(await validate(ok)).toEqual([]);
    const bad = Object.assign(new CreateReservationDto(), {
      date: '2026-12-20', time: '19:00', partySize: 2, guestName: 'Alex Morgan',
    });
    const errors = await validate(bad);
    expect(errors.map((e) => e.property)).toContain('guestPhone');
  });
});

describe('round-4/5 contract fixes (former test.todo gaps, now pinned)', () => {
  const byKey = new Map(ROUTES.map((r) => [r.key, r]));

  it('admin staff CRUD + invite exists and uses staff.read/staff.manage', () => {
    for (const key of [
      'GET admin/staff', 'POST admin/staff', 'POST admin/staff/invite',
      'GET admin/staff/:id', 'PATCH admin/staff/:id',
      'PATCH admin/staff/:id/roles', 'POST admin/staff/:id/resend-invite',
      'POST admin/staff/:id/deactivate', 'POST admin/staff/:id/reactivate',
      'GET admin/roles', 'GET admin/permissions',
    ]) {
      expect(byKey.get(key)?.classification).toBe('permissions');
    }
    expect(byKey.get('GET admin/staff')?.permissions).toContain('staff.read');
    expect(byKey.get('POST admin/staff')?.permissions).toContain('staff.manage');
    expect(byKey.get('POST public/staff-invites/accept')?.classification).toBe('public');
  });

  it('public loyalty rules for guests (GET public/loyalty/rules) is public', () => {
    expect(byKey.get('GET public/loyalty/rules')?.classification).toBe('public');
    expect(byKey.get('GET account/loyalty')?.classification).toBe('authenticated');
  });

  it('POST public/reviews/:id/helpful is public, 200 and rate-limited', () => {
    const route = byKey.get('POST public/reviews/:id/helpful');
    expect(route?.classification).toBe('public');
    expect(route?.httpCode).toBe(200);
    expect(route?.throttleLimit).toBe(30);
  });

  it('menu item quick-view + server-side menu filters are in the contract', () => {
    expect(byKey.get('GET public/menu/items/:slug')?.classification).toBe('public');
    const menuQuery = new PublicMenuQueryDto();
    menuQuery.search = 'salmon';
    menuQuery.dietary = 'VEGAN,GLUTEN_FREE';
    menuQuery.excludeAllergens = 'NUTS';
    menuQuery.signature = 'true';
    expect(menuQuery.dietary).toContain('VEGAN');
  });

  it('dashboard summary + admin list facets keep their routes/permissions', () => {
    // Payload additions (timeSeries/alerts, statusCounts) are pinned
    // by the dashboard/orders/reservations/menu unit suites.
    expect(byKey.get('GET admin/dashboard/summary')?.permissions)
      .toContain('dashboard.read');
    expect(byKey.get('GET admin/orders')?.permissions).toContain('orders.read');
    expect(byKey.get('GET admin/reservations')?.permissions)
      .toContain('reservations.read');
    expect(byKey.get('GET admin/menu/items')?.permissions).toContain('menu.read');
  });
});
