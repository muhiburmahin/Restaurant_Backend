import type { Env } from './env.schema';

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
