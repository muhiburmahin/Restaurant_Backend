import {
  generateOpaqueToken,
  hashToken,
  tokenMatches,
} from './token.util';
import {
  hashPassword,
  passwordPolicyErrors,
  verifyPassword,
} from './password.util';
import { validateEnv } from '../../config/env.schema';
import { PERMISSIONS, ROLE_PERMISSIONS } from './permissions';

describe('opaque tokens', () => {
  it('generates unique high-entropy tokens', () => {
    const a = generateOpaqueToken();
    const b = generateOpaqueToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
  });
  it('stores only a hash and matches constant-time', () => {
    const token = generateOpaqueToken();
    const hash = hashToken(token);
    expect(hash).not.toContain(token);
    expect(hash).toHaveLength(64);
    expect(tokenMatches(token, hash)).toBe(true);
    expect(tokenMatches(generateOpaqueToken(), hash)).toBe(false);
  });
});

describe('passwords (Argon2id)', () => {
  it('hashes and verifies', async () => {
    const hash = await hashPassword('correct horse 9');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(verifyPassword(hash, 'correct horse 9')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'wrong horse 9')).resolves.toBe(false);
  });
  it('gives exact policy messages', () => {
    expect(passwordPolicyErrors('short1')).toContain(
      'password must be at least 8 characters',
    );
    expect(passwordPolicyErrors('onlyletters')).toContain(
      'password must contain a number',
    );
    expect(passwordPolicyErrors('goodpass1')).toEqual([]);
  });
});

describe('env validation', () => {
  const base = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    JWT_ACCESS_SECRET: 'x'.repeat(40),
  };
  it('accepts a minimal valid env with defaults', () => {
    const env = validateEnv(base);
    expect(env.PORT).toBe(4000);
    expect(env.STORAGE_DRIVER).toBe('local');
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
  });
  it('fails fast naming every invalid field', () => {
    expect(() =>
      validateEnv({ DATABASE_URL: 'mysql://nope', JWT_ACCESS_SECRET: 'short' }),
    ).toThrow(/DATABASE_URL[\s\S]*JWT_ACCESS_SECRET/);
  });
  it('treats empty optional integration keys as unset (stub mode)', () => {
    const env = validateEnv({ ...base, STRIPE_SECRET_KEY: '', SMTP_HOST: '' });
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.SMTP_HOST).toBeUndefined();
  });
});

describe('RBAC catalogue', () => {
  it('owner has everything, admin lacks only danger zone, customer none', () => {
    expect(ROLE_PERMISSIONS.OWNER).toHaveLength(PERMISSIONS.length);
    expect(ROLE_PERMISSIONS.ADMIN).not.toContain('danger_zone.manage');
    expect(ROLE_PERMISSIONS.ADMIN).toHaveLength(PERMISSIONS.length - 1);
    expect(ROLE_PERMISSIONS.CUSTOMER).toEqual([]);
  });
  it('host/kitchen are deny-by-default scoped', () => {
    expect(ROLE_PERMISSIONS.HOST).toContain('reservations.read');
    expect(ROLE_PERMISSIONS.HOST).not.toContain('settings.manage');
    expect(ROLE_PERMISSIONS.HOST).not.toContain('reports.export');
    expect(ROLE_PERMISSIONS.KITCHEN).toContain('orders.update');
    expect(ROLE_PERMISSIONS.KITCHEN).not.toContain('payments.read');
  });
  it('every granted permission exists in the catalogue', () => {
    const all = new Set<string>(PERMISSIONS);
    for (const granted of Object.values(ROLE_PERMISSIONS)) {
      for (const p of granted) expect(all.has(p)).toBe(true);
    }
  });
});
