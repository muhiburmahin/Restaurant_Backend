import { z } from 'zod';
import {
  DEFAULT_CODE_PREFIX, DEFAULT_CURRENCY, DEFAULT_LOCALE,
  DEFAULT_RESTAURANT_NAME, DEFAULT_TIMEZONE, isValidTimezone,
  restaurantDomain,
} from './brand';

/**
 * Environment validation (fail fast with exact, field-level messages).
 * Optional integrations (Stripe/SMTP/SMS/S3) stay empty = stub/log mode
 * outside production (the Stripe stub is hard-disabled in production,
 * so empty Stripe keys there mean payments are disabled, not stubbed);
 * the app must still boot for the demo with only DATABASE_URL + JWT secrets.
 */
const optionalString = z
  .string()
  .max(4096)
  .optional()
  .transform((v) => (v === '' ? undefined : v));

/** Optional string with an explicit length bound (empty = unset). */
const optionalBounded = (max: number, min = 0) =>
  z
    .string()
    .min(min)
    .max(max)
    .optional()
    .transform((v) => (v === '' ? undefined : v));

/** Optional string that must match a shape when set (empty = unset). */
const optionalPattern = (pattern: RegExp, message: string, max = 512) =>
  optionalBounded(max).refine(
    (v) => v === undefined || pattern.test(v),
    message,
  );


/** Strict boolean: only true/false/1/0/yes/no/on/off (never "0" => true). */
const strictBoolean = (defaultValue?: boolean) => {
  const base = z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (v) => ['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'].includes(v),
      'must be a boolean (true/false/1/0/yes/no/on/off)',
    )
    .transform((v) => ['true', '1', 'yes', 'on'].includes(v));
  return defaultValue === undefined ? base.optional() : base.default(String(defaultValue));
};

const optionalUrl = optionalBounded(2048).refine(
  (v) => v === undefined || isHttpUrl(v),
  'must be a valid http(s) URL',
);
const optionalEmail = optionalBounded(254).refine(
  (v) => v === undefined || z.string().email().safeParse(v).success,
  'must be a valid email address',
);
function isHttpUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
  } catch { return false; }
}
function isOrigin(v: string): boolean {
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') &&
      u.origin === v.replace(/\/$/, '') && !u.username && !u.password;
  } catch { return false; }
}

/** Placeholder / low-entropy secret detection (production only). */
export function isWeakSecret(v: string): boolean {
  const lower = v.toLowerCase();
  if (/(change[-_ ]?me|changeme|placeholder|example|replace[-_ ]?me|your[-_]|todo|default|password|secret123|letmein|xxxx|123456)/.test(lower)) return true;
  if (new Set(v).size < 10) return true;
  // Repeated short pattern, e.g. "abcd1234abcd1234..."
  for (let period = 1; period <= 16; period++) {
    if (v.length >= period * 3 && v === v.slice(0, period).repeat(Math.ceil(v.length / period)).slice(0, v.length)) return true;
  }
  const freq = new Map<string, number>();
  for (const ch of v) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const n of freq.values()) { const p = n / v.length; entropy -= p * Math.log2(p); }
  return entropy < 3.0;
}

/** Access-token TTL: "900", "900s", "15m", "1h" — capped at 1 hour. */
export function parseAccessTokenTtlSeconds(v: string): number | null {
  const m = /^(\d+)(s|m|h)?$/.exec(v.trim());
  if (!m) return null;
  const mult = m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1;
  const secs = Number(m[1]) * mult;
  return secs >= 60 && secs <= 3600 ? secs : null;
}

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_PUBLIC_URL: optionalUrl,
  /** Base for emailed reset/verify/invite links. Optional in dev
   * (links fall back to relative paths); REQUIRED + https +
   * non-localhost in production (superRefine below), otherwise those
   * token links are unusable for real users. */
  FRONTEND_URL: optionalUrl,
  /** Comma-separated allowlist, e.g. "http://localhost:3000,https://example.com".
   * The localhost default is dev-only: production rejects localhost/
   * loopback and http origins (superRefine below). */
  CORS_ORIGINS: z.string().max(2048).default('http://localhost:3000').refine(
      (v) => {
        const origins = v.split(',').map((o) => o.trim()).filter(Boolean);
        return origins.length >= 1 && origins.length <= 20 && origins.every(isOrigin);
      },
      'CORS_ORIGINS must be 1-20 comma-separated http(s) origins (no paths, no wildcard)',
    ),
  LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
  /** In-process scheduled jobs (outbox drain, token cleanup, export expiry) */
  JOBS_ENABLED: strictBoolean(true),
  JOBS_INTERVAL_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  SLOW_QUERY_MS: z.coerce.number().int().min(1).max(60000).default(500),
  /** Public menu/content/theme in-memory cache TTL (round 9).
   * 0 disables storing (ETag/304 still served). Per-route caps apply
   * on top (menu 30s — live availability). Multi-instance: other
   * instances serve stale until this TTL; see
   * src/common/cache/public-cache.service.ts. */
  PUBLIC_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
  /** Optional error tracking (off unless set; hook only, no SDK bundled).
   * DSNs carry the public key as URL username, so isHttpUrl (which
   * rejects credentials) does not apply; still http(s) + bounded. */
  SENTRY_DSN: optionalBounded(512).refine(
    (v) => {
      if (v === undefined) return true;
      try {
        const u = new URL(v);
        return (u.protocol === 'http:' || u.protocol === 'https:') && !u.password;
      } catch { return false; }
    },
    'SENTRY_DSN must be a valid http(s) DSN URL',
  ),
  METRICS_ENABLED: strictBoolean(true),
  /** HMAC key for gift-card redemption-code hashing */
  GIFT_CARD_HMAC_SECRET: optionalBounded(512).refine(
    (v) => v === undefined || v.length >= 32,
    'GIFT_CARD_HMAC_SECRET must be at least 32 characters when set',
  ),
  /** Unset = on outside production, OFF in production. */
  SWAGGER_ENABLED: strictBoolean(),

  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required (PostgreSQL connection string)')
    .max(2048, 'DATABASE_URL is too long')
    .refine(
      (v) => {
        if (!v.startsWith('postgresql://') && !v.startsWith('postgres://')) return false;
        try {
          const u = new URL(v);
          return Boolean(u.hostname) && u.pathname.length > 1;
        } catch { return false; }
      },
      'DATABASE_URL must be a postgresql:// URL with a host and database name',
    ),

  JWT_ACCESS_SECRET: z
    .string()
    .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters')
    .max(512, 'JWT_ACCESS_SECRET is too long'),
  /** Reserved: refresh tokens are opaque + DB-hashed, so this is optional. */
  JWT_REFRESH_SECRET: optionalBounded(512).refine(
    (v) => v === undefined || v.length >= 32,
    'JWT_REFRESH_SECRET must be at least 32 characters when set',
  ),
  /** Access-token lifetime, e.g. 15m / 1h */
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m').refine(
    (v) => parseAccessTokenTtlSeconds(v) !== null,
    'JWT_ACCESS_EXPIRES_IN must be like 900s/15m/1h and at most 1h',
  ),
  /** Refresh session lifetime in days */
  JWT_REFRESH_EXPIRES_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  /** Newsletter confirm/unsubscribe token HMAC key (falls back to
   * JWT_ACCESS_SECRET when unset; min 32 when set). */
  NEWSLETTER_TOKEN_SECRET: optionalBounded(512).refine(
    (v) => v === undefined || v.length >= 32,
    'NEWSLETTER_TOKEN_SECRET must be at least 32 characters when set',
  ),
  /** Public web base for emailed newsletter links (APP_URL = legacy alias). */
  PUBLIC_WEB_URL: optionalUrl,
  APP_URL: optionalUrl,

  THROTTLE_TTL_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  THROTTLE_LIMIT: z.coerce.number().int().min(1).max(100000).default(120),
  AUTH_THROTTLE_LIMIT: z.coerce.number().int().min(1).max(1000).default(10),
  /** Express trust proxy: false | true | hop count (set 1 behind one LB). */
  TRUST_PROXY: z.string().default('false').transform((v, ctx) => {
    const t = v.trim().toLowerCase();
    if (t === 'false' || t === '0') return false;
    if (t === 'true') return true;
    if (/^[1-9]\d*$/.test(t) && Number(t) <= 10) return Number(t);
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'TRUST_PROXY must be false, true, or a hop count from 1 to 10' });
    return z.NEVER;
  }),
  /** Explicit JSON/urlencoded body cap (multipart uploads use MAX_UPLOAD_MB). */
  BODY_LIMIT_KB: z.coerce.number().int().min(16).max(10240).default(1024),
  /** Per-request handler timeout: no response started within this
   * budget -> 504 GATEWAY_TIMEOUT envelope (round 8). The HTTP
   * server's requestTimeout (upload-inclusive) is derived in main.ts
   * to always exceed it. Raise for slow report/export generation. */
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(60000),
  /** gzip/deflate response compression (off when a proxy compresses). */
  COMPRESSION_ENABLED: strictBoolean(true),
  /** Responses smaller than this are sent uncompressed. */
  COMPRESSION_THRESHOLD_BYTES: z.coerce.number().int().min(0).max(1048576).default(1024),

  // Brand / template identity (round 7). Defaults = the Ember & Oak
  // demo; a new client sets these instead of editing code. See
  // docs/TEMPLATE-REUSE-GUIDE.md. Code prefix: existing reference
  // codes stay valid if it changes (exact-string lookups).
  RESTAURANT_NAME: z.string().trim().min(1).max(120).default(DEFAULT_RESTAURANT_NAME),
  RESTAURANT_CODE_PREFIX: z.string().trim().toUpperCase()
    .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'RESTAURANT_CODE_PREFIX must be 2-6 letters/digits starting with a letter (e.g. EO)')
    .default(DEFAULT_CODE_PREFIX),
  RESTAURANT_TIMEZONE: z.string().trim()
    .refine(isValidTimezone, 'RESTAURANT_TIMEZONE must be a valid IANA timezone (e.g. America/New_York)')
    .default(DEFAULT_TIMEZONE),
  RESTAURANT_CURRENCY: z.string().trim().toUpperCase()
    .regex(/^[A-Z]{3}$/, 'RESTAURANT_CURRENCY must be a 3-letter ISO code (e.g. USD)')
    .default(DEFAULT_CURRENCY),
  RESTAURANT_LOCALE: z.string().trim().min(2).max(35)
    .refine((v) => { try { new Intl.Locale(v); return true; } catch { return false; } },
      'RESTAURANT_LOCALE must be a valid BCP-47 locale (e.g. en-US)')
    .default(DEFAULT_LOCALE),
  // Unset = derived in the transform below: emberandoak.com for the
  // demo brand, <brand>.example.com placeholder when rebranded, so a
  // renamed deployment never inherits the demo domain (round 15).
  RESTAURANT_DOMAIN: z.string().trim().toLowerCase()
    .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/, 'RESTAURANT_DOMAIN must be a bare domain (e.g. example.com)')
    .optional(),

  // Seed (unset = derived from RESTAURANT_NAME / RESTAURANT_DOMAIN in
  // the transform below, reproducing the historical demo defaults)
  SEED_OWNER_EMAIL: optionalEmail,
  SEED_OWNER_PASSWORD: optionalBounded(256),
  SEED_OWNER_NAME: optionalBounded(120),
  SEED_DEMO_CUSTOMER_EMAIL: optionalEmail,
  SEED_DEMO_CUSTOMER_PASSWORD: optionalBounded(256),
  // Seed-only vars (prisma/seed.ts reads process.env directly; typed
  // here so a set-but-malformed value fails fast at API boot too).
  SEED_MANAGER_PASSWORD: optionalBounded(256),
  SEED_HOST_PASSWORD: optionalBounded(256),
  SEED_KITCHEN_PASSWORD: optionalBounded(256),
  SEED_STAFF_PASSWORD: optionalBounded(256),
  SEED_ALLOW_PRODUCTION: strictBoolean(),
  SEED_CONTACT_EMAIL: optionalEmail,
  SEED_LOCATION_SLUG: optionalPattern(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'SEED_LOCATION_SLUG must use lowercase letters, numbers and single hyphens',
    80,
  ),
  SEED_CITY: optionalBounded(120),

  // Stripe (all three empty = stub/demo mode outside production,
  // never a real charge; in production the stub paths are
  // hard-disabled, so all-empty means payments are disabled).
  // STRIPE_PUBLISHABLE_KEY is the ONLY Stripe key that is public-safe:
  // it is served to the browser (GET /public/restaurant) so Stripe.js
  // can initialise. The secret/webhook keys never leave the server.
  STRIPE_PUBLISHABLE_KEY: optionalPattern(
    /^pk_(test|live)_[A-Za-z0-9_]+$/,
    'STRIPE_PUBLISHABLE_KEY must be a Stripe publishable key (pk_test_..., pk_live_...)',
    256,
  ),
  STRIPE_SECRET_KEY: optionalPattern(
    /^(sk|rk)_(test|live)_[A-Za-z0-9_]+$/,
    'STRIPE_SECRET_KEY must be a Stripe secret/restricted key (sk_test_..., sk_live_...)',
    256,
  ),
  STRIPE_WEBHOOK_SECRET: optionalPattern(
    /^whsec_[A-Za-z0-9_]+$/,
    'STRIPE_WEBHOOK_SECRET must be a Stripe webhook signing secret (whsec_...)',
    256,
  ),
  /** Unset = RESTAURANT_CURRENCY lowercased (transform below). */
  STRIPE_CURRENCY: optionalString.refine(
    (v) => v === undefined || /^[a-zA-Z]{3}$/.test(v.trim()),
    'STRIPE_CURRENCY must be a 3-letter ISO code (e.g. usd)',
  ),

  // Email (empty SMTP_HOST = log-only)
  SMTP_HOST: optionalPattern(
    /^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/,
    'SMTP_HOST must be a hostname (no scheme, port or path)',
    253,
  ),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: strictBoolean(false),
  SMTP_USER: optionalBounded(254),
  SMTP_PASS: optionalBounded(256),
  /** Unset = "<RESTAURANT_NAME> <no-reply@<RESTAURANT_DOMAIN>>". */
  MAIL_FROM: optionalBounded(320).refine(
    (v) => v === undefined || /<[^<>@\s]+@[^<>@\s]+>\s*$/.test(v) || /^[^<>@\s]+@[^<>@\s]+$/.test(v),
    'MAIL_FROM must be an email address, optionally "Name <email>"',
  ),

  // SMS (empty = log-only; Twilio REST when all three are set)
  TWILIO_ACCOUNT_SID: optionalPattern(
    /^AC[0-9a-fA-F]{32}$/,
    'TWILIO_ACCOUNT_SID must be a Twilio account SID (AC + 32 hex chars)',
    64,
  ),
  TWILIO_AUTH_TOKEN: optionalBounded(128),
  TWILIO_FROM_NUMBER: optionalPattern(
    /^\+?[A-Za-z0-9]{3,20}$/,
    'TWILIO_FROM_NUMBER must be an E.164 number or sender id (max 20 chars)',
    20,
  ),

  // Storage (local disk default; S3-compatible optional)
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  UPLOAD_DIR: z.string().trim().min(1).max(512).default('./uploads'),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(100).default(10),
  /** https required in production when set (superRefine below):
   * credentials/media URLs must not travel over plain http. */
  S3_ENDPOINT: optionalUrl,
  S3_BUCKET: optionalPattern(
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
    'S3_BUCKET must be a valid bucket name (3-63 lowercase chars)',
    63,
  ),
  S3_ACCESS_KEY_ID: optionalBounded(128),
  S3_SECRET_ACCESS_KEY: optionalBounded(256),
  S3_REGION: z.string().trim().regex(/^[a-z0-9-]{1,32}$/, 'S3_REGION must be a region name (e.g. auto, us-east-1)').default('auto'),
  S3_PUBLIC_BASE_URL: optionalUrl,
}).superRefine((env, ctx) => {
  // A publishable key from the other mode (pk_test_ with sk_live_ or
  // vice versa) can never confirm the PaymentIntents this API creates:
  // Stripe.js would talk to the wrong mode/account and every checkout
  // would fail in the browser. That is a plain misconfiguration in
  // every environment, so it fails fast even outside production.
  if (env.STRIPE_PUBLISHABLE_KEY && env.STRIPE_SECRET_KEY) {
    const mode = (k: string) => k.split('_')[1];
    if (mode(env.STRIPE_PUBLISHABLE_KEY) !== mode(env.STRIPE_SECRET_KEY)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['STRIPE_PUBLISHABLE_KEY'],
        message:
          'STRIPE_PUBLISHABLE_KEY and STRIPE_SECRET_KEY must be from the same Stripe mode (both test or both live) and account',
      });
    }
  }
  if (env.NODE_ENV !== 'production') return;
  const weak = (path: string, v: string | undefined, required: boolean) => {
    if (v === undefined) {
      if (required) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: `${path} is required in production (long random value, e.g. openssl rand -hex 32)` });
    } else if (isWeakSecret(v)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: `${path} looks like a placeholder or low-entropy value; set a long random secret in production` });
    }
  };
  weak('JWT_ACCESS_SECRET', env.JWT_ACCESS_SECRET, true);
  weak('JWT_REFRESH_SECRET', env.JWT_REFRESH_SECRET, false);
  weak('GIFT_CARD_HMAC_SECRET', env.GIFT_CARD_HMAC_SECRET, true);
  weak('NEWSLETTER_TOKEN_SECRET', env.NEWSLETTER_TOKEN_SECRET, false);
  // Partial integration config silently degrades to stub/log mode;
  // in production that is a misconfiguration, not a mode. Fail fast.
  const partial = (path: string, message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  // Stripe is all-or-nothing in production: secret without webhook
  // never settles, secret/webhook without publishable leaves browser
  // checkout unable to initialise Stripe.js, and publishable without
  // secret would initialise Stripe.js against stub PaymentIntents.
  // Outside production partial config still boots (demo/dev), but the
  // public payload then reports paymentsEnabled=false and withholds
  // the publishable key (see src/config/public-payments-config.ts).
  // All three empty boots in production too, but that is NOT stub
  // mode there: stub payment creation/confirmation is hard-disabled
  // in production (payments-shared.ts assertStubAllowed -> 503), so
  // payments are simply disabled until Stripe is configured. The
  // operator message below says exactly that (round 36B).
  const stripeVars = [
    'STRIPE_PUBLISHABLE_KEY',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
  ] as const;
  const stripeSet = stripeVars.filter((k) => Boolean(env[k]));
  if (stripeSet.length > 0 && stripeSet.length < stripeVars.length) {
    for (const missing of stripeVars.filter((k) => !env[k])) {
      partial(
        missing,
        `${missing} must be set in production: STRIPE_PUBLISHABLE_KEY, STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must be set together (same Stripe account/mode), or all three left empty to run with payments disabled (stub/demo payments are hard-disabled in production, so no payment can be taken until Stripe is configured)`,
      );
    }
  }
  const twilioSet = [env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, env.TWILIO_FROM_NUMBER]
    .filter(Boolean).length;
  if (twilioSet > 0 && twilioSet < 3) {
    partial('TWILIO_ACCOUNT_SID', 'TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER must all be set in production (or all empty for log-only SMS)');
  }
  if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASS)) {
    partial(
      env.SMTP_USER ? 'SMTP_PASS' : 'SMTP_USER',
      'SMTP_USER and SMTP_PASS must be set together in production',
    );
  }
  if (env.STORAGE_DRIVER === 's3' && !(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY)) {
    partial('S3_BUCKET', 'STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY in production');
  }
  // TRUST_PROXY=true trusts X-Forwarded-For from ANY client: rate limits
  // keyed on req.ip become spoofable. Behind a proxy use the hop count.
  if (env.TRUST_PROXY === true) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['TRUST_PROXY'], message: 'TRUST_PROXY=true is not allowed in production; set the proxy hop count (e.g. 1) or false' });
  }
  // Public URL hygiene (round 34A). Reset/verify/invite links are
  // built as `${FRONTEND_URL}/reset-password?token=...` (auth-email-
  // tokens.ts, staff-invites.service.ts): unset in production they
  // degrade to relative paths no mail client can open, and a
  // localhost/http base is equally unusable or leaks the token over
  // plain http. There is deliberately NO localhost exemption any
  // more — a production boot must name the real public frontend.
  // (Dev/test keep the localhost defaults; local prod-mode smoke
  // tests set a throwaway https FRONTEND_URL/CORS_ORIGINS instead.)
  const isLocalHost = (hostname: string) => {
    const h = hostname.toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
    return (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h === '::1' ||
      h === '0.0.0.0' ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
    );
  };
  if (!env.FRONTEND_URL) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['FRONTEND_URL'],
      message:
        'FRONTEND_URL is required in production: set it to the public https frontend address (e.g. https://app.example.com) so password-reset, email-verification and staff-invite links are absolute and usable',
    });
  } else {
    const u = new URL(env.FRONTEND_URL);
    if (u.protocol !== 'https:' || isLocalHost(u.hostname)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FRONTEND_URL'],
        message:
          'FRONTEND_URL must be a public https URL in production (not http, not localhost/127.0.0.1): reset/verify/invite links carry tokens and must reach real users',
      });
    }
  }
  // Other public bases are optional, but when set they get the same
  // treatment: https + non-localhost, or emailed/API links break.
  for (const key of ['API_PUBLIC_URL', 'PUBLIC_WEB_URL', 'APP_URL'] as const) {
    const v = env[key];
    if (!v) continue;
    const u = new URL(v);
    if (u.protocol !== 'https:' || isLocalHost(u.hostname)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must be a public https URL in production (not http, not localhost/127.0.0.1), or be left unset`,
      });
    }
  }
  // Credentialed CORS: the dev default http://localhost:3000 must
  // never pass a production boot, and no http origin may be trusted.
  for (const origin of parseCorsOrigins(env.CORS_ORIGINS)) {
    const u = new URL(origin);
    if (isLocalHost(u.hostname)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_ORIGINS'],
        message: `CORS_ORIGINS must not contain localhost/loopback origins in production (found ${origin}); set CORS_ORIGINS to the exact public https frontend origin(s), e.g. https://app.example.com`,
      });
    } else if (u.protocol !== 'https:') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_ORIGINS'],
        message: `CORS origin ${origin} must use https in production; set CORS_ORIGINS to the exact public https frontend origin(s)`,
      });
    }
  }
  // S3 endpoint/public base: when set, https only in production —
  // signed requests and public media URLs must not go over plain
  // http. Applies even while STORAGE_DRIVER=local (a set-but-http
  // value is a misconfiguration waiting for the driver flip), and
  // a local MinIO must sit behind an https proxy in production.
  for (const key of ['S3_ENDPOINT', 'S3_PUBLIC_BASE_URL'] as const) {
    const v = env[key];
    if (v && new URL(v).protocol !== 'https:') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must use https in production when set (put a local S3/MinIO behind an https proxy), or be left unset`,
      });
    }
  }
}).transform((env) => {
  const domain = restaurantDomain({
    RESTAURANT_NAME: env.RESTAURANT_NAME,
    RESTAURANT_DOMAIN: env.RESTAURANT_DOMAIN,
  });
  return {
    ...env,
    RESTAURANT_DOMAIN: domain,
    SWAGGER_ENABLED: env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production',
    // Derived brand defaults (explicit env always wins).
    SEED_OWNER_EMAIL: env.SEED_OWNER_EMAIL ?? `owner@${domain}`,
    SEED_OWNER_NAME: env.SEED_OWNER_NAME ?? `${env.RESTAURANT_NAME} Owner`,
    SEED_DEMO_CUSTOMER_EMAIL:
      env.SEED_DEMO_CUSTOMER_EMAIL ?? `demo@${domain}`,
    MAIL_FROM:
      env.MAIL_FROM ?? `${env.RESTAURANT_NAME} <no-reply@${domain}>`,
    STRIPE_CURRENCY: (env.STRIPE_CURRENCY ?? env.RESTAURANT_CURRENCY).toLowerCase(),
  };
});

export type Env = z.infer<typeof envSchema>;

/** Used by @nestjs/config `validate` — throws one clear multi-line error. */
export function validateEnv(config: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (i) => `  - ${i.path.join('.') || '(env)'}: ${i.message}`,
    );
    throw new Error(
      `Invalid environment configuration:\n${lines.join('\n')}\n` +
        'Copy apps/api/.env.example to apps/api/.env and fill the required values.',
    );
  }
  return parsed.data;
}

export function parseCorsOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((o) => o.trim().replace(/\/$/, '')) // Origin headers never carry a trailing slash
    .filter(Boolean);
}
