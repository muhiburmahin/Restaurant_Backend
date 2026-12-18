import type { Env } from './env.schema';

/**
 * Round 21C — browser payments config for GET /public/restaurant.
 *
 * Stripe.js needs the publishable key in the browser; without it
 * checkout cannot initialise even though the API creates real
 * PaymentIntents. The publishable key is designed to be public, so
 * the API serves it — the secret and webhook keys are never read
 * here beyond the secret's presence, and never leave the server.
 *
 * Semantics (tri-state, so the frontend never guesses):
 * - real payments: secret + publishable set ->
 *   { stripePublishableKey: 'pk_...', paymentsEnabled: true,
 *     paymentsStub: false } — initialise Stripe.js with the key.
 * - stub/demo: no secret (intents are labelled stubs) ->
 *   { stripePublishableKey: null, paymentsEnabled: false,
 *     paymentsStub: true } — a publishable key set without a secret
 *   is withheld: initialising Stripe.js against stub intents would
 *   only fail in the browser.
 * - misconfigured dev (secret without publishable; production
 *   refuses to boot in this state, see env.schema.ts) ->
 *   { stripePublishableKey: null, paymentsEnabled: false,
 *     paymentsStub: false } — real intents exist but the browser
 *   cannot confirm them; show payments unavailable, never stub-confirm.
 */
export interface PublicPaymentsConfig {
  stripePublishableKey: string | null;
  paymentsEnabled: boolean;
  paymentsStub: boolean;
}

export function publicPaymentsConfig(
  env: Pick<Env, 'STRIPE_PUBLISHABLE_KEY' | 'STRIPE_SECRET_KEY'>,
): PublicPaymentsConfig {
  const hasSecret = Boolean(env.STRIPE_SECRET_KEY);
  const publishableKey = env.STRIPE_PUBLISHABLE_KEY ?? null;
  return {
    stripePublishableKey: hasSecret ? publishableKey : null,
    paymentsEnabled: hasSecret && publishableKey !== null,
    paymentsStub: !hasSecret,
  };
}
