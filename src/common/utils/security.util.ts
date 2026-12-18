import { HttpStatus } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { AppError, ErrorCodes } from '../errors/app-error';

/** Human codes/secrets are generated uppercase; normalize everywhere. */
export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * UTF-8 byte-order mark prefixed to every CSV download (round 20A):
 * Excel on Windows otherwise guesses a legacy code page and mojibakes
 * unicode guest names; Sheets/LibreOffice strip it. It precedes the
 * header row only, and csvSafeCell still apostrophe-prefixes a
 * formula-shaped first cell, so the BOM cannot un-neutralise it —
 * Excel strips the BOM, then sees the leading apostrophe (text).
 */
export const CSV_UTF8_BOM = '\uFEFF';

/** CSV formula-injection neutralization (exports opened in Excel/Sheets). */
export function csvSafeCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  // Excel/Sheets still treat " =2+5" (leading space/tab/CR) as a formula.
  // | and % are formula starters in some spreadsheet apps (round 20A);
  // mid-string occurrences ("10% off", "a|b") are left untouched.
  const neutralized = /^[\s\t\r]*[=+\-@|%]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(neutralized)
    ? `"${neutralized.replace(/"/g, '""')}"`
    : neutralized;
}

export function toCsvRow(cells: unknown[]): string {
  return cells.map(csvSafeCell).join(',');
}

/** True for loopback/private/link-local/reserved IP literals (v4 + v6). */
export function isNonPublicIp(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 || // this-net, private, loopback, multicast/reserved
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
      (a === 169 && b === 254) || // link-local (cloud metadata)
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 88 || b === 168)) || // 192.0/24, 192.88.99/24, private
      (a === 198 && (b === 18 || b === 19 || b === 51)) || // benchmarking, TEST-NET-2
      (a === 203 && b === 0) // TEST-NET-3
    );
  }
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true;
    // Expanded forms (round 19C): 0:0:0:0:0:0:0:1 is loopback and
    // 0:...:0 is unspecified, though URL parsing normally compresses
    // them before they reach here.
    if (/^(?:0+:){7}0*1$/.test(h) || /^(?:0+:){7}0+$/.test(h)) return true;
    // IPv4-mapped/compatible: ::ffff:7f00:1 or ::ffff:127.0.0.1
    const mapped = /^::(?:ffff:)?(.+)$/.exec(h);
    if (mapped) {
      const tail = mapped[1]!;
      if (isNonPublicIp(tail)) return true;
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (hex) {
        const hi = parseInt(hex[1]!, 16);
        const lo = parseInt(hex[2]!, 16);
        return isNonPublicIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
      }
    }
    const first = parseInt(h.split(':')[0] || '0', 16);
    return (
      (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
      (first & 0xfe00) === 0xfc00 || // fc00::/7 unique-local
      (first & 0xff00) === 0xff00 || // multicast
      h.startsWith('2001:db8') // documentation
    );
  }
  return false;
}

/**
 * SSRF guard for any future remote-URL fetch / stored external link:
 * public http(s) only, no embedded credentials, no private/reserved IP
 * literals (incl. IPv4-mapped IPv6), no localhost/mDNS/internal names.
 * NOTE: this is syntax-only — a public hostname can still resolve to a
 * private address (DNS rebinding). Before any server-side fetch, resolve
 * and pin the address, and re-validate redirects.
 */
export function assertPublicHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'That URL is not valid. Check it and try again.',
      HttpStatus.BAD_REQUEST,
    );
  }
  // Strip ALL trailing dots (round 19C): "localhost.." / "foo.local.."
  // previously slipped past the exact/suffix checks below.
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  const blocked =
    !['http:', 'https:'].includes(url.protocol) ||
    Boolean(url.username || url.password) ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal' ||
    isNonPublicIp(host);
  if (blocked) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'That URL is not allowed. Use a public http or https address.',
      HttpStatus.BAD_REQUEST,
    );
  }
  return url;
}

/**
 * Stored image URLs are rendered by frontends as img src / href, so
 * only http(s) absolute URLs (no embedded credentials) and
 * site-relative paths are allowed. javascript:, data:, vbscript:,
 * protocol-relative //host, backslash and whitespace/control-char
 * smuggling are rejected. Empty/null means "no image" and is allowed.
 * (Round 33C: moved here from menu/dto/shared so events, gift-card
 * designs and enquiry suites — whose imageUrl had no scheme check at
 * all — share the exact menu/content rule.)
 */
export function isSafeImageUrl(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  // No whitespace/control characters anywhere (incl. leading-space
  // scheme smuggling) and no backslashes (\\host / /\host tricks).
  // eslint-disable-next-line no-control-regex -- intentional rejection
  if (/[\u0000-\u0020\u007f\\]/.test(value)) return false;
  if (value.startsWith('/')) return !value.startsWith('//');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    ['https:', 'http:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    Boolean(url.hostname)
  );
}

const IMAGE_SIGNATURES: Array<{ mime: string; test: (b: Buffer) => boolean }> = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 },
  {
    mime: 'image/png',
    test: (b) =>
      b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
  {
    mime: 'image/webp',
    test: (b) =>
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WEBP',
  },
  { mime: 'image/gif', test: (b) => b.subarray(0, 4).toString('ascii') === 'GIF8' },
  { mime: 'application/pdf', test: (b) => b.subarray(0, 5).toString('ascii') === '%PDF-' },
];

/** Mime sniffing by magic bytes — never trust the client's Content-Type. */
export function sniffMimeType(buffer: Buffer): string | null {
  return IMAGE_SIGNATURES.find((s) => s.test(buffer))?.mime ?? null;
}

/** Human file-type names for upload errors (round 29C: no raw MIME). */
const MIME_LABELS: Record<string, string> = {
  'image/jpeg': 'a JPEG image',
  'image/png': 'a PNG image',
  'image/webp': 'a WebP image',
  'image/gif': 'a GIF image',
  'application/pdf': 'a PDF file',
};

export function assertAllowedUpload(
  buffer: Buffer,
  allowedMimes: readonly string[],
): string {
  const mime = sniffMimeType(buffer);
  if (!mime || !allowedMimes.includes(mime)) {
    throw new AppError(
      ErrorCodes.UNSUPPORTED_MEDIA_TYPE,
      `That file type is not supported. Please upload ${allowedMimes
        .map((mime) => MIME_LABELS[mime] ?? mime)
        .join(', ')}.`,
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    );
  }
  return mime;
}

/**
 * Gift-card redemption codes: crypto-random, shown once, stored only as
 * HMAC-SHA256 (GIFT_CARD_HMAC_SECRET). Never log the plain code.
 */
export function generateGiftCardSecret(): string {
  return randomBytes(18).toString('base64url').toUpperCase();
}

/**
 * Resolve the gift-card HMAC key: dedicated GIFT_CARD_HMAC_SECRET when set
 * (required in production by env validation), otherwise derive one from
 * JWT_ACCESS_SECRET so a fresh local install works with only the required
 * env vars.
 */
export function resolveGiftCardHmacKey(config: {
  get(key: string, options?: { infer: true }): string | undefined;
}): string {
  const dedicated = config.get('GIFT_CARD_HMAC_SECRET', { infer: true });
  if (dedicated) return dedicated;
  const jwtSecret = config.get('JWT_ACCESS_SECRET', { infer: true }) ?? '';
  return createHmac('sha256', jwtSecret)
    .update('ember-oak:gift-card-hmac:v1')
    .digest('hex');
}

export function hashGiftCardSecret(secret: string, hmacKey: string): string {
  return createHmac('sha256', hmacKey).update(secret).digest('hex');
}

export function giftCardSecretMatches(
  secret: string,
  storedHash: string,
  hmacKey: string,
): boolean {
  const a = Buffer.from(hashGiftCardSecret(secret, hmacKey), 'utf8');
  const b = Buffer.from(storedHash, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
