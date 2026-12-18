import * as argon2 from 'argon2';

/** Argon2id password hashing (OWASP-recommended parameters for interactive login). */
const OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
};

/**
 * Round 17B: passwords are NFC-normalized before hashing. The same
 * password typed on different devices/keyboards can arrive in different
 * unicode normalization forms (é as one code point vs e + combining
 * acute); byte-exact hashing made the correct password fail on the
 * other device. Normalization is not a policy weakening: distinct
 * passwords stay distinct unless they are canonically equivalent.
 */
export function normalizePassword(password: string): string {
  return password.normalize('NFC');
}

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(normalizePassword(password), OPTIONS);
}

// Pre-warmed at module load: lazily creating it on the first unknown-email
// login would make that one request pay hash+verify (a timing tell).
let dummyHash: Promise<string> | null = hashPassword(
  'dummy-password-for-timing-equalisation',
);
/**
 * Verify against a dummy Argon2id hash so unknown-email logins cost the
 * same as wrong-password logins (no timing enumeration).
 */
export async function verifyDummyPassword(password: string): Promise<false> {
  dummyHash ??= hashPassword('dummy-password-for-timing-equalisation');
  await verifyPassword(await dummyHash, password);
  return false;
}

export async function verifyPassword(
  hash: string,
  password: string,
): Promise<boolean> {
  try {
    const normalized = normalizePassword(password);
    if (await argon2.verify(hash, normalized)) return true;
    // Legacy hashes (pre-round-17B) were of the raw, unnormalized
    // password; accept that exact form too so nobody is locked out.
    // Only attempted when the forms actually differ.
    if (normalized !== password) return await argon2.verify(hash, password);
    return false;
  } catch {
    return false;
  }
}

/** Exact, field-level password policy messages (never vague). */
export function passwordPolicyErrors(rawPassword: string): string[] {
  const password = normalizePassword(rawPassword);
  const errors: string[] = [];
  if (password.length < 8) errors.push('password must be at least 8 characters');
  if (password.length > 128) errors.push('password must be at most 128 characters');
  if (!/[a-zA-Z]/.test(password)) errors.push('password must contain a letter');
  if (!/[0-9]/.test(password)) errors.push('password must contain a number');
  return errors;
}
