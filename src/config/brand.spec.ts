/**
 * Round-7 reusable-template brand config: defaults must reproduce the
 * Ember & Oak demo exactly; overrides rebrand without code edits;
 * invalid values fall back (env.schema rejects them at boot).
 */
import {
  anonymizedEmail, applyBrand, codePrefix, codeRef, noEmailPlaceholder,
  restaurantCurrency, restaurantDomain, restaurantLocale, restaurantName,
  restaurantTimezone,
} from './brand';
import { validateEnv } from './env.schema';
import { formatCents } from '../common/utils/money.util';
import { renderTemplate } from '../modules/notifications/notifications.service';
import { codeBucketKey } from '../modules/reservations/code-attempt-limiter';
import { formatReservationCode } from '../modules/reservations/reservation-engine';
import { neutralizeSample, resolveSeedIdentity } from '../../prisma/seed';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
};

describe('brand defaults (Ember & Oak demo, unchanged)', () => {
  it('resolves historical defaults with empty env', () => {
    expect(restaurantName({})).toBe('Ember & Oak');
    expect(codePrefix({})).toBe('EO');
    expect(codeRef('RES', {})).toBe('EO-RES');
    expect(restaurantTimezone({})).toBe('America/New_York');
    expect(restaurantCurrency({})).toBe('USD');
    expect(restaurantLocale({})).toBe('en-US');
    expect(restaurantDomain({})).toBe('emberandoak.com');
    expect(anonymizedEmail('deleted-1', {})).toBe(
      'deleted-1@anonymized.emberandoak.local',
    );
    expect(noEmailPlaceholder('guest-1', {})).toBe(
      'guest-1@no-email.emberandoak.local',
    );
    expect(formatCents(1234, 'USD', 'en-US')).toBe('$12.34');
    expect(formatCents(-250, 'USD', 'en-US')).toBe('$-2.50');
  });

  it('env schema derives historical seed/mail/stripe defaults', () => {
    const env = validateEnv({ ...BASE_ENV });
    expect(env.RESTAURANT_NAME).toBe('Ember & Oak');
    expect(env.SEED_OWNER_EMAIL).toBe('owner@emberandoak.com');
    expect(env.SEED_OWNER_NAME).toBe('Ember & Oak Owner');
    expect(env.SEED_DEMO_CUSTOMER_EMAIL).toBe('demo@emberandoak.com');
    expect(env.MAIL_FROM).toBe('Ember & Oak <no-reply@emberandoak.com>');
    expect(env.STRIPE_CURRENCY).toBe('usd');
  });

  it('seed identity defaults match the historical seed', () => {
    const id = resolveSeedIdentity({});
    expect(id).toMatchObject({
      name: 'Ember & Oak', timezone: 'America/New_York', currency: 'USD',
      ownerEmail: 'owner@emberandoak.com', locationSlug: 'ember-and-oak-nyc',
      employeeCodePrefix: 'EO',
    });
  });
});

describe('brand overrides (new client, no code edits)', () => {
  const env = {
    RESTAURANT_NAME: 'The Corner Bistro',
    RESTAURANT_CODE_PREFIX: 'cb',
    RESTAURANT_TIMEZONE: 'Europe/London',
    RESTAURANT_CURRENCY: 'gbp',
    RESTAURANT_LOCALE: 'en-GB',
    RESTAURANT_DOMAIN: 'cornerbistro.example.co.uk',
  };

  it('resolves overridden brand values', () => {
    expect(restaurantName(env)).toBe('The Corner Bistro');
    expect(codeRef('ORD', env)).toBe('CB-ORD');
    expect(restaurantTimezone(env)).toBe('Europe/London');
    expect(restaurantCurrency(env)).toBe('GBP');
    expect(anonymizedEmail('deleted-1', env)).toBe(
      'deleted-1@anonymized.cornerbistro.example.co.local',
    );
    expect(applyBrand('Welcome to {restaurantName}', env)).toBe(
      'Welcome to The Corner Bistro',
    );
    expect(formatCents(1234, 'GBP', 'en-GB')).toBe('£12.34');
  });

  it('env schema derives seed/mail/stripe values from brand env', () => {
    const parsed = validateEnv({ ...BASE_ENV, ...env });
    expect(parsed.SEED_OWNER_EMAIL).toBe('owner@cornerbistro.example.co.uk');
    expect(parsed.SEED_OWNER_NAME).toBe('The Corner Bistro Owner');
    expect(parsed.MAIL_FROM).toBe(
      'The Corner Bistro <no-reply@cornerbistro.example.co.uk>',
    );
    expect(parsed.STRIPE_CURRENCY).toBe('gbp');
    // Explicit values always win over derivation.
    const explicit = validateEnv({
      ...BASE_ENV, ...env, SEED_OWNER_EMAIL: 'boss@other.example.com',
      MAIL_FROM: 'Bistro <hi@other.example.com>', STRIPE_CURRENCY: 'eur',
    });
    expect(explicit.SEED_OWNER_EMAIL).toBe('boss@other.example.com');
    expect(explicit.MAIL_FROM).toBe('Bistro <hi@other.example.com>');
    expect(explicit.STRIPE_CURRENCY).toBe('eur');
  });

  it('seed identity follows brand env (slug derived from name)', () => {
    const id = resolveSeedIdentity({ ...env, SEED_OWNER_EMAIL: 'boss@x.example.com' });
    expect(id).toMatchObject({
      name: 'The Corner Bistro', timezone: 'Europe/London', currency: 'GBP',
      ownerEmail: 'boss@x.example.com', locationSlug: 'the-corner-bistro',
      contactEmail: 'hello@cornerbistro.example.co.uk',
      employeeCodePrefix: 'CB',
    });
  });

  it('rebrand without domain derives placeholder, never emberandoak.com (round 15)', () => {
    const bf = {
      RESTAURANT_NAME: 'Blue Fork Bistro',
      RESTAURANT_CODE_PREFIX: 'BF',
      RESTAURANT_TIMEZONE: 'Europe/London',
      RESTAURANT_CURRENCY: 'GBP',
    };
    expect(restaurantDomain(bf)).toBe('blueforkbistro.example.com');
    const parsed = validateEnv({ ...BASE_ENV, ...bf });
    expect(parsed.RESTAURANT_DOMAIN).toBe('blueforkbistro.example.com');
    expect(parsed.SEED_OWNER_EMAIL).toBe('owner@blueforkbistro.example.com');
    expect(parsed.MAIL_FROM).toBe(
      'Blue Fork Bistro <no-reply@blueforkbistro.example.com>',
    );
    expect(parsed.STRIPE_CURRENCY).toBe('gbp');
    const id = resolveSeedIdentity(bf);
    expect(id).toMatchObject({
      name: 'Blue Fork Bistro', city: 'London', country: 'GB',
      contactEmail: 'hello@blueforkbistro.example.com',
      locationSlug: 'blue-fork-bistro', employeeCodePrefix: 'BF',
      isDefaultBrand: false,
    });
    // Sample catalogue neutralised: no Ember/Oak/$ in seeded strings.
    const sample = neutralizeSample(
      [{ slug: 'ember-steak', name: 'Ember Steak', room: 'Oak Room', faq: '$25 deposit' }],
      id,
    );
    expect(JSON.stringify(sample)).not.toMatch(/ember|oak|\$/i);
    expect(sample[0]).toMatchObject({ slug: 'signature-steak', room: 'Garden Room' });
    // Default brand sample data is untouched.
    const demo = resolveSeedIdentity({});
    expect(neutralizeSample('Ember Steak $25', demo)).toBe('Ember Steak $25');
  });

  it('rejects invalid brand env at boot validation', () => {
    expect(() => validateEnv({ ...BASE_ENV, RESTAURANT_CODE_PREFIX: 'E!' }))
      .toThrow(/RESTAURANT_CODE_PREFIX/);
    expect(() => validateEnv({ ...BASE_ENV, RESTAURANT_TIMEZONE: 'Mars/Olympus' }))
      .toThrow(/RESTAURANT_TIMEZONE/);
    expect(() => validateEnv({ ...BASE_ENV, RESTAURANT_CURRENCY: 'DOLLARS' }))
      .toThrow(/RESTAURANT_CURRENCY/);
    expect(() => validateEnv({ ...BASE_ENV, RESTAURANT_DOMAIN: 'https://x.com' }))
      .toThrow(/RESTAURANT_DOMAIN/);
  });

  it('pure helpers fall back instead of throwing on invalid values', () => {
    expect(codePrefix({ RESTAURANT_CODE_PREFIX: '!!!' })).toBe('EO');
    expect(restaurantTimezone({ RESTAURANT_TIMEZONE: 'Nope/Zone' }))
      .toBe('America/New_York');
    expect(restaurantCurrency({ RESTAURANT_CURRENCY: 'US' })).toBe('USD');
  });
});

describe('code prefix change does not break existing codes', () => {
  it('attempt limiter buckets legacy and new prefixes alike', () => {
    expect(codeBucketKey('EO-RES-1042-K7QX')).toBe('EO-RES-1042');
    expect(codeBucketKey('CB-RES-1042-K7QX')).toBe('CB-RES-1042');
    expect(codeBucketKey('CB-ORD-1000-AAAAAA')).toBe('CB-ORD-1000');
  });

  it('reservation code format uses configured prefix, EO by default', () => {
    const prev = process.env.RESTAURANT_CODE_PREFIX;
    try {
      delete process.env.RESTAURANT_CODE_PREFIX;
      expect(formatReservationCode(1042, 'K7QX')).toBe('EO-RES-1042-K7QX');
      process.env.RESTAURANT_CODE_PREFIX = 'CB';
      expect(formatReservationCode(1042, 'K7QX')).toBe('CB-RES-1042-K7QX');
    } finally {
      if (prev === undefined) delete process.env.RESTAURANT_CODE_PREFIX;
      else process.env.RESTAURANT_CODE_PREFIX = prev;
    }
  });

  it('notification templates render brand placeholder', () => {
    expect(renderTemplate('Your {restaurantName} order {code}', { code: 'X1' }))
      .toBe('Your Ember & Oak order X1');
    expect(renderTemplate('{restaurantName}', { restaurantName: 'Override' }))
      .toBe('Override');
  });
});
