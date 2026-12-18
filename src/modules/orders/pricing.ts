/**
 * Pure order-pricing maths (unit-tested, integer cents everywhere).
 *
 * Stacking order (design handoff, fixed and tested):
 *   1. Promo code discount on the subtotal (percent/fixed/free-delivery).
 *   2. Tax on (subtotal - promo discount) at the milli-percent rate
 *      (8875 = 8.875%), rounded half-up PER ORDER, never per line.
 *      Gift cards and points are payment methods, not discounts, so
 *      they do not reduce the taxable base.
 *   3. Delivery fee (waived by a free-delivery promo or the
 *      free-delivery threshold) and the guest-chosen tip (none
 *      pre-selected: default 0).
 *   4. Gift card balance applied to the resulting total.
 *   5. Loyalty points applied last, in whole redemption blocks
 *      (e.g. 500 pts = $25) against whatever remains.
 * The card / pay-at-pickup amount is what is left; totals reconcile to
 * the cent: subtotal - discount + tax + delivery + tip
 *              - giftCard - pointsValue = totalCents.
 */

import { percentDiscountCents } from '../promotions/promo-validation';

export { divideRoundHalfUp } from '../../common/utils/money.util';
import { divideRoundHalfUp } from '../../common/utils/money.util';

export interface PromoTerms {
  type: 'PERCENT' | 'FIXED_AMOUNT' | 'FREE_DELIVERY';
  percentOff: number | null;
  amountOffCents: number | null;
  maxDiscountCents: number | null;
}

export interface PricingInput {
  /** Sum of line totals (unit price incl. variant + modifiers, x qty). */
  subtotalCents: number;
  promo: PromoTerms | null;
  orderType: 'PICKUP' | 'DELIVERY';
  deliveryFeeCents: number;
  freeDeliveryThresholdCents: number | null;
  taxRateMilliPercent: number;
  tipCents: number;
  giftCardBalanceCents: number;
  loyalty: {
    pointsBalance: number;
    pointsRequested: number;
    redeemPoints: number; // points per block, e.g. 500
    redeemValueCents: number; // value per block, e.g. 2500
  } | null;
}

export interface PricingBreakdown {
  subtotalCents: number;
  discountCents: number;
  promoApplied: boolean;
  freeDeliveryApplied: boolean;
  taxRateMilliPercent: number;
  taxCents: number;
  deliveryFeeCents: number;
  tipCents: number;
  giftCardAppliedCents: number;
  pointsRedeemed: number;
  pointsValueCents: number;
  /** Amount still to pay by card / at pickup. */
  totalCents: number;
  /** Commission-saved base: excl. tax, tip, delivery, gift redemption. */
  commissionableBaseCents: number;
}

export function priceOrder(input: PricingInput): PricingBreakdown {
  // Round-10: every money/rate input is sanitized to integer cents /
  // a sane rate here, the single pricing entry point, so a fractional
  // or negative config/DB value can never yield fractional cents, a
  // negative tax, or a total that does not reconcile.
  const cents = (v: number) => Math.max(0, Math.trunc(v) || 0);
  const subtotal = cents(input.subtotalCents);
  const taxRateMilliPercent = Math.min(100_000, cents(input.taxRateMilliPercent));
  const freeDeliveryThresholdCents =
    input.freeDeliveryThresholdCents === null
      ? null
      : cents(input.freeDeliveryThresholdCents);

  // 1. Promo.
  let discount = 0;
  let freeDelivery = false;
  if (input.promo) {
    if (input.promo.type === 'PERCENT' && input.promo.percentOff) {
      discount = percentDiscountCents(subtotal, input.promo.percentOff);
      if (input.promo.maxDiscountCents !== null) {
        discount = Math.min(discount, cents(input.promo.maxDiscountCents));
      }
    } else if (input.promo.type === 'FIXED_AMOUNT' && input.promo.amountOffCents) {
      discount = cents(input.promo.amountOffCents);
    } else if (input.promo.type === 'FREE_DELIVERY' && input.orderType === 'DELIVERY') {
      // A free-delivery promo on a pickup order grants nothing and must
      // not be consumed (promoApplied stays false; caller skips claiming).
      freeDelivery = true;
    }
    discount = Math.min(Math.max(0, discount), subtotal);
  }
  const discountedSubtotal = subtotal - discount;

  // 2. Tax per order, half-up, on the promo-discounted subtotal.
  const taxCents = divideRoundHalfUp(
    discountedSubtotal * taxRateMilliPercent,
    100_000,
  );

  // 3. Delivery + tip.
  const rawDeliveryFee =
    input.orderType === 'DELIVERY' ? cents(input.deliveryFeeCents) : 0;
  let deliveryFee = rawDeliveryFee;
  const thresholdMet =
    freeDeliveryThresholdCents !== null &&
    discountedSubtotal >= freeDeliveryThresholdCents;
  if (input.orderType === 'DELIVERY' && (freeDelivery || thresholdMet)) {
    deliveryFee = 0;
    freeDelivery = true;
  }
  const tip = cents(input.tipCents);

  const beforeGiftAndPoints = discountedSubtotal + taxCents + deliveryFee + tip;

  // 4. Gift card.
  const giftApplied = Math.min(
    cents(input.giftCardBalanceCents),
    beforeGiftAndPoints,
  );
  const afterGift = beforeGiftAndPoints - giftApplied;

  // 5. Loyalty points, whole blocks only, capped at the remainder.
  let pointsRedeemed = 0;
  let pointsValue = 0;
  const redeemPoints = input.loyalty ? cents(input.loyalty.redeemPoints) : 0;
  const redeemValueCents = input.loyalty ? cents(input.loyalty.redeemValueCents) : 0;
  if (input.loyalty && redeemPoints > 0 && redeemValueCents > 0 && afterGift > 0) {
    const usable = Math.min(
      cents(input.loyalty.pointsRequested),
      cents(input.loyalty.pointsBalance),
    );
    const blocksByPoints = Math.floor(usable / redeemPoints);
    const blocksByValue = Math.ceil(afterGift / redeemValueCents);
    const blocks = Math.min(blocksByPoints, blocksByValue);
    pointsRedeemed = blocks * redeemPoints;
    pointsValue = Math.min(blocks * redeemValueCents, afterGift);
  }

  return {
    subtotalCents: subtotal,
    discountCents: discount,
    // Round-10: a promo that grants nothing (0% / $0 / rounds to 0 /
    // free delivery already earned via the threshold or a $0 fee) is
    // NOT applied, so checkout never consumes its usage/one-per-guest
    // allowance for zero benefit.
    promoApplied:
      input.promo !== null &&
      (discount > 0 ||
        (input.promo.type === 'FREE_DELIVERY' &&
          input.orderType === 'DELIVERY' &&
          rawDeliveryFee > 0 &&
          !thresholdMet)),
    freeDeliveryApplied: freeDelivery && input.orderType === 'DELIVERY',
    taxRateMilliPercent,
    taxCents,
    deliveryFeeCents: deliveryFee,
    tipCents: tip,
    giftCardAppliedCents: giftApplied,
    pointsRedeemed,
    pointsValueCents: pointsValue,
    totalCents: afterGift - pointsValue,
    commissionableBaseCents: discountedSubtotal,
  };
}

/** Points earned for a completed order: whole dollars of discounted subtotal. */
export function pointsEarnedForOrder(
  discountedSubtotalCents: number,
  earnPointsPerDollar: number,
): number {
  const rate = Math.min(100, Math.max(0, Math.trunc(earnPointsPerDollar) || 0));
  return Math.floor(Math.max(0, discountedSubtotalCents) / 100) * rate;
}

// ------------------------------------------------------------ money guards
// Pure guards shared by OrdersService (unit-tested without a database).

/** Menu DTO cap for a single dish/variant price, in cents ($10,000). */
export const MAX_UNIT_PRICE_CENTS = 1_000_000;

/** Reject negative / absurd unit prices (variant + modifiers included). */
export function assertUnitPriceCents(unitPriceCents: number): number {
  if (
    !Number.isInteger(unitPriceCents) ||
    unitPriceCents < 0 ||
    unitPriceCents > MAX_UNIT_PRICE_CENTS
  ) {
    throw new Error(
      `unit price ${unitPriceCents} cents is outside the allowed 0..${MAX_UNIT_PRICE_CENTS} range`,
    );
  }
  return unitPriceCents;
}

/** Validate a JSON-config money/count value; fall back when out of range. */
export function sanitizeConfigInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : fallback;
}

/** Kitchen may only fulfil orders that are paid, pay-at-pickup, or free. */
export function canFulfilOrder(order: {
  paymentStatus: string;
  totalCents: number;
}): boolean {
  return (
    order.totalCents <= 0 ||
    order.paymentStatus === 'PAID' ||
    order.paymentStatus === 'PAY_AT_PICKUP'
  );
}

/** Card-payment retry is only for live, still-unpaid orders. */
export function canRetryPayment(order: {
  status: string;
  paymentStatus: string;
  totalCents: number;
}): boolean {
  return (
    order.totalCents > 0 &&
    ['NEW', 'ACCEPTED', 'PREPARING'].includes(order.status) &&
    ['UNPAID', 'PENDING', 'FAILED'].includes(order.paymentStatus)
  );
}

/** Unpaid card orders auto-cancel (balances restored) after this TTL. */
export const UNPAID_ORDER_TTL_MS = 30 * 60_000;
/** Shorter grace after a declined/failed attempt (guest may retry). */
export const FAILED_ORDER_TTL_MS = 15 * 60_000;

export function isUnpaidOrderExpired(
  order: { status: string; paymentStatus: string; totalCents: number; placedAt: Date },
  now = new Date(),
): boolean {
  if (order.status !== 'NEW' || order.totalCents <= 0) return false;
  const age = now.getTime() - order.placedAt.getTime();
  if (order.paymentStatus === 'FAILED') return age >= FAILED_ORDER_TTL_MS;
  if (order.paymentStatus === 'PENDING' || order.paymentStatus === 'UNPAID') {
    return age >= UNPAID_ORDER_TTL_MS;
  }
  return false;
}

/** Pickup code is a collection secret: never expose it before READY. */
export function pickupCodeVisible(status: string): boolean {
  return ['READY', 'OUT_FOR_DELIVERY', 'COLLECTED', 'DELIVERED'].includes(status);
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `•••${digits.slice(-4)}` : '•••';
}

export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const [local, domain] = email.split('@');
  if (!domain) return '•••';
  return `${(local ?? '').slice(0, 1)}•••@${domain}`;
}

/** Canonical implementation lives in gift-cards/gift-card-money.ts. */
export { normalizeGiftCardSecret } from '../gift-cards/gift-card-money';

