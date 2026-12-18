/**
 * Promo rules — pure maths that decides if a promo code can be used and how
 * much discount it gives. This is business logic, not input checking; input
 * checks are in promotions.validation.ts.
 */
import { divideRoundHalfUp, formatCents } from '../../common/utils/money.util';
import { normalizeCode } from '../../common/utils/security.util';
import { localDateOf } from '../reservations/reservation-engine';

export interface PromoRow {
  code: string;
  type: 'PERCENT' | 'FIXED_AMOUNT' | 'FREE_DELIVERY';
  percentOff: number | null;
  amountOffCents: number | null;
  minSubtotalCents: number;
  maxDiscountCents: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  usageLimit: number | null;
  usedCount: number;
  isActive: boolean;
  deletedAt: Date | null;
}

export type PromoRejectionReason =
  | 'NOT_FOUND'
  | 'INACTIVE'
  | 'NOT_STARTED'
  | 'EXPIRED'
  | 'MIN_SUBTOTAL_NOT_MET'
  | 'USAGE_LIMIT_REACHED';

export type PromoEvaluation =
  | {
      valid: true;
      code: string;
      type: PromoRow['type'];
      /** Discount against the subtotal (0 for FREE_DELIVERY). */
      discountCents: number;
      /** Delivery fee waived (FREE_DELIVERY only). */
      deliveryDiscountCents: number;
      subtotalCents: number;
      subtotalAfterDiscountCents: number;
    }
  | { valid: false; reason: PromoRejectionReason; message: string };

/** Shared PERCENT rounding: half-up to the cent (same as order pricing). */
export function percentDiscountCents(subtotalCents: number, percentOff: number): number {
  const subtotal = Math.max(0, Math.trunc(subtotalCents));
  const percent = Math.min(100, Math.max(0, Math.trunc(percentOff)));
  return divideRoundHalfUp(subtotal * percent, 100);
}

const money = formatCents;

/**
 * Promo validation rules (pure; the service maps rejections to the
 * error envelope). Money is integer cents; PERCENT discounts round
 * half-up to the cent (unified with orders/pricing.ts) and respect
 * maxDiscountCents; FIXED_AMOUNT never exceeds
 * the subtotal; FREE_DELIVERY waives the delivery fee only.
 * Validation never consumes usage — order placement increments
 * usedCount inside its transaction.
 */
export function evaluatePromo(
  promo: PromoRow | null,
  input: { subtotalCents: number; deliveryFeeCents?: number },
  now = new Date(),
): PromoEvaluation {
  if (!promo || promo.deletedAt) {
    return { valid: false, reason: 'NOT_FOUND', message: 'Promo code was not found.' };
  }
  if (!promo.isActive) {
    return {
      valid: false,
      reason: 'INACTIVE',
      message: `Promo code "${promo.code}" is not active.`,
    };
  }
  if (promo.startsAt && now < promo.startsAt) {
    return {
      valid: false,
      reason: 'NOT_STARTED',
      message: `Promo code "${promo.code}" is not valid yet. It starts on ${localDateOf(promo.startsAt)}.`,
    };
  }
  if (promo.endsAt && now > promo.endsAt) {
    return {
      valid: false,
      reason: 'EXPIRED',
      message: `Promo code "${promo.code}" expired on ${localDateOf(promo.endsAt)}.`,
    };
  }
  if (Math.max(0, Math.trunc(input.subtotalCents) || 0) < promo.minSubtotalCents) {
    return {
      valid: false,
      reason: 'MIN_SUBTOTAL_NOT_MET',
      message: `Promo code "${promo.code}" needs a subtotal of at least ${money(promo.minSubtotalCents)}; your subtotal is ${money(Math.max(0, Math.trunc(input.subtotalCents) || 0))}.`,
    };
  }
  if (promo.usageLimit !== null && promo.usedCount >= promo.usageLimit) {
    return {
      valid: false,
      reason: 'USAGE_LIMIT_REACHED',
      message: `Promo code "${promo.code}" has reached its usage limit.`,
    };
  }

  const subtotalCents = Math.max(0, Math.trunc(input.subtotalCents));
  let discountCents = 0;
  let deliveryDiscountCents = 0;
  if (promo.type === 'PERCENT') {
    discountCents = percentDiscountCents(subtotalCents, promo.percentOff ?? 0);
    if (promo.maxDiscountCents !== null) {
      discountCents = Math.min(discountCents, Math.max(0, promo.maxDiscountCents));
    }
  } else if (promo.type === 'FIXED_AMOUNT') {
    discountCents = Math.min(Math.max(0, promo.amountOffCents ?? 0), subtotalCents);
  } else {
    deliveryDiscountCents = Math.max(0, Math.trunc(input.deliveryFeeCents ?? 0));
  }
  discountCents = Math.min(Math.max(0, discountCents), subtotalCents);

  return {
    valid: true,
    code: promo.code,
    type: promo.type,
    discountCents,
    deliveryDiscountCents,
    subtotalCents,
    subtotalAfterDiscountCents: subtotalCents - discountCents,
  };
}

export function normalizePromoCode(code: string): string {
  return normalizeCode(code);
}
