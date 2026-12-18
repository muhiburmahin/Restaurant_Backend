import { evaluatePromo, normalizePromoCode, type PromoRow } from './promo-validation';

const NOW = new Date('2026-12-17T12:00:00Z');

function promo(overrides: Partial<PromoRow> = {}): PromoRow {
  return {
    code: 'EMBER10',
    type: 'PERCENT',
    percentOff: 10,
    amountOffCents: null,
    minSubtotalCents: 0,
    maxDiscountCents: null,
    startsAt: null,
    endsAt: null,
    usageLimit: null,
    usedCount: 0,
    isActive: true,
    deletedAt: null,
    ...overrides,
  };
}

describe('evaluatePromo', () => {
  it('PERCENT discount rounds half-up to the cent (unified with order pricing)', () => {
    const result = evaluatePromo(promo(), { subtotalCents: 9999 }, NOW);
    expect(result).toMatchObject({
      valid: true,
      discountCents: 1000, // half-up(9999 * 10% = 999.9)
      subtotalAfterDiscountCents: 8999,
    });
  });

  it('PERCENT discount respects maxDiscountCents cap', () => {
    const result = evaluatePromo(
      promo({ percentOff: 50, maxDiscountCents: 1000 }),
      { subtotalCents: 10000 },
      NOW,
    );
    expect(result).toMatchObject({ valid: true, discountCents: 1000 });
  });

  it('FIXED_AMOUNT never exceeds the subtotal', () => {
    const result = evaluatePromo(
      promo({ type: 'FIXED_AMOUNT', percentOff: null, amountOffCents: 5000 }),
      { subtotalCents: 3000 },
      NOW,
    );
    expect(result).toMatchObject({
      valid: true,
      discountCents: 3000,
      subtotalAfterDiscountCents: 0,
    });
  });

  it('FREE_DELIVERY waives only the delivery fee', () => {
    const result = evaluatePromo(
      promo({ type: 'FREE_DELIVERY', percentOff: null }),
      { subtotalCents: 8000, deliveryFeeCents: 499 },
      NOW,
    );
    expect(result).toMatchObject({
      valid: true,
      discountCents: 0,
      deliveryDiscountCents: 499,
      subtotalAfterDiscountCents: 8000,
    });
  });

  it('unknown or deleted code is NOT_FOUND', () => {
    expect(evaluatePromo(null, { subtotalCents: 1000 }, NOW)).toMatchObject({
      valid: false,
      reason: 'NOT_FOUND',
    });
    expect(
      evaluatePromo(promo({ deletedAt: NOW }), { subtotalCents: 1000 }, NOW),
    ).toMatchObject({ valid: false, reason: 'NOT_FOUND' });
  });

  it('inactive code is rejected', () => {
    expect(
      evaluatePromo(promo({ isActive: false }), { subtotalCents: 1000 }, NOW),
    ).toMatchObject({ valid: false, reason: 'INACTIVE' });
  });

  it('window: not started yet and expired, boundaries inclusive', () => {
    const startsAt = new Date('2026-12-20T00:00:00Z');
    const endsAt = new Date('2026-12-31T23:59:59Z');
    expect(
      evaluatePromo(promo({ startsAt }), { subtotalCents: 1000 }, NOW),
    ).toMatchObject({ valid: false, reason: 'NOT_STARTED' });
    expect(
      evaluatePromo(promo({ endsAt: new Date('2026-12-01T00:00:00Z') }), { subtotalCents: 1000 }, NOW),
    ).toMatchObject({ valid: false, reason: 'EXPIRED' });
    // Exactly at the boundaries is valid.
    expect(evaluatePromo(promo({ startsAt: NOW }), { subtotalCents: 1000 }, NOW).valid).toBe(true);
    expect(evaluatePromo(promo({ endsAt: NOW }), { subtotalCents: 1000 }, NOW).valid).toBe(true);
    expect(evaluatePromo(promo({ startsAt, endsAt }), { subtotalCents: 1000 }, endsAt).valid).toBe(true);
  });

  it('minimum subtotal is enforced with an exact message', () => {
    const result = evaluatePromo(
      promo({ minSubtotalCents: 5000 }),
      { subtotalCents: 4999 },
      NOW,
    );
    expect(result).toMatchObject({ valid: false, reason: 'MIN_SUBTOTAL_NOT_MET' });
    if (!result.valid) {
      expect(result.message).toContain('$50.00');
      expect(result.message).toContain('$49.99');
    }
    // Exactly at the minimum passes.
    expect(
      evaluatePromo(promo({ minSubtotalCents: 5000 }), { subtotalCents: 5000 }, NOW).valid,
    ).toBe(true);
  });

  it('usage limit: usedCount at the limit is exhausted', () => {
    expect(
      evaluatePromo(promo({ usageLimit: 100, usedCount: 100 }), { subtotalCents: 1000 }, NOW),
    ).toMatchObject({ valid: false, reason: 'USAGE_LIMIT_REACHED' });
    expect(
      evaluatePromo(promo({ usageLimit: 100, usedCount: 99 }), { subtotalCents: 1000 }, NOW).valid,
    ).toBe(true);
    expect(
      evaluatePromo(promo({ usageLimit: null, usedCount: 999999 }), { subtotalCents: 1000 }, NOW)
        .valid,
    ).toBe(true);
  });

  it('normalizePromoCode trims and uppercases', () => {
    expect(normalizePromoCode('  ember10 ')).toBe('EMBER10');
  });
});
