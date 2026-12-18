import { parseSort } from './dto/list-query.dto';
import {
  assertTransition,
  assertVersion,
  canTransition,
  ORDER_TRANSITIONS,
  RESERVATION_TRANSITIONS,
} from './utils/state-machine.util';
import {
  assertAllowedUpload,
  assertPublicHttpUrl,
  csvSafeCell,
  generateGiftCardSecret,
  giftCardSecretMatches,
  hashGiftCardSecret,
  sniffMimeType,
  toCsvRow,
} from './utils/security.util';
import { hashRequestBody } from './idempotency/idempotency';

describe('list contract sort allowlist', () => {
  it('defaults and parses valid sorts', () => {
    expect(parseSort(undefined, ['createdAt'])).toEqual([{ createdAt: 'desc' }]);
    expect(parseSort('name:asc,createdAt:desc', ['name', 'createdAt'])).toEqual([
      { name: 'asc' },
      { createdAt: 'desc' },
    ]);
  });
  it('rejects non-allowlisted fields and bad directions exactly', () => {
    expect(() => parseSort('passwordHash:asc', ['name'])).toThrow(/not allowed/);
    expect(() => parseSort('name:sideways', ['name'])).toThrow(/asc or desc/);
  });
});

describe('state machines', () => {
  it('allows legal moves, rejects illegal with typed 409', () => {
    expect(canTransition(RESERVATION_TRANSITIONS, 'CONFIRMED', 'SEATED')).toBe(true);
    expect(canTransition(RESERVATION_TRANSITIONS, 'COMPLETED', 'SEATED')).toBe(false);
    expect(() =>
      assertTransition('Order', ORDER_TRANSITIONS, 'DELIVERED', 'PREPARING'),
    ).toThrow(/cannot move from DELIVERED to PREPARING/);
  });
  it('optimistic concurrency version guard', () => {
    expect(() => assertVersion('MenuItem', 3, 3)).not.toThrow();
    expect(() => assertVersion('MenuItem', 3, undefined)).not.toThrow();
    expect(() => assertVersion('MenuItem', 3, 2)).toThrow(/changed by someone else/);
  });
});

describe('security utilities', () => {
  it('neutralizes CSV formula injection', () => {
    expect(csvSafeCell('=2+5')).toBe("'=2+5");
    expect(csvSafeCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(toCsvRow(['a,b', 'say "hi"'])).toBe('"a,b","say ""hi"""');
  });
  it('blocks SSRF targets', () => {
    expect(assertPublicHttpUrl('https://example.com/x.png').hostname).toBe('example.com');
    expect(() => assertPublicHttpUrl('http://localhost:4000/admin')).toThrow(/not allowed/);
    expect(() => assertPublicHttpUrl('http://169.254.169.254/latest')).toThrow(/not allowed/);
    expect(() => assertPublicHttpUrl('file:///etc/passwd')).toThrow(/not allowed/);
  });
  it('sniffs upload mime by magic bytes, not client claims', () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
    expect(sniffMimeType(png)).toBe('image/png');
    expect(assertAllowedUpload(png, ['image/png'])).toBe('image/png');
    expect(() => assertAllowedUpload(Buffer.from('not an image'), ['image/png'])).toThrow(
      /not supported/,
    );
  });
  it('gift-card secrets are random and HMAC-hashed', () => {
    const secret = generateGiftCardSecret();
    const hash = hashGiftCardSecret(secret, 'test-key');
    expect(hash).not.toContain(secret);
    expect(giftCardSecretMatches(secret, hash, 'test-key')).toBe(true);
    expect(giftCardSecretMatches(secret, hash, 'other-key')).toBe(false);
    expect(generateGiftCardSecret()).not.toBe(secret);
  });
});

describe('idempotency request hashing', () => {
  it('same body same hash, different body different hash', () => {
    expect(hashRequestBody({ a: 1 })).toBe(hashRequestBody({ a: 1 }));
    expect(hashRequestBody({ a: 1 })).not.toBe(hashRequestBody({ a: 2 }));
  });
});
