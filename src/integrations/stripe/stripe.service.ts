import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { randomUUID } from 'crypto';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';

export function isAmbiguousProviderError(err: unknown): boolean {
  const name =
    err && typeof err === 'object'
      ? (err as Record<string, unknown>).name
      : undefined;
  if (typeof name === 'string' && name.startsWith('Stripe')) {
    return name === 'StripeConnectionError' || name === 'StripeAPIError';
  }
  // Not a Stripe answer at all (network stack, DB failure after the
  // provider call, ...): the provider outcome is unknown.
  return true;
}

export const STRIPE_API_VERSION = '2024-12-18.acacia' as const;

export interface PaymentIntentResult {
  id: string;
  clientSecret: string | null;
  status: string;
  amountCents: number;
  currency: string;
  /** true when no Stripe key is configured: demo only, never a real charge. */
  stub: boolean;
}

@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name);
  private client: Stripe | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {}

  get isConfigured(): boolean {
    return Boolean(this.config.get('STRIPE_SECRET_KEY', { infer: true }));
  }

  get currency(): string {
    return this.config.get('STRIPE_CURRENCY', { infer: true });
  }

  getClient(): Stripe {
    const key = this.config.get('STRIPE_SECRET_KEY', { infer: true });
    if (!key) {
      throw new AppError(
        ErrorCodes.INTEGRATION_NOT_CONFIGURED,
        'Stripe is not configured. Set STRIPE_SECRET_KEY in .env.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!this.client) {
      this.client = new Stripe(key, {
        apiVersion: STRIPE_API_VERSION,
        typescript: true,
        timeout: 20_000,
        maxNetworkRetries: 2,
      });
    }
    return this.client;
  }

  async createPaymentIntent(params: {
    amountCents: number;
    currency?: string;
    idempotencyKey?: string;
    metadata?: Record<string, string>;
    description?: string;
  }): Promise<PaymentIntentResult> {
    const currency = params.currency ?? this.currency;
    if (!this.isConfigured) {
      const id = `stub_pi_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
      this.logger.warn(
        `Stripe stub mode: fake PaymentIntent ${id} for ${params.amountCents} ${currency} (no real charge).`,
      );
      return {
        id,
        clientSecret: `${id}_secret_stub`,
        status: 'requires_payment_method',
        amountCents: params.amountCents,
        currency,
        stub: true,
      };
    }
    const intent = await this.getClient().paymentIntents.create(
      {
        amount: params.amountCents,
        currency,
        automatic_payment_methods: { enabled: true },
        metadata: params.metadata,
        description: params.description,
      },
      params.idempotencyKey
        ? { idempotencyKey: params.idempotencyKey }
        : undefined,
    );
    return {
      id: intent.id,
      clientSecret: intent.client_secret,
      status: intent.status,
      amountCents: intent.amount,
      currency: intent.currency,
      stub: false,
    };
  }

  /** Verify a webhook signature against the RAW request body. Throws on mismatch. */
  verifyWebhookSignature(rawBody: Buffer, signature: string): Stripe.Event {
    const secret = this.config.get('STRIPE_WEBHOOK_SECRET', { infer: true });
    if (!secret) {
      throw new AppError(
        ErrorCodes.INTEGRATION_NOT_CONFIGURED,
        'Stripe webhooks are not configured. Set STRIPE_WEBHOOK_SECRET.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    try {
      return this.getClient().webhooks.constructEvent(rawBody, signature, secret);
    } catch {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Stripe webhook signature verification failed.',
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}
