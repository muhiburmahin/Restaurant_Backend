import { publicPaymentsConfig } from './public-payments-config';
import { RestaurantConfigService } from '../modules/restaurant-config/restaurant-config.service';

/**
 * Round 21C — the public restaurant payload carries the Stripe
 * publishable key (and only that key) so browser checkout can
 * initialise Stripe.js; stub mode serves null.
 */
describe('publicPaymentsConfig', () => {
  it('real payments: publishable key served, enabled, not stub', () => {
    expect(
      publicPaymentsConfig({
        STRIPE_PUBLISHABLE_KEY: 'pk_test_abc123',
        STRIPE_SECRET_KEY: 'sk_test_abc123',
      }),
    ).toEqual({
      stripePublishableKey: 'pk_test_abc123',
      paymentsEnabled: true,
      paymentsStub: false,
    });
  });

  it('stub mode (nothing configured): null key, disabled, stub', () => {
    expect(publicPaymentsConfig({})).toEqual({
      stripePublishableKey: null,
      paymentsEnabled: false,
      paymentsStub: true,
    });
  });

  it('publishable without secret: key withheld, still stub', () => {
    expect(
      publicPaymentsConfig({ STRIPE_PUBLISHABLE_KEY: 'pk_test_abc123' }),
    ).toEqual({
      stripePublishableKey: null,
      paymentsEnabled: false,
      paymentsStub: true,
    });
  });

  it('secret without publishable (dev only): null key, disabled, not stub', () => {
    expect(
      publicPaymentsConfig({ STRIPE_SECRET_KEY: 'sk_test_abc123' }),
    ).toEqual({
      stripePublishableKey: null,
      paymentsEnabled: false,
      paymentsStub: false,
    });
  });

  it('never carries secret/webhook material', () => {
    const out = publicPaymentsConfig({
      STRIPE_PUBLISHABLE_KEY: 'pk_live_abc123',
      STRIPE_SECRET_KEY: 'sk_live_topsecretvalue',
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain('sk_live');
    expect(json).not.toContain('topsecretvalue');
    expect(json).not.toContain('whsec');
    expect(Object.keys(out).sort()).toEqual([
      'paymentsEnabled',
      'paymentsStub',
      'stripePublishableKey',
    ]);
  });
});

describe('GET /public/restaurant payments fields', () => {
  const serviceWith = (env: Record<string, string | undefined>) => {
    const config = {
      get: (key: string) => env[key],
    };
    const service = new RestaurantConfigService(
      {} as never,
      config as never,
    );
    // Isolate the merge under test from the Prisma-backed payload.
    (
      service as unknown as {
        settings: { getPublicRestaurant: () => Promise<object> };
      }
    ).settings = {
      getPublicRestaurant: async () => ({ profile: { name: 'Ember & Oak' } }),
    };
    return service;
  };

  it('merges publishable key + flags into the public payload', async () => {
    const payload = await serviceWith({
      STRIPE_PUBLISHABLE_KEY: 'pk_test_abc123',
      STRIPE_SECRET_KEY: 'sk_test_topsecretvalue',
      STRIPE_WEBHOOK_SECRET: 'whsec_topsecretvalue',
    }).getPublicRestaurant();
    expect(payload).toMatchObject({
      profile: { name: 'Ember & Oak' },
      stripePublishableKey: 'pk_test_abc123',
      paymentsEnabled: true,
      paymentsStub: false,
    });
    const json = JSON.stringify(payload);
    expect(json).not.toContain('sk_test');
    expect(json).not.toContain('whsec');
    expect(json).not.toContain('topsecretvalue');
  });

  it('stub mode: null key in the public payload', async () => {
    const payload = await serviceWith({}).getPublicRestaurant();
    expect(payload).toMatchObject({
      stripePublishableKey: null,
      paymentsEnabled: false,
      paymentsStub: true,
    });
  });

  it('no config injected (bare unit construction): stub defaults', async () => {
    const service = new RestaurantConfigService({} as never);
    (
      service as unknown as {
        settings: { getPublicRestaurant: () => Promise<object> };
      }
    ).settings = { getPublicRestaurant: async () => ({}) };
    await expect(service.getPublicRestaurant()).resolves.toMatchObject({
      stripePublishableKey: null,
      paymentsEnabled: false,
      paymentsStub: true,
    });
  });
});
