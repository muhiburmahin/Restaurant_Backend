/**
 * Round 35B — newsletter token HMAC hygiene: purpose-derived signing
 * key, legacy raw-secret links still verify during the transition
 * (unsubscribe links live 365 days in sent email footers), secret
 * resolved from ConfigService instead of process.env.
 */
import { createHmac } from 'crypto';
import {
  makeNewsletterToken,
  newsletterLink,
  resolveNewsletterSecret,
  verifyNewsletterToken,
  type NewsletterConfig,
} from './public-content-helpers';

const SECRET = 'round35b-newsletter-secret-at-least-32-chars';
const future = () => new Date(Date.now() + 3600_000);

/** Pre-35B token: HMAC with the raw secret, no domain separation. */
function legacyToken(email: string, purpose: 'confirm' | 'unsubscribe', secret = SECRET): string {
  const payload = Buffer.from(
    JSON.stringify({ email, purpose, exp: future().getTime() }),
    'utf8',
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

describe('newsletter tokens (round 35B)', () => {
  it('new derived-key tokens roundtrip for both purposes', () => {
    for (const purpose of ['confirm', 'unsubscribe'] as const) {
      const token = makeNewsletterToken('Jane@Example.com', purpose, future(), SECRET);
      expect(verifyNewsletterToken(token, purpose, SECRET).email).toBe('jane@example.com');
    }
  });

  it('new tokens are NOT signed with the raw secret', () => {
    const token = makeNewsletterToken('jane@example.com', 'confirm', future(), SECRET);
    const [payload, sig] = token.split('.');
    const rawSig = createHmac('sha256', SECRET).update(payload!).digest('base64url');
    expect(sig).not.toBe(rawSig);
    // …and the two purposes use different derived keys.
    const other = makeNewsletterToken('jane@example.com', 'unsubscribe', future(), SECRET);
    expect(other.split('.')[1]).not.toBe(sig);
  });

  it('legacy raw-secret links still verify during the transition', () => {
    for (const purpose of ['confirm', 'unsubscribe'] as const) {
      const token = legacyToken('jane@example.com', purpose);
      expect(verifyNewsletterToken(token, purpose, SECRET).email).toBe('jane@example.com');
    }
  });

  it('wrong-purpose tokens are rejected, new and legacy', () => {
    const confirm = makeNewsletterToken('jane@example.com', 'confirm', future(), SECRET);
    expect(() => verifyNewsletterToken(confirm, 'unsubscribe', SECRET)).toThrow(/Invalid/);
    const legacyConfirm = legacyToken('jane@example.com', 'confirm');
    expect(() => verifyNewsletterToken(legacyConfirm, 'unsubscribe', SECRET)).toThrow(/Invalid/);
    // Payload purpose swapped but signed with the other purpose's key.
    const payload = Buffer.from(
      JSON.stringify({ email: 'jane@example.com', purpose: 'confirm', exp: future().getTime() }),
      'utf8',
    ).toString('base64url');
    const unsubKey = createHmac('sha256', SECRET)
      .update('ember-oak:newsletter-token:v1:unsubscribe')
      .digest();
    const forged = `${payload}.${createHmac('sha256', unsubKey).update(payload).digest('base64url')}`;
    expect(() => verifyNewsletterToken(forged, 'confirm', SECRET)).toThrow(/Invalid/);
    expect(() => verifyNewsletterToken(forged, 'unsubscribe', SECRET)).toThrow(/Invalid/);
  });

  it('tampered payload, signature and malformed tokens are rejected', () => {
    const token = makeNewsletterToken('jane@example.com', 'confirm', future(), SECRET);
    const [payload, sig] = token.split('.');
    const evilPayload = Buffer.from(
      JSON.stringify({ email: 'evil@example.com', purpose: 'confirm', exp: future().getTime() }),
      'utf8',
    ).toString('base64url');
    expect(() => verifyNewsletterToken(`${evilPayload}.${sig}`, 'confirm', SECRET)).toThrow(/Invalid/);
    expect(() => verifyNewsletterToken(`${payload}.${sig}x`, 'confirm', SECRET)).toThrow(/Invalid/);
    expect(() => verifyNewsletterToken(`${payload}.`, 'confirm', SECRET)).toThrow(/Invalid/);
    expect(() => verifyNewsletterToken('not-a-token', 'confirm', SECRET)).toThrow(/Invalid/);
    expect(() => verifyNewsletterToken('', 'confirm', SECRET)).toThrow(/Invalid/);
  });

  it('expired tokens are rejected, new and legacy', () => {
    const expired = makeNewsletterToken('jane@example.com', 'confirm', new Date(Date.now() - 1000), SECRET);
    expect(() => verifyNewsletterToken(expired, 'confirm', SECRET)).toThrow(/expired/);
    const payload = Buffer.from(
      JSON.stringify({ email: 'jane@example.com', purpose: 'unsubscribe', exp: Date.now() - 1000 }),
      'utf8',
    ).toString('base64url');
    const legacyExpired = `${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
    expect(() => verifyNewsletterToken(legacyExpired, 'unsubscribe', SECRET)).toThrow(/expired/);
  });

  it('secret rotation invalidates outstanding links (documented behaviour)', () => {
    const rotated = 'rotated-newsletter-secret-at-least-32-chars!';
    const token = makeNewsletterToken('jane@example.com', 'unsubscribe', future(), SECRET);
    expect(() => verifyNewsletterToken(token, 'unsubscribe', rotated)).toThrow(/Invalid/);
    const legacy = legacyToken('jane@example.com', 'unsubscribe');
    expect(() => verifyNewsletterToken(legacy, 'unsubscribe', rotated)).toThrow(/Invalid/);
  });
});

describe('resolveNewsletterSecret (round 35B)', () => {
  const config = (values: Record<string, string | undefined>): NewsletterConfig => ({
    get: (key) => values[key],
  });

  it('prefers NEWSLETTER_TOKEN_SECRET over the JWT fallback', () => {
    expect(
      resolveNewsletterSecret(config({ NEWSLETTER_TOKEN_SECRET: 'dedicated', JWT_ACCESS_SECRET: 'jwt' })),
    ).toBe('dedicated');
    expect(resolveNewsletterSecret(config({ JWT_ACCESS_SECRET: 'jwt' }))).toBe('jwt');
  });

  it('fails closed in production and when no config was injected', () => {
    expect(() => resolveNewsletterSecret(config({ NODE_ENV: 'production' }))).toThrow(
      /not configured/,
    );
    expect(() => resolveNewsletterSecret(undefined)).toThrow(/not configured/);
  });

  it('dev fallback only for an explicitly non-production config', () => {
    expect(resolveNewsletterSecret(config({ NODE_ENV: 'development' }))).toBe(
      'dev-only-newsletter-secret',
    );
    expect(resolveNewsletterSecret(config({ NODE_ENV: 'test' }))).toBe(
      'dev-only-newsletter-secret',
    );
  });
});

describe('newsletterLink (round 35B)', () => {
  it('uses the caller-supplied base and trims one trailing slash', () => {
    expect(newsletterLink('/newsletter/confirm', 'a.b', 'https://example.com/')).toBe(
      'https://example.com/newsletter/confirm?token=a.b',
    );
    expect(newsletterLink('/newsletter/confirm', 'a b')).toBe(
      '/newsletter/confirm?token=a%20b',
    );
  });
});
