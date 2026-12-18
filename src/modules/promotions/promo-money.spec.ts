import { evaluatePromo, percentDiscountCents, type PromoRow } from './promo-validation';

const NOW = new Date('2026-12-17T12:00:00Z');
const promo = (overrides: Partial<PromoRow> = {}): PromoRow => ({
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
});

describe('promo money guards', () => {
  it('percent rounding is half-up and shared with order pricing', () => {
    expect(percentDiscountCents(9999, 10)).toBe(1000);
    expect(percentDiscountCents(9994, 10)).toBe(999);
    expect(percentDiscountCents(10000, 150)).toBe(10000); // percent clamped
    expect(percentDiscountCents(-100, 10)).toBe(0);
  });

  it('negative promo terms cannot create money', () => {
    const fixed = evaluatePromo(
      promo({ type: 'FIXED_AMOUNT', percentOff: null, amountOffCents: -5000 }),
      { subtotalCents: 10000 },
      NOW,
    );
    expect(fixed).toMatchObject({ valid: true, discountCents: 0 });
    const capped = evaluatePromo(
      promo({ maxDiscountCents: -100 }),
      { subtotalCents: 10000 },
      NOW,
    );
    expect(capped).toMatchObject({ valid: true, discountCents: 0 });
    const delivery = evaluatePromo(
      promo({ type: 'FREE_DELIVERY', percentOff: null }),
      { subtotalCents: 10000, deliveryFeeCents: -495 },
      NOW,
    );
    expect(delivery).toMatchObject({ valid: true, deliveryDiscountCents: 0 });
  });
});
