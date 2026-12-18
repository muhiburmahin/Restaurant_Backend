/**
 * Reservation create account linking (round-4 S1): the verified Bearer
 * token is the only public-path link; a client-supplied userId is
 * ignored (mismatch or not). Admin create keeps the phone-matched
 * customer claim.
 */
import { createHmac } from 'crypto';
import { reservationLinkCandidate } from './reservations.service';
import { verifyAccessTokenUserId } from '../orders/optional-auth';

function accessToken(sub: string, secret: string, expOffsetSeconds = 3600): string {
  const b64 = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const payload = b64({
    sub,
    type: 'access',
    exp: Math.floor(Date.now() / 1000) + expOffsetSeconds,
  });
  const signature = createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

describe('reservationLinkCandidate', () => {
  it('signed-in guest links to the token account, ignoring a mismatched dto.userId', () => {
    expect(
      reservationLinkCandidate({
        admin: false,
        dtoUserId: 'user-b',
        authUserId: 'user-a',
      }),
    ).toEqual({ kind: 'account', userId: 'user-a' });
  });

  it('guest without a token links nothing, even with a dto.userId claim', () => {
    expect(
      reservationLinkCandidate({
        admin: false,
        dtoUserId: 'user-b',
        authUserId: null,
      }),
    ).toEqual({ kind: 'guest' });
  });

  it('admin create may claim a customer by dto.userId (phone-matched in create)', () => {
    expect(
      reservationLinkCandidate({
        admin: true,
        dtoUserId: 'user-b',
        authUserId: null,
      }),
    ).toEqual({ kind: 'admin-claim', userId: 'user-b' });
    expect(
      reservationLinkCandidate({ admin: true, authUserId: 'staff-1' }),
    ).toEqual({ kind: 'guest' });
  });

  it('optional-auth verification: valid token yields its user, forged/expired yield guest', () => {
    const secret = 's'.repeat(40);
    expect(
      verifyAccessTokenUserId(`Bearer ${accessToken('user-a', secret)}`, secret),
    ).toBe('user-a');
    expect(
      verifyAccessTokenUserId(
        `Bearer ${accessToken('user-a', 'wrong-secret')}`,
        secret,
      ),
    ).toBeNull();
    expect(
      verifyAccessTokenUserId(
        `Bearer ${accessToken('user-a', secret, -60)}`,
        secret,
      ),
    ).toBeNull();
    expect(verifyAccessTokenUserId(undefined, secret)).toBeNull();
  });
});
