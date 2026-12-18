import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { randomUUID } from 'crypto';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';

/**
 * Round 12 — did a failed provider call possibly take effect at Stripe?
 * Ambiguous failures (connection lost / provider 5xx / timeout / any
 * non-Stripe error thrown after the call, e.g. the DB stamp that
 * follows it) may have created the intent/refund even though we never
 * saw the response: the local row must stay PENDING (reserved) so a
 * retry reconciles via the idempotency key instead of issuing a second
 * refund/intent. Definitive rejections (card declined, invalid
 * request, authentication, rate limit — Stripe answered and did not
 * process) are safe to mark FAILED and retry fresh.
 */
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

/**
 * Round 20B — explicit Stripe API version pin.
 *
 * This is exactly the default `stripe@17.5.0` already sends
 * (`2024-12-18.acacia`, verified against the installed SDK), so
 * pinning it changes no live behaviour today. It exists so a future
 * SDK upgrade cannot silently change the API version of live
 * payment calls: Stripe SDK releases bump their default API
 * version, and the SDK types only accept that release's latest
 * version, so upgrading the SDK will fail typecheck here until this
 * pin is deliberately moved. Moving it requires, in the same
 * change: reviewing the Stripe API changelog between versions for
 * PaymentIntent/Charge/Refund/Dispute, and confirming the webhook
 * endpoint's configured API version in the Stripe Dashboard
 * (webhook payload shape follows the endpoint version, NOT this
 * client pin — `charge.refunded` refund-list handling in
 * webhook-logic.ts depends on that payload).
 */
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

/**
 * Stripe integration. With STRIPE_SECRET_KEY set, real test/live calls;
 * without it, clearly-labelled stub intents so the demo flow completes.
 * Webhook verification always requires the real secret + raw body.
 */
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
        'Stripe is not configured. Set STRIPE_SECRET_KEY in apps/api/.env.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!this.client) {
      // Round 12: bound every provider call well inside the HTTP
      // request timeout (default 60s; Stripe's own default is 80s, so
      // a hung provider outlived the request and the client retry
      // raced the still-running handler). SDK network retries reuse
      // the request idempotency key, so a lost response reconciles
      // instead of double-creating.
      this.client = new Stripe(key, {
        // Round 20B: pin the API version (see STRIPE_API_VERSION).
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
