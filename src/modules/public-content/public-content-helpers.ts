/** Shared public-content helpers: content URL/data validation and
 * signed newsletter confirm/unsubscribe tokens (round-11 split). */
import { HttpStatus } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { ContentPageKey } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
export function bad(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST);
}

export const PAGE_KEYS = Object.values(ContentPageKey);

export const CONTENT_DATA_MAX_BYTES = 32 * 1024;

/**
 * Guardrail cap for unpaginated public CMS lists (story/press/content
 * blocks): these are curated page sections (tens of rows), so 500 only
 * bounds a pathological table. Paginated endpoints (gallery/FAQ) use
 * ListQueryDto limits instead.
 */
export const PUBLIC_CONTENT_CAP = 500;

/**
 * URL fields in CMS content: https/http or site-relative only. Rejects
 * javascript:, data:, protocol-relative and control-character smuggling.
 */
export function assertSafeContentUrl(value: unknown, field: string): void {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string') throw bad(`${field} must be a URL string.`);
  const trimmed = value.trim();
  // eslint-disable-next-line no-control-regex -- intentional control-char rejection
  if (/[\u0000-\u0020]/.test(trimmed)) throw bad(`${field} contains invalid characters.`);
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw bad(`${field} must be an https URL or a site-relative path.`);
  }
  if (!['https:', 'http:'].includes(url.protocol)) {
    throw bad(`${field} must use https (or http) — other schemes are not allowed.`);
  }
}

export function validateContentDto(dto: Record<string, unknown>): void {
  for (const field of ['imageUrl', 'photoUrl', 'url']) {
    if (field in dto) assertSafeContentUrl(dto[field], field);
  }
  // Round-18C: URLs nested in the CMS `data` JSON (cta.url, hero.href,
  // slides[].imageUrl) skipped the scheme check entirely, so a
  // javascript: link could be stored and served to guests. Walk the
  // tree (bounded; size cap below) and check URL-ish keys.
  const walk = (value: unknown, depth: number): void => {
    if (depth > 6 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, depth + 1);
      return;
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/url|href|link/i.test(key) && typeof entry === 'string') {
        assertSafeContentUrl(entry, `data.${key}`);
      } else {
        walk(entry, depth + 1);
      }
    }
  };
  if (dto.data !== undefined && dto.data !== null) walk(dto.data, 0);
  if (dto.data !== undefined && dto.data !== null) {
    const size = Buffer.byteLength(JSON.stringify(dto.data), 'utf8');
    if (size > CONTENT_DATA_MAX_BYTES) {
      throw bad(
        `data is ${size} bytes; the maximum is ${CONTENT_DATA_MAX_BYTES} bytes.`,
      );
    }
  }
}

// ------------------------------------------------------- newsletter tokens
/**
 * Round 35B — HMAC hygiene. Previously the token HMAC key was the raw
 * NEWSLETTER_TOKEN_SECRET, or (fallback) the raw JWT_ACCESS_SECRET, read
 * straight from process.env: the same key material that signs access
 * JWTs, with no domain separation. No cross-protocol confusion was
 * found (payload shape differs from a JWT), but key reuse across
 * protocols is exactly the kind of thing that bites later.
 *
 * Now: the secret is resolved by the caller from ConfigService (the
 * validated env schema) and passed in — this file never reads
 * process.env — and each token is signed with a purpose-bound derived
 * key, HMAC-SHA256(secret, "ember-oak:newsletter-token:v1:<purpose>"),
 * the same derivation style as the gift-card / review-IP HMACs. The
 * purpose is therefore bound twice: in the derived key and in the
 * signed payload.
 *
 * Compatibility: confirm links live 48h, but unsubscribe links live
 * 365 days and sit in already-sent email footers, so a hard switch
 * would break unsubscribe for up to a year. verifyNewsletterToken
 * therefore also accepts the legacy signature (HMAC with the raw
 * secret) during the transition. New tokens are only ever minted with
 * the derived key. The legacy branch can be deleted once every
 * pre-35B unsubscribe link has expired (365 days after this ships) —
 * or sooner if NEWSLETTER_TOKEN_SECRET is set/rotated, since rotation
 * invalidates legacy and derived tokens alike (see below).
 *
 * Secret rotation: rotating NEWSLETTER_TOKEN_SECRET (or
 * JWT_ACCESS_SECRET, when it is the fallback) invalidates ALL
 * outstanding confirm/unsubscribe links, legacy and derived — there
 * is no dual-secret window. That is the pre-existing behaviour and is
 * acceptable for an emergency rotation; for a planned rotation, set a
 * dedicated NEWSLETTER_TOKEN_SECRET first (that itself is a rotation
 * if the JWT fallback was in use), then rotate the JWT secret freely
 * without touching newsletter links.
 */
export type NewsletterPurpose = 'confirm' | 'unsubscribe';

/** Structural slice of ConfigService<Env, true> the resolver needs. */
export interface NewsletterConfig {
  get(key: 'NEWSLETTER_TOKEN_SECRET' | 'JWT_ACCESS_SECRET' | 'NODE_ENV'): string | undefined;
}

/**
 * Resolve the newsletter HMAC secret from validated config:
 * NEWSLETTER_TOKEN_SECRET when set, else JWT_ACCESS_SECRET (the env
 * schema requires the latter, min 32 chars, so production always has
 * one). Fail closed with 503 when neither is available in production
 * — or when no config was injected at all, which means miswiring and
 * must never silently fall back to a known dev secret. The dev
 * fallback only applies to an explicitly non-production config.
 */
export function resolveNewsletterSecret(config: NewsletterConfig | undefined): string {
  const secret = config?.get('NEWSLETTER_TOKEN_SECRET') || config?.get('JWT_ACCESS_SECRET');
  if (secret) return secret;
  if (config && config.get('NODE_ENV') !== 'production') {
    return 'dev-only-newsletter-secret';
  }
  throw new AppError(
    ErrorCodes.INTEGRATION_NOT_CONFIGURED,
    'Newsletter tokens are not configured (set NEWSLETTER_TOKEN_SECRET).',
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/** Purpose-bound signing key derived from the configured secret. */
function newsletterKey(secret: string, purpose: NewsletterPurpose): Buffer {
  return createHmac('sha256', secret)
    .update(`ember-oak:newsletter-token:v1:${purpose}`)
    .digest();
}

function signPayload(key: Buffer | string, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

/** Signed, expiring, purpose-bound token; nothing secret is stored in DB. */
export function makeNewsletterToken(
  email: string,
  purpose: NewsletterPurpose,
  expiresAt: Date,
  secret: string,
): string {
  const payload = Buffer.from(
    JSON.stringify({ email: email.toLowerCase(), purpose, exp: expiresAt.getTime() }),
    'utf8',
  ).toString('base64url');
  return `${payload}.${signPayload(newsletterKey(secret, purpose), payload)}`;
}

export function verifyNewsletterToken(
  token: string,
  purpose: NewsletterPurpose,
  secret: string,
): { email: string } {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) throw bad('Invalid newsletter link.');
  // Accept the current purpose-derived signature, or the legacy
  // raw-secret signature on links emailed before round 35B (see the
  // compatibility note above). Both candidates are always computed
  // and compared timing-safely so the branch taken is not observable
  // from response timing.
  const provided = Buffer.from(sig);
  const matches = (expected: string): boolean => {
    const candidate = Buffer.from(expected);
    return candidate.length === provided.length && timingSafeEqual(candidate, provided);
  };
  const current = matches(signPayload(newsletterKey(secret, purpose), payload));
  const legacy = matches(signPayload(secret, payload));
  if (!current && !legacy) throw bad('Invalid newsletter link.');
  let data: { email?: string; purpose?: string; exp?: number };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as typeof data;
  } catch {
    throw bad('Invalid newsletter link.');
  }
  if (data.purpose !== purpose || !data.email) throw bad('Invalid newsletter link.');
  if (!data.exp || data.exp < Date.now()) {
    throw bad('This newsletter link has expired. Please subscribe again.');
  }
  return { email: data.email };
}

export function newsletterLink(path: string, token: string, baseUrl = ''): string {
  const base = baseUrl.replace(/\/$/, '');
  return `${base}${path}?token=${encodeURIComponent(token)}`;
}
