import { LoggerService, LogLevel } from '@nestjs/common';
import { getRequestId } from '../utils/request-context.util';

const REDACTED = '[REDACTED]';
const SENSITIVE_KEY =
  /(password|passwd|secret|token|authorization|cookie|api[-_]?key|card|cvv|dsn|database[-_]?url|jwt|session|private[-_]?key|credential|signature|salt|hash|bearer|refresh|idempotency|stripe|smtp|twilio)/i;
/** Short words need boundaries (round-6): bare /code/ redacted the
 * operational `statusCode` field and bare /pin/ redacted `shipping`.
 * Credential codes (reservationCode, verificationCode, ...) still match. */
const SENSITIVE_SHORT_KEY =
  /(?:^|[-_])(?:code|pin|otp)(?:$|[-_])|(?:reservation|order|waitlist|gift[-_]?card|verification|reset|access|promo|discount|confirmation|redemption|pickup|claim|voucher|coupon|invite|referral|loyalty)[-_]?code|pin[-_]?hash/i;
// Round 19C: redemptionCode (the gift-card secret itself, round 17/18)
// and pickupCode (the 4-digit collection credential, only shown to the
// guest once the order is ready) were missing above and logged in
// clear. Operational codes (statusCode/postalCode/employeeCode/
// dressCode) stay visible — they are not credentials.
/** Guest/staff PII must not land in logs either (round-6): keys naming a
 * person or a contact channel are redacted wholesale. `name` alone is
 * deliberately absent — job/template names are operational, not PII. */
const PII_KEY =
  /(e[-_]?mail|phone|mobile|address|to[-_]?address|recipient|first[-_]?name|last[-_]?name|full[-_]?name|guest[-_]?name|sender[-_]?name|driver[-_]?name|customer[-_]?name|author[-_]?name|contact[-_]?name|applicant[-_]?name|company[-_]?name|date[-_]?of[-_]?birth|dob|birthday|anniversary|allergy|allergen|dietary|occasion|ip[-_]?address|user[-_]?agent|device[-_]?label|file[-_]?name|resume[-_]?url|avatar[-_]?url|voter[-_]?key)/i;
/** Free-text fields a guest writes into (round 13): never log wholesale. */
const FREE_TEXT_KEY =
  /^(note|notes|message|body|subject|guestNote|customerNote|dietaryNote|allergyNote|adminNotes|allergenNotes|coverNote|recoveryNote|experienceText|cancelReason|lostReason|ownerReply)$/i;

const MAX_DEPTH = 6;
const MAX_KEYS = 50;
const MAX_ITEMS = 50;
const MAX_STRING = 2000;

/** Scrub secrets embedded in free-text (Bearer, JWTs, key=value, JSON, URLs). */
export function redactString(text: string): string {
  let out = text.slice(0, MAX_STRING);
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`);
  out = out.replace(/Basic\s+[A-Za-z0-9+/=]{8,}/gi, `Basic ${REDACTED}`);
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REDACTED);
  // Provider secret keys (Stripe etc.) wherever they appear bare.
  out = out.replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, REDACTED);
  out = out.replace(/\bwhsec_[A-Za-z0-9]{8,}\b/g, REDACTED);
  // Stripe client secrets (pi_..._secret_..., seti_..._secret_...):
  // unlike a bare pi_/cus_ id (operational, safe to log), the
  // _secret_ form is a credential that can confirm a payment.
  out = out.replace(/\b(?:pi|seti|cs)_[A-Za-z0-9]+_secret_[A-Za-z0-9]+\b/g, REDACTED);
  // key=value, key: value, and JSON "refreshToken": "value" forms. The key
  // may merely CONTAIN a sensitive word (refreshToken, clientSecret, ...).
  out = out.replace(
    /(["']?[\w-]*(?:password|passwd|secret|token|api[-_]?key|authorization|cookie|dsn|database[-_]?url|jwt|session|private[-_]?key|credential|otp|pin|cvv)[\w-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}&]+)/gi,
    `$1${REDACTED}`,
  );
  // Credentials inside URLs: scheme://user:pass@host
  out = out.replace(/(\w[\w+.-]*:\/\/)[^/@\s]+@/g, `$1${REDACTED}@`);
  // Query strings can carry tokens (?token=...): strip them from logged URLs.
  out = out.replace(/(https?:\/\/[^\s?"']+)\?[^\s"']*/g, '$1?[REDACTED]');
  // Round 19C: relative URLs in log text ("GET /public/reservations?
  // code=...") carry the same query secrets; the absolute-URL rule
  // above never matched them.
  out = out.replace(
    /(^|[\s"'(])(\/[A-Za-z0-9._~!$&()*+,;=:@%/-]*)\?[^\s"']*/g,
    '$1$2?[REDACTED]',
  );
  // PII in free text: mask email addresses and phone-like numbers.
  out = out.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[email-redacted]',
  );
  out = out.replace(
    /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g,
    '[phone-redacted]',
  );
  out = out.replace(/\+\d{7,15}\b/g, '[phone-redacted]');
  // Bare US numbers with no separators (2125550123 / 12125550123).
  out = out.replace(/\b1?\d{10}\b/g, '[phone-redacted]');
  // Round 19C: international numbers with separators (+44 20 7946
  // 0958) matched none of the patterns above. Require a leading + and
  // 7-15 digits total so dates/amounts are not eaten.
  out = out.replace(/\+\d[\d\s.-]{5,}\d/g, (match) => {
    const digits = match.replace(/\D/g, '').length;
    return digits >= 7 && digits <= 15 ? '[phone-redacted]' : match;
  });
  return out;
}

/** Strip the query string from a request path before logging. */
export function stripQuery(url: string | undefined): string {
  if (!url) return '';
  const i = url.indexOf('?');
  return i === -1 ? url : url.slice(0, i);
}

/**
 * Path safe to log: query stripped AND bearer-like path segments masked.
 * Public guest routes carry the reservation/waitlist/order code in the
 * path (/public/reservations/:code/...) — that code is a credential for
 * guest lookup/cancel, so it must never reach the log file.
 */
export function safePath(url: string | undefined): string {
  // Case-insensitive (round 19C): Express routing is case-insensitive,
  // so /Public/Reservations/<code>/cancel reaches the same handler —
  // a case-sensitive mask leaked the code into logs/envelopes.
  return stripQuery(url).replace(
    /(\/(?:reservations|waitlist|orders)\/)[^/]+/gi,
    '$1[code-redacted]',
  );
}

/** Deep-clone a value with sensitive keys redacted (safe for structured logs). */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactString(value);
  // Round 19C: a BigInt anywhere in a log payload made JSON.stringify
  // throw inside the logger, crashing the call site that was logging.
  if (typeof value === 'bigint') return value.toString();
  if (depth > MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => redact(v, depth + 1));
    if (value.length > MAX_ITEMS) items.push(`[+${value.length - MAX_ITEMS} more]`);
    return items;
  }
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of entries.slice(0, MAX_KEYS)) {
      // Round 19C: keys can themselves be PII (an object keyed by guest
      // email / phone); scrub the key text too. Operational keys are
      // untouched by redactString.
      const safeKey = redactString(k);
      try {
        out[safeKey] =
          SENSITIVE_KEY.test(k) || SENSITIVE_SHORT_KEY.test(k) || PII_KEY.test(k) || FREE_TEXT_KEY.test(k) ? REDACTED : redact(v, depth + 1);
      } catch {
        // A throwing getter must never crash the logger call site.
        out[safeKey] = '[unreadable]';
      }
    }
    if (entries.length > MAX_KEYS) out['[truncated]'] = `+${entries.length - MAX_KEYS} keys`;
    return out;
  }
  return value;
}

const LEVEL_ORDER: Record<string, number> = {
  error: 0,
  warn: 1,
  log: 2,
  debug: 3,
  verbose: 4,
};

/** Structured JSON logger: one line per event, secrets redacted. */
export class JsonLogger implements LoggerService {
  private readonly minLevel: number;

  constructor(level: LogLevel = 'log') {
    this.minLevel = LEVEL_ORDER[level] ?? 2;
  }

  private write(level: string, message: unknown, context?: string, meta?: unknown): void {
    if ((LEVEL_ORDER[level] ?? 2) > this.minLevel) return;
    const requestId = getRequestId();
    const line = {
      timestamp: new Date().toISOString(),
      level,
      context: context ?? 'App',
      // Correlation id from AsyncLocalStorage (absent for background jobs
      // that did not originate from a request).
      ...(requestId ? { requestId } : {}),
      // Structured event objects ({ event: 'http.request', ... }) are
      // flattened to top-level fields so log queries can filter on them;
      // anything else stays under `message`.
      ...(message &&
      typeof message === 'object' &&
      !Array.isArray(message) &&
      typeof (message as { event?: unknown }).event === 'string'
        ? (redact(message) as Record<string, unknown>)
        : {
            message:
              typeof message === 'string' ? redactString(message) : redact(message),
          }),
      ...(meta !== undefined ? { meta: redact(meta) } : {}),
    };
    const text = JSON.stringify(line);
    if (level === 'error') process.stderr.write(text + '\n');
    else process.stdout.write(text + '\n');
  }

  log(message: unknown, context?: string): void {
    this.write('log', message, context);
  }
  error(message: unknown, trace?: string, context?: string): void {
    this.write('error', message, context, trace ? { trace } : undefined);
  }
  warn(message: unknown, context?: string): void {
    this.write('warn', message, context);
  }
  debug(message: unknown, context?: string): void {
    this.write('debug', message, context);
  }
  verbose(message: unknown, context?: string): void {
    this.write('verbose', message, context);
  }
}
