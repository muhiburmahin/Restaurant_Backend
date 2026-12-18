import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Optional-auth for public order routes.
 *
 * The global AuthGuard skips @Public() routes entirely, so request.user
 * is never populated on the guest quote/checkout endpoints. Loyalty
 * redemption nevertheless requires an authenticated account owner, so
 * the orders module verifies the Bearer access token itself.
 *
 * Signature + expiry alone are NOT enough (round-4 fix): a token minted
 * before a password change, or belonging to a since-suspended /
 * deactivated / deleted account, must not spend loyalty points just
 * because AuthGuard never ran on this route. resolveOptionalAuthUserId
 * therefore mirrors AuthGuard's account checks — pwdAt stamp equality,
 * suspension, deactivation, invited-not-accepted, deletion —
 * against a fresh user lookup.
 * Anything that fails resolves to null (treated as a guest, never as
 * the claimed userId), so guest checkout keeps working with a stale
 * token in the header; only points redemption then refuses.
 */
export interface AccessTokenClaims {
  userId: string;
  /** Millisecond passwordChangedAt stamp at issuance, when present. */
  pwdAt?: number;
}

/** Account state the optional-auth checks need (fresh from the DB). */
export interface OptionalAuthAccount {
  status: string;
  suspendedAt: Date | null;
  deletedAt: Date | null;
  passwordChangedAt: Date | null;
}

export function verifyAccessTokenClaims(
  authorization: string | undefined,
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): AccessTokenClaims | null {
  if (!authorization || !secret) return null;
  const token = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : null;
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];
  let header: { alg?: unknown };
  let payload: { sub?: unknown; type?: unknown; exp?: unknown; pwdAt?: unknown };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (header.alg !== 'HS256') return null;
  const expected = createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(signatureB64, 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  if (payload.type !== 'access' || typeof payload.sub !== 'string' || !payload.sub) {
    return null;
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSeconds) return null;
  return {
    userId: payload.sub,
    pwdAt: typeof payload.pwdAt === 'number' ? payload.pwdAt : undefined,
  };
}

/**
 * Signature/expiry-only subject extraction. Prefer
 * resolveOptionalAuthUserId wherever the identity can spend anything;
 * this stays for callers/tests that only need the claimed subject of a
 * well-formed, unexpired token.
 */
export function verifyAccessTokenUserId(
  authorization: string | undefined,
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): string | null {
  return verifyAccessTokenClaims(authorization, secret, nowSeconds)?.userId ?? null;
}

/**
 * Full optional-auth resolution: verified token + live account checks
 * (same rules as AuthGuard). Returns the user id only when the token
 * is current for an active account; otherwise null (guest).
 */
export async function resolveOptionalAuthUserId(
  authorization: string | undefined,
  secret: string | undefined,
  findAccount: (userId: string) => Promise<OptionalAuthAccount | null>,
): Promise<string | null> {
  const claims = verifyAccessTokenClaims(authorization, secret);
  if (!claims) return null;
  const account = await findAccount(claims.userId);
  if (!account || account.deletedAt) return null;
  // Pre-password-change tokens are dead, exactly as in AuthGuard:
  // exact millisecond pwdAt comparison, and legacy tokens without
  // pwdAt are rejected when a stamp exists.
  if (account.passwordChangedAt && claims.pwdAt !== account.passwordChangedAt.getTime()) {
    return null;
  }
  // Round 18A: INVITED too (AuthGuard round 17B) — a not-yet-accepted
  // staff account must not spend loyalty points / link reviews via a
  // token obtained before acceptance.
  if (
    account.status === 'SUSPENDED' || account.status === 'DEACTIVATED'
    || account.status === 'INVITED' || account.suspendedAt
  ) {
    return null;
  }
  return claims.userId;
}
