import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { resolveGiftCardHmacKey } from '../../common/utils/security.util';
import { formatCents } from '../../common/utils/money.util';
import type { Env } from '../../config/env.schema';
import { PrismaService } from '../../database/prisma.service';
import { getSetting, validationError } from '../audit-logs/shared.util';
import { sanitizeGiftCardConfig } from './gift-card-money';

export interface GiftCardConfig {
  amountOptionsCents: number[];
  customMinCents: number;
  customMaxCents: number;
  neverExpires: boolean;
  expiryMonths?: number;
  [key: string]: unknown;
}

export const GIFT_CARD_DEFAULTS: GiftCardConfig = {
  amountOptionsCents: [2500, 5000, 7500, 10000, 15000, 25000],
  customMinCents: 1000,
  customMaxCents: 100000,
  neverExpires: true,
};

/** Pure ledger maths (unit-tested): partial redemption, never negative. */
export function applyRedemption(balanceCents: number, amountCents: number): {
  balanceAfterCents: number;
  status: 'ACTIVE' | 'PARTIALLY_REDEEMED' | 'FULLY_REDEEMED';
} {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw validationError('Redemption amount must be a positive whole number of cents.', 'amountCents');
  }
  if (amountCents > balanceCents) {
    throw new AppError(
      ErrorCodes.CONFLICT,
      `Gift card balance is ${formatCents(balanceCents)}; you cannot redeem ${formatCents(amountCents)}.`,
      HttpStatus.CONFLICT,
    );
  }
  const balanceAfterCents = balanceCents - amountCents;
  return {
    balanceAfterCents,
    status: balanceAfterCents === 0 ? 'FULLY_REDEEMED' : 'PARTIALLY_REDEEMED',
  };
}

export function applyAdjustment(
  balanceCents: number,
  deltaCents: number,
  initialAmountCents?: number,
): number {
  if (!Number.isInteger(deltaCents) || deltaCents === 0) {
    throw validationError('Adjustment must be a non-zero whole number of cents.', 'deltaCents');
  }
  const next = balanceCents + deltaCents;
  if (next < 0) {
    throw validationError(
      `Adjustment of ${formatCents(deltaCents)} would take the balance below zero (current balance ${formatCents(balanceCents)}).`,
      'deltaCents',
    );
  }
  // Round-6: balance may never exceed face value (DB check
  // GiftCard_balance_lte_initial). Reject with an exact 400 here
  // instead of surfacing the raw constraint error as a 500.
  if (initialAmountCents !== undefined && next > initialAmountCents) {
    throw validationError(
      `Adjustment of ${formatCents(deltaCents)} would take the balance to ${formatCents(next)}, above the card's face value of ${formatCents(initialAmountCents)}. Issue a new card for additional value.`,
      'deltaCents',
    );
  }
  return next;
}

export interface PendingOrderMeta {
  amountCents: number;
  quantity: number;
  designId?: string;
  deliveryMethod: string;
  scheduledAt?: string;
  recipientName?: string;
  recipientEmail?: string;
  senderName: string;
  buyerEmail: string;
  message?: string;
  occasion?: string;
  buyerUserId?: string;
}

/** Shared gift-card config + secret-key context (see GiftCardsService facade). */
export class GiftCardContext {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  hmacKey(): string {
    return resolveGiftCardHmacKey(this.config);
  }

  async getConfig(): Promise<GiftCardConfig> {
    const raw = await getSetting(this.prisma, 'giftcards.config', GIFT_CARD_DEFAULTS);
    return sanitizeGiftCardConfig(
      raw as Record<string, unknown>,
      GIFT_CARD_DEFAULTS,
    ) as GiftCardConfig;
  }
}

/**
 * Round 55B aggregate linkage for gift-card purchase events.
 * Creation sites (payments settlement/refunds) set
 * aggregateType='GiftCard', aggregateId = payment.giftCardId ??
 * payment.id, and carry paymentId in the payload — the aggregate
 * alone cannot name the payment once a card exists, so the
 * payload id is linkage by design. It is only honoured when the
 * payment row links back to the aggregate: the payment itself
 * (pre-issuance, giftCardId still null), its first issued card
 * (payment.giftCardId, stamped at issuance), or any card in
 * providerMeta.issuedGiftCardIds. A payload paymentId naming
 * another guest's purchase fails this check and the handler
 * refuses instead of issuing/clawing back that guest's cards.
 */
export function giftPurchaseAggregateMatches(
  aggregateId: string,
  payment: { id: string; giftCardId?: string | null },
  issuedGiftCardIds: unknown,
): boolean {
  if (aggregateId === payment.id || aggregateId === payment.giftCardId) {
    return true;
  }
  return Array.isArray(issuedGiftCardIds)
    && issuedGiftCardIds.some((id) => id === aggregateId);
}
