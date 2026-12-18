import { restaurantCurrency, restaurantLocale } from '../../config/brand';

/**
 * Canonical money helpers (round-6 dedupe). Money is integer cents
 * everywhere; these are the ONLY rounding/formatting implementations
 * so order pricing, promo discounts and user-facing amounts can never
 * drift apart (previously `$${(cents / 100).toFixed(2)}` was inlined
 * at 15 call sites and half-up division was re-derived per module).
 *
 * Round 7: currency symbol follows RESTAURANT_CURRENCY /
 * RESTAURANT_LOCALE (default USD/en-US => "$", byte-identical to the
 * historical rendering, including no thousands separator and the
 * "$-2.50" negative form). Note "cents" = minor units; zero-decimal
 * currencies (JPY etc.) would need a minor-unit exponent change —
 * see docs/TEMPLATE-REUSE-GUIDE.md.
 */

/** Half-up rounding for non-negative integer division. */
export function divideRoundHalfUp(numerator: number, denominator: number): number {
  return Math.floor((numerator + denominator / 2) / denominator);
}

const symbolCache = new Map<string, string>();
function currencySymbol(currency: string, locale: string): string {
  const key = `${locale}:${currency}`;
  let symbol = symbolCache.get(key);
  if (symbol === undefined) {
    try {
      symbol =
        new Intl.NumberFormat(locale, {
          style: 'currency', currency, currencyDisplay: 'narrowSymbol',
        }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? currency;
    } catch {
      symbol = currency;
    }
    symbolCache.set(key, symbol);
  }
  return symbol;
}

/** User-facing amount from integer cents, e.g. 1234 -> "$12.34". */
export function formatCents(
  cents: number,
  currency: string = restaurantCurrency(),
  locale: string = restaurantLocale(),
): string {
  return `${currencySymbol(currency, locale)}${(cents / 100).toFixed(2)}`;
}
