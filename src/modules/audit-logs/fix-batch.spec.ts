/**
 * Unit tests for the audit fix batch (remaining modules + seed).
 * Pure helpers only — no DB. Covers findings 1,4,8,11,12,14,15,17,18
 * and the medium items that are pure functions.
 */
import {
  assertEnumFilter, normalizePhoneE164, parseReferenceSuffix,
  phoneVariants, redactAuditValue,
} from './shared.util';
import { buildCsv, csvCell, EXPORT_TYPE_PERMISSIONS, pdfSafeText } from '../exports/exports.service';
import { bookedWhere, holdDeadline, presentBooking } from '../events/events.service';
import {
  DEFAULT_TEMPLATES, EVENT_NOTIFICATIONS, isQuietHour,
} from '../notifications/notifications.service';
import { stripImageMetadata } from '../media/media.service';
import { assertResumeUrl } from '../careers/careers.service';
import {
  assertSafeContentUrl, makeNewsletterToken, validateContentDto,
  verifyNewsletterToken,
} from '../public-content/public-content.service';
import { resolveRange } from '../reports/date-range';
import { calculateRoi } from '../reports/roi';
import { assertSeedAllowed, SEED_PASSWORD_ENV } from '../../../prisma/seed';

describe('audit redaction (finding 15)', () => {
  it('redacts credentials and masks email/phone', () => {
    const out = redactAuditValue({
      password: 'hunter2', apiToken: 'abc', email: 'jane.doe@example.com',
      phone: '+1 (212) 555-0123', note: 'ok',
    }) as Record<string, unknown>;
    expect(out.password).toBe('[redacted]');
    expect(out.apiToken).toBe('[redacted]');
    expect(out.email).not.toContain('jane.doe');
    expect(String(out.phone)).not.toContain('555-0123');
    // Round 13: free-text note fields are guest-writable PII channels.
    expect(out.note).toBe('[redacted]');
  });
});

describe('phone + enum + reference helpers (findings 11, 14)', () => {
  it('normalizes to E.164 and builds variants', () => {
    expect(normalizePhoneE164('(212) 555-0123')).toBe('+12125550123');
    expect(normalizePhoneE164('+44 20 7946 0958')).toBe('+442079460958');
    expect(phoneVariants('(212) 555-0123')).toContain('+12125550123');
  });
  it('invalid enum filter is a 400-shaped validation error', () => {
    expect(() => assertEnumFilter('NOPE', ['A', 'B'], 'status')).toThrow(/status/);
    expect(assertEnumFilter(undefined, ['A', 'B'], 'status')).toBeUndefined();
    expect(assertEnumFilter('A', ['A', 'B'], 'status')).toBe('A');
  });
  it('parses reference suffixes for max-based allocation', () => {
    expect(parseReferenceSuffix('EVT-0042', 'EVT')).toBe(42);
    expect(parseReferenceSuffix(null, 'EVT')).toBe(0);
    expect(parseReferenceSuffix('OTHER-9', 'EVT')).toBe(0);
  });
});

describe('exports (finding 8 + medium)', () => {
  it('customers export requires customers.export, not just reports.export', () => {
    expect(EXPORT_TYPE_PERMISSIONS.customers).toBe('customers.export');
    expect(EXPORT_TYPE_PERMISSIONS.orders).toBe('orders.read');
    expect(EXPORT_TYPE_PERMISSIONS.payments).toBe('payments.read');
  });
  it('CSV quotes CR/LF/commas and neutralizes leading-space formulas', () => {
    expect(csvCell('a\rb')).toBe('"a\rb"');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('  =SUM(A1:A2)')).toContain("'  =SUM");
    expect(csvCell('\t@evil')).toContain("'");
    expect(buildCsv(['x'], [['=1+1']])).toContain("'=1+1");
  });
  it('PDF text transliterates accents instead of dropping to ?', () => {
    expect(pdfSafeText('Café — crème brûlée')).toBe('Cafe - creme brulee');
  });
});

describe('event payment holds (finding 4, DB state since 0003)', () => {
  it('hold deadline is 15 minutes out', () => {
    expect(holdDeadline(new Date('2026-12-18T00:00:00Z')).toISOString())
      .toBe('2026-12-18T00:15:00.000Z');
  });
  it('presentBooking exposes stored status + hold expiry ISO', () => {
    const pending = presentBooking({
      status: 'PENDING_PAYMENT',
      holdExpiresAt: new Date('2026-12-18T00:15:00Z'),
    });
    expect(pending.status).toBe('PENDING_PAYMENT');
    expect(pending.dbStatus).toBe('PENDING_PAYMENT');
    expect(pending.holdExpiresAt).toBe('2026-12-18T00:15:00.000Z');
    const confirmed = presentBooking({ status: 'CONFIRMED', holdExpiresAt: null });
    expect(confirmed.status).toBe('CONFIRMED');
    expect(confirmed.holdExpiresAt).toBeNull();
  });
  it('bookedWhere holds seats for confirmed + unexpired payment holds', () => {
    const where = bookedWhere('evt1', undefined, new Date('2026-12-18T01:00:00Z'));
    const or = (where as { OR: unknown[] }).OR;
    expect(or).toHaveLength(2);
    expect(JSON.stringify(or)).toContain('PENDING_PAYMENT');
    expect(JSON.stringify(or)).toContain('2026-12-18T01:00:00.000Z');
  });
});

describe('notification mappings (finding 12)', () => {
  it('waitlist.expired does not use the ready template', () => {
    expect(EVENT_NOTIFICATIONS['waitlist.expired']?.templateKey).toBe('waitlist.expired');
  });
  it('contact/newsletter/refund/careers/event templates all exist', () => {
    for (const key of [
      'contact.received', 'contact.acknowledged', 'newsletter.confirm',
      'newsletter.welcome', 'payment.refunded', 'careers.application.status',
      'event.booking.payment_pending', 'event.booking.promoted',
      'event.booking.cancelled', 'enquiry.booked', 'waitlist.expired',
    ]) {
      expect(DEFAULT_TEMPLATES[key]).toBeDefined();
    }
    for (const mapping of Object.values(EVENT_NOTIFICATIONS)) {
      expect(DEFAULT_TEMPLATES[mapping.templateKey]).toBeDefined();
    }
  });
  it('quiet hours wrap midnight', () => {
    const quiet = { startHour: 22, endHour: 8, timezone: 'UTC' };
    expect(isQuietHour(new Date('2026-12-18T23:00:00Z'), quiet)).toBe(true);
    expect(isQuietHour(new Date('2026-12-18T07:00:00Z'), quiet)).toBe(true);
    expect(isQuietHour(new Date('2026-12-18T12:00:00Z'), quiet)).toBe(false);
  });
});

describe('media metadata strip (medium)', () => {
  it('removes JPEG APP1 (EXIF) segment, keeps SOI/EOI', () => {
    const app1 = Buffer.concat([
      Buffer.from([0xff, 0xe1, 0x00, 0x10]), Buffer.from('Exif\0\0' + 'x'.repeat(8)),
    ]);
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xd9]),
    ]);
    const out = stripImageMetadata(jpeg, 'image/jpeg');
    expect(out.includes(Buffer.from('Exif'))).toBe(false);
    expect(out[0]).toBe(0xff);
    expect(out[out.length - 1]).toBe(0xd9);
  });
  it('removes PNG tEXt chunk', () => {
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]);
    };
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', Buffer.alloc(13)),
      chunk('tEXt', Buffer.from('Author\0Jane')),
      chunk('IEND', Buffer.alloc(0)),
    ]);
    const out = stripImageMetadata(png, 'image/png');
    expect(out.includes(Buffer.from('Jane'))).toBe(false);
    expect(out.includes(Buffer.from('IHDR'))).toBe(true);
  });
});

describe('careers resume URL (finding 17)', () => {
  it('requires https public host', () => {
    expect(assertResumeUrl('https://example.com/cv.pdf')).toContain('example.com');
    expect(() => assertResumeUrl('http://example.com/cv.pdf')).toThrow();
    expect(() => assertResumeUrl('https://localhost/cv.pdf')).toThrow();
    expect(() => assertResumeUrl('https://127.0.0.1/cv.pdf')).toThrow();
    expect(() => assertResumeUrl('javascript:alert(1)')).toThrow();
  });
});

describe('public content (finding 18 + medium)', () => {
  it('URL scheme allowlist', () => {
    expect(() => assertSafeContentUrl('https://example.com/a.jpg', 'imageUrl')).not.toThrow();
    expect(() => assertSafeContentUrl('/images/a.jpg', 'imageUrl')).not.toThrow();
    expect(() => assertSafeContentUrl('javascript:alert(1)', 'imageUrl')).toThrow();
    expect(() => assertSafeContentUrl('//evil.example/a.jpg', 'imageUrl')).toThrow();
    expect(() => assertSafeContentUrl('data:text/html,x', 'imageUrl')).toThrow();
  });
  it('content data size cap', () => {
    expect(() => validateContentDto({ data: { blob: 'x'.repeat(40_000) } })).toThrow();
    expect(() => validateContentDto({ data: { ok: true } })).not.toThrow();
  });
  it('newsletter tokens: roundtrip, wrong purpose, expiry, tamper', () => {
    const secret = 'test-secret';
    const token = makeNewsletterToken('Jane@Example.com', 'confirm', new Date(Date.now() + 60_000), secret);
    expect(verifyNewsletterToken(token, 'confirm', secret).email).toBe('jane@example.com');
    expect(() => verifyNewsletterToken(token, 'unsubscribe', secret)).toThrow();
    const expired = makeNewsletterToken('a@b.com', 'confirm', new Date(Date.now() - 1000), secret);
    expect(() => verifyNewsletterToken(expired, 'confirm', secret)).toThrow(/expired/);
    expect(() => verifyNewsletterToken(`${token}x`, 'confirm', secret)).toThrow();
  });
});

describe('date range + ROI bounds (medium)', () => {
  it('rejects impossible calendar dates and over-long spans', () => {
    expect(() => resolveRange({ preset: 'custom', from: '2026-02-31', to: '2026-03-01' })).toThrow();
    expect(() => resolveRange({ preset: 'custom', from: '2024-01-01', to: '2026-01-01' })).toThrow();
  });
  it('90d preset resolves', () => {
    const r = resolveRange({ preset: '90d' });
    expect(r.to.getTime() - r.from.getTime()).toBeGreaterThan(89 * 24 * 3600 * 1000);
  });
  it('ROI rejects absurd inputs, accepts sane ones', () => {
    expect(() => calculateRoi({
      marketplaceOrdersPerMonth: 10_000_000, avgOrderValueCents: 5000,
      commissionPercent: 25, cardFeePercent: 2.9, shiftPercent: 50,
    })).toThrow();
    const out = calculateRoi({
      marketplaceOrdersPerMonth: 100, avgOrderValueCents: 5000,
      commissionPercent: 25, cardFeePercent: 2.9, shiftPercent: 50,
    });
    expect(out.netMonthlySavingCents).toBeGreaterThan(0);
  });
});

describe('seed production guard (finding 1)', () => {
  it('refuses production without explicit flag', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production' })).toThrow(/Refusing/);
  });
  it('refuses production flag without every account password', () => {
    expect(() => assertSeedAllowed({
      NODE_ENV: 'production', SEED_ALLOW_PRODUCTION: 'true',
      SEED_OWNER_PASSWORD: 'a-very-long-password',
    })).toThrow(/SEED_DEMO_CUSTOMER_PASSWORD/);
  });
  it('allows production with flag + all strong passwords, and non-prod always', () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', SEED_ALLOW_PRODUCTION: 'true' };
    for (const key of SEED_PASSWORD_ENV) env[key] = 'a-very-long-password';
    expect(() => assertSeedAllowed(env)).not.toThrow();
    expect(() => assertSeedAllowed({ NODE_ENV: 'development' })).not.toThrow();
  });
});
