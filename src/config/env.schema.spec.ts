import { randomBytes } from 'crypto';
import { isWeakSecret, parseAccessTokenTtlSeconds, validateEnv } from './env.schema';

const strong = () => randomBytes(32).toString('hex');
const base = () => ({
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  JWT_ACCESS_SECRET: strong(),
});
const prodBase = () => ({
  ...base(),
  NODE_ENV: 'production',
  GIFT_CARD_HMAC_SECRET: strong(),
  FRONTEND_URL: 'https://app.example.com',
  CORS_ORIGINS: 'https://app.example.com',
});

describe('env validation (security fixes)', () => {
  it('rejects placeholder JWT secret in production even at 32+ chars', () => {
    expect(() =>
      validateEnv({
        ...base(),
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'change-me-change-me-change-me-1234',
        GIFT_CARD_HMAC_SECRET: strong(),
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('rejects low-entropy JWT secret in production', () => {
    expect(() =>
      validateEnv({
        ...base(),
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'a'.repeat(48),
        GIFT_CARD_HMAC_SECRET: strong(),
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
    expect(isWeakSecret('abcd1234'.repeat(6))).toBe(true);
    expect(isWeakSecret(strong())).toBe(false);
  });

  it('allows placeholder secret outside production (local demo)', () => {
    const env = validateEnv({
      ...base(),
      JWT_ACCESS_SECRET: 'change-me-change-me-change-me-1234',
    });
    expect(env.NODE_ENV).toBe('development');
  });

  it('requires GIFT_CARD_HMAC_SECRET (min 32) in production', () => {
    expect(() => validateEnv({ ...base(), NODE_ENV: 'production' })).toThrow(
      /GIFT_CARD_HMAC_SECRET/,
    );
    expect(() =>
      validateEnv({ ...base(), NODE_ENV: 'production', GIFT_CARD_HMAC_SECRET: 'short' }),
    ).toThrow(/GIFT_CARD_HMAC_SECRET/);
    const env = validateEnv(prodBase());
    expect(env.NODE_ENV).toBe('production');
  });

  it('strict booleans: 0/false disable, garbage is an error', () => {
    expect(validateEnv({ ...base(), SWAGGER_ENABLED: '0' }).SWAGGER_ENABLED).toBe(false);
    expect(validateEnv({ ...base(), JOBS_ENABLED: '0' }).JOBS_ENABLED).toBe(false);
    expect(validateEnv({ ...base(), METRICS_ENABLED: 'off' }).METRICS_ENABLED).toBe(false);
    expect(() => validateEnv({ ...base(), SWAGGER_ENABLED: 'maybe' })).toThrow(
      /SWAGGER_ENABLED/,
    );
  });

  it('Swagger defaults off in production, on elsewhere, explicit wins', () => {
    expect(validateEnv(base()).SWAGGER_ENABLED).toBe(true);
    expect(validateEnv(prodBase()).SWAGGER_ENABLED).toBe(false);
    expect(
      validateEnv({ ...prodBase(), SWAGGER_ENABLED: 'true' }).SWAGGER_ENABLED,
    ).toBe(true);
  });

  it('caps JWT_ACCESS_EXPIRES_IN at 1h and validates format', () => {
    expect(parseAccessTokenTtlSeconds('15m')).toBe(900);
    expect(parseAccessTokenTtlSeconds('1h')).toBe(3600);
    expect(parseAccessTokenTtlSeconds('9999d')).toBeNull();
    expect(parseAccessTokenTtlSeconds('2h')).toBeNull();
    expect(() => validateEnv({ ...base(), JWT_ACCESS_EXPIRES_IN: '9999d' })).toThrow(
      /JWT_ACCESS_EXPIRES_IN/,
    );
  });

  it('URL-validates FRONTEND_URL/API_PUBLIC_URL/CORS_ORIGINS', () => {
    expect(() => validateEnv({ ...base(), FRONTEND_URL: 'not a url' })).toThrow(
      /FRONTEND_URL/,
    );
    expect(() => validateEnv({ ...base(), API_PUBLIC_URL: 'ftp://x.example' })).toThrow(
      /API_PUBLIC_URL/,
    );
    expect(() => validateEnv({ ...base(), CORS_ORIGINS: '*' })).toThrow(/CORS_ORIGINS/);
    expect(() =>
      validateEnv({ ...base(), CORS_ORIGINS: 'https://example.com/path' }),
    ).toThrow(/CORS_ORIGINS/);
    const env = validateEnv({
      ...base(),
      CORS_ORIGINS: 'https://example.com, http://localhost:3000',
    });
    expect(env.CORS_ORIGINS).toContain('example.com');
  });

  it('parses TRUST_PROXY and BODY_LIMIT_KB', () => {
    expect(validateEnv(base()).TRUST_PROXY).toBe(false);
    expect(validateEnv({ ...base(), TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(() => validateEnv({ ...base(), TRUST_PROXY: 'sometimes' })).toThrow(
      /TRUST_PROXY/,
    );
    expect(() => validateEnv({ ...base(), TRUST_PROXY: '99' })).toThrow(
      /TRUST_PROXY/,
    );
    expect(validateEnv(base()).BODY_LIMIT_KB).toBe(1024);
  });

  it('bounds numeric knobs and CORS list size', () => {
    expect(() => validateEnv({ ...base(), JOBS_INTERVAL_SECONDS: '99999' })).toThrow(
      /JOBS_INTERVAL_SECONDS/,
    );
    expect(() => validateEnv({ ...base(), THROTTLE_LIMIT: '999999999' })).toThrow(
      /THROTTLE_LIMIT/,
    );
    expect(() => validateEnv({ ...base(), CORS_ORIGINS: '' })).toThrow(/CORS_ORIGINS/);
    expect(() =>
      validateEnv({
        ...base(),
        CORS_ORIGINS: Array(21).fill('https://example.com').join(','),
      }),
    ).toThrow(/CORS_ORIGINS/);
  });

  it('shape-validates integration credentials when set', () => {
    expect(() => validateEnv({ ...base(), STRIPE_SECRET_KEY: 'not-a-key' })).toThrow(
      /STRIPE_SECRET_KEY/,
    );
    expect(() => validateEnv({ ...base(), STRIPE_WEBHOOK_SECRET: 'secret' })).toThrow(
      /STRIPE_WEBHOOK_SECRET/,
    );
    expect(() => validateEnv({ ...base(), TWILIO_ACCOUNT_SID: 'AC123' })).toThrow(
      /TWILIO_ACCOUNT_SID/,
    );
    expect(() => validateEnv({ ...base(), SMTP_HOST: 'https://smtp.example.com' })).toThrow(
      /SMTP_HOST/,
    );
    expect(() => validateEnv({ ...base(), MAIL_FROM: 'not an email' })).toThrow(/MAIL_FROM/);
    expect(() => validateEnv({ ...base(), EMAIL_HOST: 'https://smtp.gmail.com' })).toThrow(
      /EMAIL_HOST/,
    );
    expect(() => validateEnv({ ...base(), EMAIL_FROM: 'not an email' })).toThrow(/EMAIL_FROM/);
    expect(() => validateEnv({ ...base(), CLOUDINARY_CLOUD_NAME: 'bad cloud name!' })).toThrow(
      /CLOUDINARY_CLOUD_NAME/,
    );
    expect(() => validateEnv({ ...base(), SENTRY_DSN: 'not a url' })).toThrow(/SENTRY_DSN/);
    expect(
      validateEnv({ ...base(), SENTRY_DSN: 'https://abc123@o1.ingest.sentry.io/42' })
        .SENTRY_DSN,
    ).toContain('sentry.io');
  });

  it('validates newsletter/public-web vars read via process.env', () => {
    expect(() => validateEnv({ ...base(), NEWSLETTER_TOKEN_SECRET: 'short' })).toThrow(
      /NEWSLETTER_TOKEN_SECRET/,
    );
    expect(() => validateEnv({ ...base(), PUBLIC_WEB_URL: 'not a url' })).toThrow(
      /PUBLIC_WEB_URL/,
    );
    expect(() =>
      validateEnv({
        ...base(),
        NODE_ENV: 'production',
        GIFT_CARD_HMAC_SECRET: strong(),
        PUBLIC_WEB_URL: 'http://example.com',
      }),
    ).toThrow(/PUBLIC_WEB_URL/);
  });

  it('production: partial integration config fails fast', () => {
    const prod = prodBase();
    expect(() =>
      validateEnv({ ...prod, STRIPE_SECRET_KEY: 'sk_live_abc123' }),
    ).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(() =>
      validateEnv({ ...prod, TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}` }),
    ).toThrow(/TWILIO/);
    expect(() => validateEnv({ ...prod, SMTP_USER: 'mailer' })).toThrow(/SMTP_PASS/);
    expect(() => validateEnv({ ...prod, EMAIL_USER: 'owner@gmail.com' })).toThrow(/EMAIL_PASS/);
    expect(() => validateEnv({ ...prod, STORAGE_DRIVER: 'cloudinary' })).toThrow(
      /CLOUDINARY_CLOUD_NAME/,
    );
    // Complete or fully-empty integrations still boot.
    expect(
      validateEnv({
        ...prod,
        STRIPE_PUBLISHABLE_KEY: 'pk_live_abc123',
        STRIPE_SECRET_KEY: 'sk_live_abc123',
        STRIPE_WEBHOOK_SECRET: 'whsec_abc123',
      }).NODE_ENV,
    ).toBe('production');
  });

  it('seed vars are typed/bounded and demo password has no known default', () => {
    expect(validateEnv(base()).SEED_DEMO_CUSTOMER_PASSWORD).toBeUndefined();
    expect(() => validateEnv({ ...base(), SEED_ALLOW_PRODUCTION: 'maybe' })).toThrow(
      /SEED_ALLOW_PRODUCTION/,
    );
    expect(validateEnv({ ...base(), SEED_ALLOW_PRODUCTION: 'true' }).SEED_ALLOW_PRODUCTION)
      .toBe(true);
    expect(() => validateEnv({ ...base(), SEED_LOCATION_SLUG: 'Bad Slug' })).toThrow(
      /SEED_LOCATION_SLUG/,
    );
    expect(() => validateEnv({ ...base(), SEED_CONTACT_EMAIL: 'nope' })).toThrow(
      /SEED_CONTACT_EMAIL/,
    );
  });

  it('STRIPE_PUBLISHABLE_KEY: optional, pk_test_/pk_live_ shape only', () => {
    expect(validateEnv(base()).STRIPE_PUBLISHABLE_KEY).toBeUndefined();
    expect(
      validateEnv({ ...base(), STRIPE_PUBLISHABLE_KEY: '' })
        .STRIPE_PUBLISHABLE_KEY,
    ).toBeUndefined();
    expect(
      validateEnv({ ...base(), STRIPE_PUBLISHABLE_KEY: 'pk_test_abc123' })
        .STRIPE_PUBLISHABLE_KEY,
    ).toBe('pk_test_abc123');
    // A secret/restricted/webhook key pasted into the public slot is
    // rejected, so it can never be served to the browser by mistake.
    for (const bad of [
      'sk_test_abc123',
      'rk_live_abc123',
      'whsec_abc123',
      'pk_abc123',
      'not-a-key',
    ]) {
      expect(() =>
        validateEnv({ ...base(), STRIPE_PUBLISHABLE_KEY: bad }),
      ).toThrow(/STRIPE_PUBLISHABLE_KEY/);
    }
  });

  it('Stripe publishable/secret mode mismatch fails in every environment', () => {
    expect(() =>
      validateEnv({
        ...base(),
        STRIPE_PUBLISHABLE_KEY: 'pk_test_abc123',
        STRIPE_SECRET_KEY: 'sk_live_abc123',
      }),
    ).toThrow(/STRIPE_PUBLISHABLE_KEY/);
    expect(() =>
      validateEnv({
        ...base(),
        STRIPE_PUBLISHABLE_KEY: 'pk_live_abc123',
        STRIPE_SECRET_KEY: 'rk_test_abc123',
      }),
    ).toThrow(/same Stripe mode/);
    expect(
      validateEnv({
        ...base(),
        STRIPE_PUBLISHABLE_KEY: 'pk_test_abc123',
        STRIPE_SECRET_KEY: 'sk_test_abc123',
      }).STRIPE_PUBLISHABLE_KEY,
    ).toBe('pk_test_abc123');
  });

  it('production: partial Stripe trio fails fast, naming each missing var', () => {
    const prod = prodBase();
    // Publishable without secret: Stripe.js would initialise against
    // stub intents — refused in production.
    expect(() =>
      validateEnv({ ...prod, STRIPE_PUBLISHABLE_KEY: 'pk_live_abc123' }),
    ).toThrow(/STRIPE_SECRET_KEY/);
    // Round 36B: the operator text must not promise stub mode in
    // production — stub payments are hard-disabled there, so the
    // all-empty alternative is payments disabled, not stubbed.
    let stripeErr: Error | undefined;
    try {
      validateEnv({ ...prod, STRIPE_PUBLISHABLE_KEY: 'pk_live_abc123' });
    } catch (e) {
      stripeErr = e as Error;
    }
    expect(stripeErr?.message).toMatch(/payments disabled/);
    expect(stripeErr?.message).toMatch(
      /stub\/demo payments are hard-disabled in production/,
    );
    expect(stripeErr?.message).not.toMatch(/all empty for stub mode/);
    // Secret + webhook without publishable: browser checkout cannot
    // initialise Stripe.js — refused in production.
    expect(() =>
      validateEnv({
        ...prod,
        STRIPE_SECRET_KEY: 'sk_live_abc123',
        STRIPE_WEBHOOK_SECRET: 'whsec_abc123',
      }),
    ).toThrow(/STRIPE_PUBLISHABLE_KEY/);
    // Outside production a partial set still boots (demo/dev); the
    // public payload gates what the browser sees instead.
    expect(
      validateEnv({ ...base(), STRIPE_PUBLISHABLE_KEY: 'pk_test_abc123' })
        .NODE_ENV,
    ).toBe('development');
    expect(
      validateEnv({ ...base(), STRIPE_SECRET_KEY: 'sk_test_abc123' }).NODE_ENV,
    ).toBe('development');
  });

  // Round 34A: production URL hygiene matrix. Every violation fails
  // naming the variable; valid prod passes; dev defaults untouched.
  it('production: FRONTEND_URL is required, https and non-localhost', () => {
    const { FRONTEND_URL: _omit, ...noFrontend } = prodBase();
    expect(() => validateEnv(noFrontend)).toThrow(/FRONTEND_URL is required/);
    expect(() => validateEnv({ ...prodBase(), FRONTEND_URL: '' })).toThrow(
      /FRONTEND_URL is required/,
    );
    for (const bad of [
      'http://app.example.com',
      'http://localhost:3000',
      'https://localhost:3000',
      'https://127.0.0.1:3000',
      'https://[::1]:3000',
    ]) {
      expect(() => validateEnv({ ...prodBase(), FRONTEND_URL: bad })).toThrow(
        /FRONTEND_URL must be a public https/,
      );
    }
    expect(validateEnv(prodBase()).FRONTEND_URL).toBe('https://app.example.com');
  });

  it('production: CORS_ORIGINS rejects localhost/loopback and http origins', () => {
    // The dev default itself must not pass a production boot.
    const { CORS_ORIGINS: _omit, ...defaultCors } = prodBase();
    expect(() => validateEnv(defaultCors)).toThrow(/CORS_ORIGINS/);
    for (const bad of [
      'http://localhost:3000',
      'https://localhost:3000',
      'https://127.0.0.1:3000',
      'https://app.example.com,http://localhost:3000',
      'http://app.example.com',
      'https://app.example.com,http://admin.example.com',
    ]) {
      expect(() => validateEnv({ ...prodBase(), CORS_ORIGINS: bad })).toThrow(
        /CORS_ORIGINS|CORS origin/,
      );
    }
    expect(
      validateEnv({
        ...prodBase(),
        CORS_ORIGINS: 'https://app.example.com,https://admin.example.com',
      }).CORS_ORIGINS,
    ).toContain('admin.example.com');
  });

  it('EMAIL_* vars resolve into SMTP_* / MAIL_FROM and validate Gmail SMTP', () => {
    const parsed = validateEnv({
      ...base(),
      EMAIL_HOST: 'smtp.gmail.com',
      EMAIL_PORT: '587',
      EMAIL_SECURE: 'false',
      EMAIL_USER: 'kitchen@gmail.com',
      EMAIL_PASS: 'abcd efgh ijkl mnop',
      EMAIL_FROM: 'Ember & Oak <kitchen@gmail.com>',
    });
    expect(parsed.EMAIL_HOST).toBe('smtp.gmail.com');
    expect(parsed.SMTP_HOST).toBe('smtp.gmail.com');
    expect(parsed.SMTP_USER).toBe('kitchen@gmail.com');
    expect(parsed.MAIL_FROM).toBe('Ember & Oak <kitchen@gmail.com>');
  });

  it('production: optional public bases reject http/localhost when set', () => {
    for (const key of ['API_PUBLIC_URL', 'PUBLIC_WEB_URL', 'APP_URL'] as const) {
      expect(() =>
        validateEnv({ ...prodBase(), [key]: 'http://localhost:3000' }),
      ).toThrow(new RegExp(key));
      expect(
        validateEnv({ ...prodBase(), [key]: 'https://www.example.com' })[key],
      ).toBe('https://www.example.com');
    }
  });

  it('dev/test defaults are unaffected by the production URL rules', () => {
    const dev = validateEnv(base());
    expect(dev.FRONTEND_URL).toBeUndefined();
    expect(dev.CORS_ORIGINS).toBe('http://localhost:3000');
    expect(
      validateEnv({
        ...base(),
        NODE_ENV: 'test',
        FRONTEND_URL: 'http://localhost:3000',
        STORAGE_DRIVER: 'cloudinary',
        CLOUDINARY_CLOUD_NAME: 'ember-oak-test',
        CLOUDINARY_API_KEY: '123456',
        CLOUDINARY_API_SECRET: 'secret',
      }).NODE_ENV,
    ).toBe('test');
  });

  it('unknown env vars are ignored, not rejected', () => {
    expect(
      validateEnv({ ...base(), SOME_UNRELATED_VAR: 'x', POSTGRES_PORT: '5432' }).NODE_ENV,
    ).toBe('development');
  });
});
