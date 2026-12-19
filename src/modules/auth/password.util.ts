import * as argon2 from 'argon2';

/** Argon2id password hashing (OWASP-recommended parameters for interactive login). */
const OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
};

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
