import {
  allocateClawback,
  assertAdminIssuanceCaps,
  isGiftCardSpendable,
  normalizeGiftCardSecret,
  sanitizeGiftCardConfig,
  type GiftCardConfigShape,
} from './gift-card-money';

const defaults: GiftCardConfigShape = {
  amountOptionsCents: [2500, 5000],
  customMinCents: 1000,
  customMaxCents: 100000,
  neverExpires: true,
};

describe('gift-card money guards', () => {
  const card = {
    status: 'ACTIVE',
    balanceCents: 5000,
    codeHash: 'hash',
    scheduledAt: null,
    expiresAt: null,
  };

  it('scheduled undelivered cards (ACTIVE, no secret hash) are not spendable', () => {
    expect(isGiftCardSpendable(card)).toBe(true);
    expect(isGiftCardSpendable({ ...card, codeHash: null })).toBe(false);
    expect(
      isGiftCardSpendable({ ...card, scheduledAt: new Date(Date.now() + 60_000) }),
    ).toBe(false);
    expect(isGiftCardSpendable({ ...card, status: 'DISABLED' })).toBe(false);
    expect(isGiftCardSpendable({ ...card, status: 'FULLY_REDEEMED', balanceCents: 0 })).toBe(false);
    expect(
      isGiftCardSpendable({ ...card, expiresAt: new Date(Date.now() - 1000) }),
    ).toBe(false);
  });

  it('secret normalization is uppercase', () => {
    expect(normalizeGiftCardSecret(' abc ')).toBe('ABC');
  });

  it('JSON config money values are sanitized', () => {
    const cfg = sanitizeGiftCardConfig(
      {
        amountOptionsCents: [5000, -1, 5000, 999_999_999, 'x'],
        customMinCents: -100,
        customMaxCents: 50,
        neverExpires: 'yes',
        expiryMonths: 9999,
      },
      defaults,
    );
    expect(cfg.amountOptionsCents).toEqual([5000]);
    expect(cfg.customMinCents).toBe(1000);
    expect(cfg.customMaxCents).toBe(1000); // raised to at least the min
    expect(cfg.neverExpires).toBe(true);
    expect(cfg.expiryMonths).toBe(60);
  });

  it('refund clawback allocates across cards, never below zero', () => {
    expect(allocateClawback([5000, 5000], 7000)).toEqual([5000, 2000]);
    expect(allocateClawback([1000, 0], 5000)).toEqual([1000, 0]);
    expect(allocateClawback([5000], 0)).toEqual([0]);
    expect(allocateClawback([5000], -100)).toEqual([0]);
  });

  it('admin issuance caps', () => {
    expect(() => assertAdminIssuanceCaps({ amountPerCardCents: 100000, quantity: 1 })).not.toThrow();
    expect(() => assertAdminIssuanceCaps({ amountPerCardCents: 100001, quantity: 1 })).toThrow();
    expect(() => assertAdminIssuanceCaps({ amountPerCardCents: 1000, quantity: 501 })).toThrow();
    expect(() => assertAdminIssuanceCaps({ amountPerCardCents: 100000, quantity: 100 })).toThrow();
    expect(() => assertAdminIssuanceCaps({ amountPerCardCents: 0, quantity: 1 })).toThrow();
  });
});
