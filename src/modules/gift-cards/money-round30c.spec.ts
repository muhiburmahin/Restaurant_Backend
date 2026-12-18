/**
 * Round 30C mutation survivors (gift cards): exact-boundary cases the
 * targeted suites did not pin — expiry instant, zero balance on an
 * ACTIVE card, restore-clamp headroom sign, redeeming the exact full
 * balance. Each assertion is exact cents/status so flipping the
 * comparison operator in the source fails here.
 */
import { clampRestoreCents, isGiftCardSpendable } from './gift-card-money';
import { applyRedemption } from './gift-cards.shared';

describe('round30c gift-card boundary mutants', () => {
  const now = new Date('2026-12-18T12:00:00.000Z');
  const card = {
    status: 'ACTIVE',
    balanceCents: 5000,
    codeHash: 'hash',
    scheduledAt: null,
    expiresAt: null,
  };

  it('a card expiring exactly now is not spendable; 1ms before expiry it is', () => {
    expect(isGiftCardSpendable({ ...card, expiresAt: now }, now)).toBe(false);
    expect(
      isGiftCardSpendable({ ...card, expiresAt: new Date(now.getTime() + 1) }, now),
    ).toBe(true);
  });

  it('an ACTIVE card with exactly zero balance is not spendable; 1 cent is', () => {
    expect(isGiftCardSpendable({ ...card, balanceCents: 0 }, now)).toBe(false);
    expect(isGiftCardSpendable({ ...card, balanceCents: 1 }, now)).toBe(true);
    expect(
      isGiftCardSpendable(
        { ...card, status: 'PARTIALLY_REDEEMED', balanceCents: 0 },
        now,
      ),
    ).toBe(false);
  });

  it('restore clamp is headroom (face minus balance), never face plus balance', () => {
    // Balance 4000 of 5000 face: only 1000 of headroom, however much
    // the restore asks for.
    expect(
      clampRestoreCents({ balanceCents: 4000, initialAmountCents: 5000, requestedCents: 3000 }),
    ).toBe(1000);
    expect(
      clampRestoreCents({ balanceCents: 5000, initialAmountCents: 5000, requestedCents: 1 }),
    ).toBe(0);
    expect(
      clampRestoreCents({ balanceCents: 4000, initialAmountCents: 5000, requestedCents: 500 }),
    ).toBe(500);
    expect(
      clampRestoreCents({ balanceCents: 0, initialAmountCents: 5000, requestedCents: 5000 }),
    ).toBe(5000);
  });

  it('redeeming the exact full balance succeeds and fully redeems the card', () => {
    expect(applyRedemption(5000, 5000)).toEqual({
      balanceAfterCents: 0,
      status: 'FULLY_REDEEMED',
    });
    expect(applyRedemption(5000, 4999)).toEqual({
      balanceAfterCents: 1,
      status: 'PARTIALLY_REDEEMED',
    });
    expect(() => applyRedemption(5000, 5001)).toThrow(/cannot redeem/);
  });
});
