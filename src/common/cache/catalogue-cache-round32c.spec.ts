import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'net';
import {
  PUBLIC_CACHE_INVALIDATE_KEY,
  PUBLIC_CACHE_KEY,
  PublicCache,
  type PublicCacheOptions,
} from './public-cache.decorator';
import { PublicCacheInterceptor } from './public-cache.interceptor';
import { PublicCacheService } from './public-cache.service';
import { ResponseInterceptor } from '../interceptors/response.interceptor';
import {
  AdminCateringCatalogueController,
  AdminEnquiriesController,
  AdminEnquiryAddOnsController,
  AdminPrivateDiningCatalogueController,
  PublicEnquiriesController,
} from '../../modules/enquiries/enquiries.controller';
import { EnquiriesService } from '../../modules/enquiries/enquiries.service';
import {
  AdminGiftCardDesignsController,
  AdminGiftCardsController,
  PublicGiftCardsController,
} from '../../modules/gift-cards/gift-cards.controller';
import { GiftCardsService } from '../../modules/gift-cards/gift-cards.service';

/**
 * Round-32C: public/private-dining, public/catering and
 * public/gift-cards/catalog join the public cache under the shared
 * 'catalogue' namespace (60s cap — static catalogue/config only, no
 * per-user or live seat/balance state). Real controllers over
 * mutable mock services: cache hit + ETag/304, credentialed bypass,
 * and every admin write path that changes a payload busting the
 * namespace so the next GET reflects the change. Gift-card config
 * also busts 'restaurant' (giftcards.config is a public site setting
 * embedded in that payload's settings map).
 */

const state = {
  suiteName: 'Hearth Suite',
  packageName: 'Drop-off Classic',
  addOnName: 'Bar Package',
  designName: 'House Classic',
  amountOptionsCents: [2500, 5000],
  calls: { privateDining: 0, catering: 0, catalog: 0, restaurant: 0 },
};

const enquiriesService = {
  privateDiningData: async () => {
    state.calls.privateDining += 1;
    return {
      suites: [{ name: state.suiteName }],
      setMenus: [{ name: 'Three Courses' }],
      addOns: [{ name: state.addOnName }],
    };
  },
  cateringData: async () => {
    state.calls.catering += 1;
    return {
      packages: [{ name: state.packageName }],
      addOns: [{ name: state.addOnName }],
    };
  },
  adminUpdateSuite: async (_id: string, dto: { name?: string }) => {
    if (dto.name) state.suiteName = dto.name;
    return { name: state.suiteName };
  },
  adminCreateCateringPackage: async (dto: { name: string }) => {
    state.packageName = dto.name;
    return { name: state.packageName };
  },
  adminUpdateEnquiryAddOn: async (_id: string, dto: { name?: string }) => {
    if (dto.name) state.addOnName = dto.name;
    return { name: state.addOnName };
  },
  adminUpdateConfig: async (dto: Record<string, unknown>) => dto,
};

const giftCardsService = {
  catalog: async () => {
    state.calls.catalog += 1;
    return {
      designs: [{ name: state.designName }],
      amountOptionsCents: state.amountOptionsCents,
    };
  },
  adminCreateDesign: async (dto: { name: string }) => {
    state.designName = dto.name;
    return { name: state.designName };
  },
  adminUpdateConfig: async (dto: { amountOptionsCents?: number[] }) => {
    if (dto.amountOptionsCents) {
      state.amountOptionsCents = dto.amountOptionsCents;
    }
    return { amountOptionsCents: state.amountOptionsCents };
  },
};

// Stand-in for public/restaurant: proves the gift-card config write
// busts that namespace too, without dragging in its whole service.
@Controller('public/restaurant')
class FakePublicRestaurantController {
  @PublicCache({ namespace: 'restaurant', maxTtlSeconds: 30 })
  @Get()
  getRestaurant() {
    state.calls.restaurant += 1;
    return { settings: { 'giftcards.config': state.amountOptionsCents } };
  }
}

@Injectable()
class FakeAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      user?: { id: string };
    }>();
    request.user = { id: 'admin-1' };
    return true;
  }
}

const ROUTES = [
  { path: '/public/private-dining', call: 'privateDining' },
  { path: '/public/catering', call: 'catering' },
  { path: '/public/gift-cards/catalog', call: 'catalog' },
] as const;

describe('round32C catalogue public cache (HTTP)', () => {
  let app: INestApplication;
  let base: string;

  const get = (path: string, headers?: Record<string, string>) =>
    fetch(`${base}${path}`, { headers });
  const write = (path: string, method: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const data = async (res: Response) =>
    ((await res.json()) as { data: Record<string, unknown> }).data;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        PublicEnquiriesController,
        AdminEnquiriesController,
        AdminPrivateDiningCatalogueController,
        AdminCateringCatalogueController,
        AdminEnquiryAddOnsController,
        PublicGiftCardsController,
        AdminGiftCardsController,
        AdminGiftCardDesignsController,
        FakePublicRestaurantController,
      ],
      providers: [
        PublicCacheService,
        { provide: ConfigService, useValue: { get: () => 60 } },
        { provide: EnquiriesService, useValue: enquiriesService },
        { provide: GiftCardsService, useValue: giftCardsService },
        { provide: APP_GUARD, useClass: FakeAdminGuard },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
        { provide: APP_INTERCEPTOR, useClass: PublicCacheInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // Round 33A: mirror main.ts — no Express-generated weak ETag.
    (
      app.getHttpAdapter().getInstance() as {
        set: (key: string, value: unknown) => void;
      }
    ).set('etag', false);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('pins catalogue/60s on the three routes and the invalidation map', () => {
    const cacheOf = (handler: object) =>
      Reflect.getMetadata(PUBLIC_CACHE_KEY, handler) as
        | PublicCacheOptions
        | undefined;
    const expected = { namespace: 'catalogue', maxTtlSeconds: 60 };
    expect(cacheOf(PublicEnquiriesController.prototype.privateDining)).toEqual(
      expected,
    );
    expect(cacheOf(PublicEnquiriesController.prototype.catering)).toEqual(
      expected,
    );
    expect(cacheOf(PublicGiftCardsController.prototype.catalog)).toEqual(
      expected,
    );

    const invalidateOf = (target: object) =>
      Reflect.getMetadata(PUBLIC_CACHE_INVALIDATE_KEY, target) as
        | string[]
        | undefined;
    // Class-level: every write in these controllers is catalogue data
    // (suites + set menus share the private-dining controller).
    expect(invalidateOf(AdminPrivateDiningCatalogueController)).toEqual([
      'catalogue',
    ]);
    expect(invalidateOf(AdminCateringCatalogueController)).toEqual([
      'catalogue',
    ]);
    expect(invalidateOf(AdminEnquiryAddOnsController)).toEqual(['catalogue']);
    expect(invalidateOf(AdminGiftCardDesignsController)).toEqual([
      'catalogue',
    ]);
    // Method-level only: enquiry workflow and gift-card ledger writes
    // must not bust the catalogue (or the heavy restaurant payload).
    expect(invalidateOf(AdminEnquiriesController)).toBeUndefined();
    expect(
      invalidateOf(AdminEnquiriesController.prototype.updateConfig),
    ).toEqual(['catalogue']);
    expect(invalidateOf(AdminGiftCardsController)).toBeUndefined();
    expect(
      invalidateOf(AdminGiftCardsController.prototype.updateConfig),
    ).toEqual(['catalogue', 'restaurant']);
  });

  it.each(ROUTES)(
    'caches $path (MISS then HIT, ETag/304, handler runs once)',
    async ({ path, call }) => {
      const first = await get(path);
      expect(first.status).toBe(200);
      expect(first.headers.get('x-cache')).toBe('MISS');
      expect(first.headers.get('cache-control')).toContain('max-age=60');
      const etag = first.headers.get('etag');
      expect(etag).toBeTruthy();
      await first.text();

      const second = await get(path);
      expect(second.headers.get('x-cache')).toBe('HIT');
      expect(second.headers.get('etag')).toBe(etag);
      await second.text();
      expect(state.calls[call]).toBe(1);

      const conditional = await get(path, { 'If-None-Match': etag! });
      expect(conditional.status).toBe(304);
      expect(await conditional.text()).toBe('');
      expect(conditional.headers.get('etag')).toBe(etag);
      expect(state.calls[call]).toBe(1);
    },
  );

  it.each(ROUTES)(
    'credentialed $path bypasses the shared cache',
    async ({ path, call }) => {
      const before = state.calls[call];
      const res = await get(path, { Authorization: 'Bearer some-token' });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toContain('no-store');
      expect(res.headers.get('x-cache')).toBeNull();
      // Round 33A: no validator at all — main.ts disables Express's
      // weak ETag generation, as documented (etag-round33a.spec).
      expect(res.headers.get('etag')).toBeNull();
      await res.text();
      expect(state.calls[call]).toBe(before + 1);
    },
  );

  it('suite, package, add-on and enquiry-config writes bust the catalogue', async () => {
    const suiteWrite = await write(
      '/admin/private-dining/suites/clx1a2b3c0000abcd1234efgh',
      'PATCH',
      { name: 'Oak Room' },
    );
    expect(suiteWrite.status).toBe(200);
    await suiteWrite.text();
    const dining = await get('/public/private-dining');
    expect(dining.headers.get('x-cache')).toBe('MISS');
    expect(await data(dining)).toMatchObject({
      suites: [{ name: 'Oak Room' }],
    });
    // Shared namespace: the catering entry was dropped too.
    const catering = await get('/public/catering');
    expect(catering.headers.get('x-cache')).toBe('MISS');
    await catering.text();

    const packageWrite = await write('/admin/catering/packages', 'POST', {
      name: 'Full Service Gala',
      serviceStyle: 'FULL_SERVICE',
      pricePerPersonCents: 8500,
    });
    expect(packageWrite.status).toBe(201);
    await packageWrite.text();
    const cateringFresh = await get('/public/catering');
    expect(cateringFresh.headers.get('x-cache')).toBe('MISS');
    expect(await data(cateringFresh)).toMatchObject({
      packages: [{ name: 'Full Service Gala' }],
    });

    const addOnWrite = await write(
      '/admin/enquiries/add-ons/clx1a2b3c0000abcd1234efgh',
      'PATCH',
      { name: 'Premium Bar' },
    );
    expect(addOnWrite.status).toBe(200);
    await addOnWrite.text();
    const diningFresh = await get('/public/private-dining');
    expect(diningFresh.headers.get('x-cache')).toBe('MISS');
    expect(await data(diningFresh)).toMatchObject({
      addOns: [{ name: 'Premium Bar' }],
    });

    const configWrite = await write('/admin/enquiries/config', 'PATCH', {
      depositPercent: 30,
    });
    expect(configWrite.status).toBe(200);
    await configWrite.text();
    const afterConfig = await get('/public/catering');
    expect(afterConfig.headers.get('x-cache')).toBe('MISS');
    await afterConfig.text();
  });

  it('gift design/config writes bust the catalogue; config also busts restaurant', async () => {
    // Prime both namespaces.
    await (await get('/public/gift-cards/catalog')).text();
    await (await get('/public/restaurant')).text();
    const restaurantCalls = state.calls.restaurant;

    const designWrite = await write('/admin/gift-cards/designs', 'POST', {
      name: 'Winter Oak',
    });
    expect(designWrite.status).toBe(201);
    await designWrite.text();
    const catalog = await get('/public/gift-cards/catalog');
    expect(catalog.headers.get('x-cache')).toBe('MISS');
    expect(await data(catalog)).toMatchObject({
      designs: [{ name: 'Winter Oak' }],
    });
    // Design writes do not touch the restaurant payload.
    const restaurant = await get('/public/restaurant');
    expect(restaurant.headers.get('x-cache')).toBe('HIT');
    await restaurant.text();
    expect(state.calls.restaurant).toBe(restaurantCalls);

    const configWrite = await write('/admin/gift-cards/config', 'PATCH', {
      amountOptionsCents: [5000, 10000],
    });
    expect(configWrite.status).toBe(200);
    await configWrite.text();
    const catalogFresh = await get('/public/gift-cards/catalog');
    expect(catalogFresh.headers.get('x-cache')).toBe('MISS');
    expect(await data(catalogFresh)).toMatchObject({
      amountOptionsCents: [5000, 10000],
    });
    const restaurantFresh = await get('/public/restaurant');
    expect(restaurantFresh.headers.get('x-cache')).toBe('MISS');
    await restaurantFresh.text();
    expect(state.calls.restaurant).toBe(restaurantCalls + 1);
  });
});
