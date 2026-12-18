import { pointsEarnedForOrder, priceOrder, type PricingInput } from './pricing';
import { ORDER_TRANSITIONS, canTransition } from '../../common/utils/state-machine.util';

const base: PricingInput = {
  subtotalCents: 10000,
  promo: null,
  orderType: 'PICKUP',
  deliveryFeeCents: 495,
  freeDeliveryThresholdCents: 7500,
  taxRateMilliPercent: 8875,
  tipCents: 0,
  giftCardBalanceCents: 0,
  loyalty: null,
};

describe('order pricing', () => {
  it('tax is milli-percent (8.875%), per order, half-up', () => {
    // $100.00 * 8.875% = $8.875 -> $8.88
    expect(priceOrder(base).taxCents).toBe(888);
    // $10.00 * 8.875% = $0.8875 -> $0.89
    expect(priceOrder({ ...base, subtotalCents: 1000 }).taxCents).toBe(89);
    // exact half cent rounds up: $4.00 * 8.875% = $0.355 -> $0.36
    expect(priceOrder({ ...base, subtotalCents: 400 }).taxCents).toBe(36);
  });

  it('no tip is pre-selected and pickup has no delivery fee', () => {
    const b = priceOrder(base);
    expect(b.tipCents).toBe(0);
    expect(b.deliveryFeeCents).toBe(0);
    expect(b.totalCents).toBe(10000 + 888);
  });

  it('percent promo discounts before tax; tax base excludes the discount', () => {
    const b = priceOrder({
      ...base,
      promo: { type: 'PERCENT', percentOff: 10, amountOffCents: null, maxDiscountCents: null },
    });
    expect(b.discountCents).toBe(1000);
    // tax on $90 = $7.9875 -> $7.99
    expect(b.taxCents).toBe(799);
    expect(b.totalCents).toBe(9000 + 799);
    expect(b.commissionableBaseCents).toBe(9000);
  });

  it('percent promo respects the max-discount cap', () => {
    const b = priceOrder({
      ...base,
      promo: { type: 'PERCENT', percentOff: 50, amountOffCents: null, maxDiscountCents: 2000 },
    });
    expect(b.discountCents).toBe(2000);
  });

  it('fixed promo never exceeds the subtotal', () => {
    const b = priceOrder({
      ...base, subtotalCents: 1500,
      promo: { type: 'FIXED_AMOUNT', percentOff: null, amountOffCents: 5000, maxDiscountCents: null },
    });
    expect(b.discountCents).toBe(1500);
    expect(b.taxCents).toBe(0);
    expect(b.totalCents).toBe(0);
  });

  it('delivery fee applies below the threshold and is waived at/above it', () => {
    const small = priceOrder({ ...base, orderType: 'DELIVERY', subtotalCents: 3000 });
    expect(small.deliveryFeeCents).toBe(495);
    const large = priceOrder({ ...base, orderType: 'DELIVERY', subtotalCents: 7500 });
    expect(large.deliveryFeeCents).toBe(0);
    expect(large.freeDeliveryApplied).toBe(true);
  });

  it('free-delivery promo waives the fee without a subtotal discount', () => {
    const b = priceOrder({
      ...base, orderType: 'DELIVERY', subtotalCents: 3000,
      promo: { type: 'FREE_DELIVERY', percentOff: null, amountOffCents: null, maxDiscountCents: null },
    });
    expect(b.discountCents).toBe(0);
    expect(b.deliveryFeeCents).toBe(0);
  });

  it('stacking order: promo -> gift card -> points, reconciling to the cent', () => {
    const b = priceOrder({
      ...base,
      orderType: 'DELIVERY',
      tipCents: 1500,
      promo: { type: 'PERCENT', percentOff: 10, amountOffCents: null, maxDiscountCents: null },
      giftCardBalanceCents: 5000,
      loyalty: { pointsBalance: 717, pointsRequested: 500, redeemPoints: 500, redeemValueCents: 2500 },
    });
    // subtotal 10000, promo -1000 = 9000; tax 799; delivery free (>=7500);
    // tip 1500 -> 11299; gift -5000 -> 6299; points block -$25 -> 3799.
    expect(b.discountCents).toBe(1000);
    expect(b.taxCents).toBe(799);
    expect(b.deliveryFeeCents).toBe(0);
    expect(b.giftCardAppliedCents).toBe(5000);
    expect(b.pointsRedeemed).toBe(500);
    expect(b.pointsValueCents).toBe(2500);
    expect(b.totalCents).toBe(3799);
    expect(
      b.subtotalCents - b.discountCents + b.taxCents + b.deliveryFeeCents +
        b.tipCents - b.giftCardAppliedCents - b.pointsValueCents,
    ).toBe(b.totalCents);
  });

  it('gift card is capped at the amount due (balance left over stays)', () => {
    const b = priceOrder({ ...base, subtotalCents: 2000, giftCardBalanceCents: 10000 });
    expect(b.giftCardAppliedCents).toBe(2000 + b.taxCents);
    expect(b.totalCents).toBe(0);
  });

  it('points redeem in whole blocks only and never exceed the balance', () => {
    const b = priceOrder({
      ...base,
      loyalty: { pointsBalance: 717, pointsRequested: 717, redeemPoints: 500, redeemValueCents: 2500 },
    });
    expect(b.pointsRedeemed).toBe(500);
    const none = priceOrder({
      ...base,
      loyalty: { pointsBalance: 499, pointsRequested: 499, redeemPoints: 500, redeemValueCents: 2500 },
    });
    expect(none.pointsRedeemed).toBe(0);
    expect(none.pointsValueCents).toBe(0);
  });

  it('points value is capped at what remains after the gift card', () => {
    const b = priceOrder({
      ...base, subtotalCents: 3000, giftCardBalanceCents: 2000,
      loyalty: { pointsBalance: 2000, pointsRequested: 2000, redeemPoints: 500, redeemValueCents: 2500 },
    });
    // due after gift: 3000 + 266 tax - 2000 = 1266; one block covers it,
    // value capped at 1266, only 500 points spent.
    expect(b.pointsRedeemed).toBe(500);
    expect(b.pointsValueCents).toBe(1266);
    expect(b.totalCents).toBe(0);
  });

  it('earn: 1 point per whole dollar of discounted subtotal', () => {
    expect(pointsEarnedForOrder(9000, 1)).toBe(90);
    expect(pointsEarnedForOrder(9099, 1)).toBe(90);
    expect(pointsEarnedForOrder(0, 1)).toBe(0);
  });
});

describe('order state machine', () => {
  it('pickup and delivery pipelines, cancel only from early states', () => {
    expect(canTransition(ORDER_TRANSITIONS, 'NEW', 'ACCEPTED')).toBe(true);
    expect(canTransition(ORDER_TRANSITIONS, 'READY', 'COLLECTED')).toBe(true);
    expect(canTransition(ORDER_TRANSITIONS, 'READY', 'OUT_FOR_DELIVERY')).toBe(true);
    expect(canTransition(ORDER_TRANSITIONS, 'OUT_FOR_DELIVERY', 'DELIVERED')).toBe(true);
    expect(canTransition(ORDER_TRANSITIONS, 'READY', 'CANCELLED')).toBe(false);
    expect(canTransition(ORDER_TRANSITIONS, 'DELIVERED', 'PREPARING')).toBe(false);
  });
});
