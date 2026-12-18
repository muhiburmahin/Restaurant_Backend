import {
  STRIPE_API_VERSION,
  StripeService,
} from '../../integrations/stripe/stripe.service';

/**
 * Round 20B — the Stripe client must send an explicitly pinned API
 * version, equal to the stripe@17.5.0 default it replaces, so an SDK
 * upgrade cannot silently change live payment-call semantics.
 */
describe('stripe apiVersion pin (round 20B)', () => {
  function serviceWithKey(): StripeService {
    const config = {
      get: (key: string) =>
        key === 'STRIPE_SECRET_KEY' ? 'sk_test_round20b' : 'usd',
    };
    return new StripeService(config as never);
  }

  it('pins the API version the installed SDK defaults to', () => {
    expect(STRIPE_API_VERSION).toBe('2024-12-18.acacia');
    const client = serviceWithKey().getClient();
    // getApiField is runtime-public but absent from the SDK types.
    const version = (
      client as unknown as { getApiField(key: string): unknown }
    ).getApiField('version');
    expect(version).toBe('2024-12-18.acacia');
  });

  it('reuses the same pinned client instance', () => {
    const service = serviceWithKey();
    expect(service.getClient()).toBe(service.getClient());
  });
});
