import { createHmac } from 'crypto';
import {
  assertUnitPriceCents,
  canFulfilOrder,
  canRetryPayment,
  isUnpaidOrderExpired,
  maskEmail,
  maskPhone,
  normalizeGiftCardSecret,
  pickupCodeVisible,
  priceOrder,
  sanitizeConfigInt,
  type PricingInput,
} from './pricing';
import { verifyAccessTokenUserId } from './optional-auth';

const base: PricingInput = {
  subtotalCents: 9999,
  promo: null,
  orderType: 'PICKUP',
  deliveryFeeCents: 495,
  freeDeliveryThresholdCents: null,
  taxRateMilliPercent: 8875,
  tipCents: 0,
  giftCardBalanceCents: 0,
  loyalty: null,
};

describe('order money guards', () => {
  it('promo percent rounding is half-up, unified with promo validation', () => {
    const b = priceOrder({
      ...base,
      promo: { type: 'PERCENT', percentOff: 10, amountOffCents: null, maxDiscountCents: null },
    });
    expect(b.discountCents).toBe(1000); // 9999 * 10% = 999.9 -> 1000
  });

  it('FREE_DELIVERY promo on pickup grants nothing and is not applied', () => {
    const b = priceOrder({
      ...base,
      promo: { type: 'FREE_DELIVERY', percentOff: null, amountOffCents: null, maxDiscountCents: null },
    });
    expect(b.promoApplied).toBe(false);
    expect(b.freeDeliveryApplied).toBe(false);
    expect(b.discountCents).toBe(0);
  });

  it('negative promo terms cannot create money', () => {
    const b = priceOrder({
      ...base,
      promo: { type: 'FIXED_AMOUNT', percentOff: null, amountOffCents: -5000, maxDiscountCents: null },
    });
    expect(b.discountCents).toBe(0);
  });

  it('unit price floor and cap', () => {
    expect(assertUnitPriceCents(0)).toBe(0);
    expect(assertUnitPriceCents(1_000_000)).toBe(1_000_000);
    expect(() => assertUnitPriceCents(-1)).toThrow();
    expect(() => assertUnitPriceCents(1_000_001)).toThrow();
    expect(() => assertUnitPriceCents(10.5)).toThrow();
  });

  it('JSON config money values are validated to range', () => {
    expect(sanitizeConfigInt(495, 100, 0, 100_000)).toBe(495);
    expect(sanitizeConfigInt(-5, 100, 0, 100_000)).toBe(100);
    expect(sanitizeConfigInt(1.5, 100, 0, 100_000)).toBe(100);
    expect(sanitizeConfigInt('495', 100, 0, 100_000)).toBe(100);
    expect(sanitizeConfigInt(999_999_999, 100, 0, 100_000)).toBe(100);
  });

  it('kitchen fulfilment requires paid / pay-at-pickup / zero total', () => {
    expect(canFulfilOrder({ paymentStatus: 'PAID', totalCents: 100 })).toBe(true);
    expect(canFulfilOrder({ paymentStatus: 'PAY_AT_PICKUP', totalCents: 100 })).toBe(true);
    expect(canFulfilOrder({ paymentStatus: 'PENDING', totalCents: 0 })).toBe(true);
    expect(canFulfilOrder({ paymentStatus: 'PENDING', totalCents: 100 })).toBe(false);
    expect(canFulfilOrder({ paymentStatus: 'FAILED', totalCents: 100 })).toBe(false);
    expect(canFulfilOrder({ paymentStatus: 'REFUNDED', totalCents: 100 })).toBe(false);
  });

  it('payment retry only for live unpaid orders', () => {
    const ok = { status: 'NEW', paymentStatus: 'FAILED', totalCents: 100 };
    expect(canRetryPayment(ok)).toBe(true);
    expect(canRetryPayment({ ...ok, paymentStatus: 'REFUNDED' })).toBe(false);
    expect(canRetryPayment({ ...ok, paymentStatus: 'PAY_AT_PICKUP' })).toBe(false);
    expect(canRetryPayment({ ...ok, paymentStatus: 'PAID' })).toBe(false);
    expect(canRetryPayment({ ...ok, status: 'COLLECTED' })).toBe(false);
    expect(canRetryPayment({ ...ok, status: 'CANCELLED' })).toBe(false);
    expect(canRetryPayment({ ...ok, totalCents: 0 })).toBe(false);
  });

  it('unpaid orders expire after TTL, failed sooner, paid never', () => {
    const placedAt = new Date('2026-12-18T00:00:00Z');
    const at = (min: number) => new Date(placedAt.getTime() + min * 60_000);
    const pending = { status: 'NEW', paymentStatus: 'PENDING', totalCents: 100, placedAt };
    expect(isUnpaidOrderExpired(pending, at(29))).toBe(false);
    expect(isUnpaidOrderExpired(pending, at(30))).toBe(true);
    expect(isUnpaidOrderExpired({ ...pending, paymentStatus: 'FAILED' }, at(15))).toBe(true);
    expect(isUnpaidOrderExpired({ ...pending, paymentStatus: 'PAID' }, at(999))).toBe(false);
    expect(isUnpaidOrderExpired({ ...pending, paymentStatus: 'PAY_AT_PICKUP' }, at(999))).toBe(false);
    expect(isUnpaidOrderExpired({ ...pending, status: 'ACCEPTED' }, at(999))).toBe(false);
  });

  it('pickup code hidden before READY; PII masked for guests', () => {
    expect(pickupCodeVisible('NEW')).toBe(false);
    expect(pickupCodeVisible('PREPARING')).toBe(false);
    expect(pickupCodeVisible('READY')).toBe(true);
    expect(maskPhone('+1 (212) 555-0123')).toBe('•••0123');
    expect(maskEmail('alex@example.com')).toBe('a•••@example.com');
    expect(maskEmail(null)).toBeNull();
  });

  it('gift secret normalization is uppercase everywhere', () => {
    expect(normalizeGiftCardSecret('  abc-def ')).toBe('ABC-DEF');
  });
});

describe('optional auth for loyalty redemption', () => {
  const secret = 'test-secret-at-least-32-characters-long';
  const sign = (payload: Record<string, unknown>, key = secret) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', key).update(`${header}.${body}`).digest('base64url');
    return `Bearer ${header}.${body}.${sig}`;
  };
  const now = 1_800_000_000;

  it('accepts a valid access token and returns its subject', () => {
    const token = sign({ sub: 'user-1', type: 'access', exp: now + 600 });
    expect(verifyAccessTokenUserId(token, secret, now)).toBe('user-1');
  });

  it('rejects expired, wrong-type, wrong-secret and missing tokens', () => {
    expect(verifyAccessTokenUserId(sign({ sub: 'u', type: 'access', exp: now - 1 }), secret, now)).toBeNull();
    expect(verifyAccessTokenUserId(sign({ sub: 'u', type: 'refresh', exp: now + 600 }), secret, now)).toBeNull();
    expect(verifyAccessTokenUserId(sign({ sub: 'u', type: 'access', exp: now + 600 }, 'other-secret'), secret, now)).toBeNull();
    expect(verifyAccessTokenUserId(undefined, secret, now)).toBeNull();
    expect(verifyAccessTokenUserId('Bearer garbage', secret, now)).toBeNull();
  });
});
