/**
 * Pure gift-card money guards (unit-tested without a database).
 */
import { normalizeCode } from '../../common/utils/security.util';
import { addMonthsZoned } from '../reservations/reservation-engine';

/**
 * Expiry instant for a card whose validity starts at `from` (the
 * delivery instant for scheduled cards, issue time otherwise):
 * `expiryMonths` CALENDAR months later at the same America/New_York
 * wall time — not a 30.44-day approximation, which drifts the expiry
 * date by days and the wall time by an hour across DST.
 */
export function giftCardExpiryDate(from: Date, expiryMonths: number): Date {
  return addMonthsZoned(from, expiryMonths);
}

/** Admin issuance caps: single card and corporate batch total. */
export const MAX_GIFT_CARD_CENTS = 100_000; // $1,000 per card
export const MAX_CORPORATE_TOTAL_CENTS = 5_000_000; // $50,000 per batch
export const MAX_CORPORATE_RECIPIENTS = 500;

/** Secrets are generated uppercase; normalize everywhere. */
export function normalizeGiftCardSecret(code: string): string {
  return normalizeCode(code);
}

/**
 * A card is spendable only once delivered: it must carry a secret
 * hash, be ACTIVE/PARTIALLY_REDEEMED, not future-scheduled, not
 * expired, and have balance. Scheduled cards (ACTIVE, codeHash=null)
 * are therefore never spendable by their public EO-GIFT reference.
 */
export function isGiftCardSpendable(
  card: {
    status: string;
    balanceCents: number;
    codeHash: string | null;
    scheduledAt: Date | null;
    expiresAt: Date | null;
  },
  now = new Date(),
): boolean {
  return (
    Boolean(card.codeHash) &&
    (card.status === 'ACTIVE' || card.status === 'PARTIALLY_REDEEMED') &&
    card.balanceCents > 0 &&
    (!card.scheduledAt || card.scheduledAt <= now) &&
    (!card.expiresAt || card.expiresAt > now)
  );
}

export interface GiftCardConfigShape {
  amountOptionsCents: number[];
  customMinCents: number;
  customMaxCents: number;
  neverExpires: boolean;
  expiryMonths?: number;
  [key: string]: unknown;
}

/** Validate JSON-config money values; fall back to defaults per field. */
export function sanitizeGiftCardConfig(
  raw: Record<string, unknown>,
  defaults: GiftCardConfigShape,
): GiftCardConfigShape {
  const intIn = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
      ? v
      : fallback;
  const options = Array.isArray(raw.amountOptionsCents)
    ? [
        ...new Set(
          raw.amountOptionsCents.filter(
            (v): v is number =>
              typeof v === 'number' &&
              Number.isInteger(v) &&
              v >= 1 &&
              v <= MAX_GIFT_CARD_CENTS,
          ),
        ),
      ].sort((a, b) => a - b)
    : [];
  const customMinCents = intIn(raw.customMinCents, defaults.customMinCents, 1, MAX_GIFT_CARD_CENTS);
  const customMaxCents = Math.max(
    customMinCents,
    intIn(raw.customMaxCents, defaults.customMaxCents, 1, MAX_GIFT_CARD_CENTS),
  );
  return {
    ...defaults,
    amountOptionsCents: options.length ? options.slice(0, 20) : defaults.amountOptionsCents,
    customMinCents,
    customMaxCents,
    neverExpires:
      typeof raw.neverExpires === 'boolean' ? raw.neverExpires : defaults.neverExpires,
    expiryMonths: intIn(raw.expiryMonths, defaults.expiryMonths ?? 60, 1, 120),
  };
}

/**
 * Allocate a purchase-refund clawback across issued cards: reduce
 * balances sequentially, never below zero. Returns per-card reductions
 * summing to min(clawback, total balance).
 */
export function allocateClawback(
  balancesCents: number[],
  clawbackCents: number,
): number[] {
  let remaining = Math.max(0, Math.trunc(clawbackCents));
  return balancesCents.map((balance) => {
    const take = Math.min(Math.max(0, balance), remaining);
    remaining -= take;
    return take;
  });
}

/**
 * Round-6 invariant: balance never exceeds the card's face value
 * (DB check GiftCard_balance_lte_initial, migration 0002). A restore
 * (order cancel / redemption refund) after an admin top-up can ask for
 * more than the headroom left; clamp to the headroom so the restore
 * ledgers exactly what was credited and never trips the DB check
 * (which previously aborted the whole order cancellation).
 */
export function clampRestoreCents(params: {
  balanceCents: number;
  initialAmountCents: number;
  requestedCents: number;
}): number {
  const headroom = Math.max(
    0,
    Math.trunc(params.initialAmountCents) - Math.trunc(params.balanceCents),
  );
  return Math.min(headroom, Math.max(0, Math.trunc(params.requestedCents)));
}

export function assertAdminIssuanceCaps(params: {
  amountPerCardCents: number;
  quantity: number;
}): void {
  if (
    !Number.isInteger(params.amountPerCardCents) ||
    params.amountPerCardCents < 1 ||
    params.amountPerCardCents > MAX_GIFT_CARD_CENTS
  ) {
    throw new Error(
      `amountPerCardCents must be between 1 and ${MAX_GIFT_CARD_CENTS.toLocaleString('en-US')} cents.`,
    );
  }
  if (
    !Number.isInteger(params.quantity) ||
    params.quantity < 1 ||
    params.quantity > MAX_CORPORATE_RECIPIENTS
  ) {
    throw new Error(`quantity must be between 1 and ${MAX_CORPORATE_RECIPIENTS}.`);
  }
  if (params.amountPerCardCents * params.quantity > MAX_CORPORATE_TOTAL_CENTS) {
    throw new Error(
      `Batch total exceeds the ${MAX_CORPORATE_TOTAL_CENTS.toLocaleString('en-US')} cent admin issuance cap; split it into smaller batches.`,
    );
  }
}
