import { restaurantCurrency, restaurantLocale } from '../../config/brand';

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
