export const DEFAULT_RESTAURANT_NAME = 'Ember & Oak';
export const DEFAULT_CODE_PREFIX = 'EO';
export const DEFAULT_TIMEZONE = 'America/New_York';
export const DEFAULT_CURRENCY = 'USD';
export const DEFAULT_LOCALE = 'en-US';
export const DEFAULT_DOMAIN = 'emberandoak.com';

type EnvLike = Record<string, string | undefined>;

function clean(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t ? t : undefined;
}

/** Display brand name, e.g. "Ember & Oak" (RESTAURANT_NAME). */
export function restaurantName(env: EnvLike = process.env): string {
  return clean(env.RESTAURANT_NAME) ?? DEFAULT_RESTAURANT_NAME;
}

export function codePrefix(env: EnvLike = process.env): string {
  const raw = clean(env.RESTAURANT_CODE_PREFIX)?.toUpperCase();
  return raw && /^[A-Z][A-Z0-9]{1,5}$/.test(raw) ? raw : DEFAULT_CODE_PREFIX;
}

/** Full reference prefix for a code kind, e.g. codeRef('RES') -> "EO-RES". */
export function codeRef(kind: string, env: EnvLike = process.env): string {
  return `${codePrefix(env)}-${kind}`;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Fallback IANA timezone when no location/profile row supplies one. */
export function restaurantTimezone(env: EnvLike = process.env): string {
  const raw = clean(env.RESTAURANT_TIMEZONE);
  return raw && isValidTimezone(raw) ? raw : DEFAULT_TIMEZONE;
}

/** ISO 4217 currency (uppercase), e.g. USD (RESTAURANT_CURRENCY). */
export function restaurantCurrency(env: EnvLike = process.env): string {
  const raw = clean(env.RESTAURANT_CURRENCY)?.toUpperCase();
  return raw && /^[A-Z]{3}$/.test(raw) ? raw : DEFAULT_CURRENCY;
}

/** BCP-47 locale for money/date formatting (RESTAURANT_LOCALE). */
export function restaurantLocale(env: EnvLike = process.env): string {
  return clean(env.RESTAURANT_LOCALE) ?? DEFAULT_LOCALE;
}

/** URL/file-safe brand slug, e.g. "Blue Fork Bistro" -> "blue-fork-bistro". */
export function brandSlug(name: string = restaurantName()): string {
  const slug = name.toLowerCase().replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'restaurant';
}

/**
 * Public domain used to derive default mail/seed addresses.
 * Explicit RESTAURANT_DOMAIN always wins. When it is unset on a
 * REBRANDED deployment (round-15 rehearsal defect), deriving the old
 * emberandoak.com leaked the demo brand into the public profile
 * email, MAIL_FROM and every seeded login — so derive a clearly
 * non-routable placeholder from the brand name instead
 * ("Blue Fork Bistro" -> blueforkbistro.example.com) until the real
 * domain is configured. The unconfigured demo keeps emberandoak.com.
 */
export function restaurantDomain(env: EnvLike = process.env): string {
  const raw = clean(env.RESTAURANT_DOMAIN)?.toLowerCase();
  if (raw && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(raw)) return raw;
  const name = restaurantName(env);
  if (name === DEFAULT_RESTAURANT_NAME) return DEFAULT_DOMAIN;
  return `${brandSlug(name).replace(/-/g, '')}.example.com`;
}

/**
 * Non-routable placeholder email for anonymised/guest accounts.
 * Default reproduces the historical addresses exactly
 * (deleted-<id>@anonymized.emberandoak.local); a rebranded deployment
 * gets its own domain so placeholders never look like another client.
 */
function placeholderDomain(env: EnvLike): string {
  // Strip the TLD so the default reproduces the historical
  // anonymized.emberandoak.local exactly (emberandoak.com -> emberandoak).
  return restaurantDomain(env).replace(/\.[a-z]{2,}$/, '');
}
export function anonymizedEmail(local: string, env: EnvLike = process.env): string {
  return `${local}@anonymized.${placeholderDomain(env)}.local`;
}

export function noEmailPlaceholder(local: string, env: EnvLike = process.env): string {
  return `${local}@no-email.${placeholderDomain(env)}.local`;
}

/**
 * Substitute the brand into a template string. Supports the
 * {restaurantName} placeholder used by built-in notification
 * templates; admin-edited DB templates without the placeholder are
 * returned untouched.
 */
export function applyBrand(template: string, env: EnvLike = process.env): string {
  return template.replaceAll('{restaurantName}', restaurantName(env));
}
