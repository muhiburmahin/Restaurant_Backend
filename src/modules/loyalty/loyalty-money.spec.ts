import { sanitizeLoyaltyConfig, LOYALTY_DEFAULTS } from './loyalty.service';

describe('loyalty config money guards', () => {
  it('valid config passes through', () => {
    const cfg = sanitizeLoyaltyConfig({
      earnPointsPerDollar: 2,
      redeemPoints: 1000,
      redeemValueCents: 5000,
      welcomePoints: 50,
      birthdayPoints: 200,
      tiers: [{ name: 'VIP', minLifetimePoints: 9000 }],
    });
    expect(cfg.earnPointsPerDollar).toBe(2);
    expect(cfg.redeemPoints).toBe(1000);
    expect(cfg.redeemValueCents).toBe(5000);
    expect(cfg.tiers).toEqual([{ name: 'VIP', minLifetimePoints: 9000 }]);
  });

  it('negative / fractional / absurd JSON values fall back to defaults', () => {
    const cfg = sanitizeLoyaltyConfig({
      earnPointsPerDollar: -5,
      redeemPoints: 0,
      redeemValueCents: 999_999_999,
      welcomePoints: 1.5,
      birthdayPoints: '100',
      tiers: [{ name: 'HACKER', minLifetimePoints: -1 }],
    });
    expect(cfg.earnPointsPerDollar).toBe(LOYALTY_DEFAULTS.earnPointsPerDollar);
    expect(cfg.redeemPoints).toBe(LOYALTY_DEFAULTS.redeemPoints);
    expect(cfg.redeemValueCents).toBe(LOYALTY_DEFAULTS.redeemValueCents);
    expect(cfg.welcomePoints).toBe(LOYALTY_DEFAULTS.welcomePoints);
    expect(cfg.birthdayPoints).toBe(LOYALTY_DEFAULTS.birthdayPoints);
    expect(cfg.tiers).toEqual(LOYALTY_DEFAULTS.tiers);
  });
});
