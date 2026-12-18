import { AuthGuard } from '../../common/guards/auth.guard';
import { windowsOverlap } from '../reservations/reservation-engine';
import { isValidTierLadder } from '../loyalty/loyalty.service';

/**
 * Round-14 mutation review survivors, now pinned:
 *  - M04: disabling AuthGuard's `payload.type !== 'access'` check
 *    survived all 901 tests (a refresh/other token type signed with
 *    the access secret would have been accepted as an access token).
 *  - M08: windowsOverlap half-open `<` -> `<=` survived all 901
 *    tests (back-to-back reservations on one table would conflict).
 *  - M15: isValidTierLadder strict-increase `>` -> `>=` survived
 *    all 901 tests (equal REGULAR/VIP thresholds would be accepted).
 */

describe('round14 mutation: AuthGuard rejects non-access token types', () => {
  function harness(payload: Record<string, unknown>) {
    const request: { headers: Record<string, string>; user?: unknown } = {
      headers: { authorization: 'Bearer token' },
    };
    const guard = new AuthGuard(
      { getAllAndOverride: () => undefined } as never,
      { verifyAsync: async () => payload } as never,
      { get: () => 'secret' } as never,
      {
        user: {
          findFirst: async () => ({
            id: 'u1',
            email: 'u@example.com',
            firstName: 'U',
            lastName: 'Ser',
            role: 'CUSTOMER',
            status: 'ACTIVE',
            suspendedAt: null,
            passwordChangedAt: null,
            userRoles: [],
          }),
        },
      } as never,
    );
    const ctx = {
      getHandler: () => function handler() {},
      getClass: () => class Ctrl {},
      switchToHttp: () => ({ getRequest: () => request }),
    } as never;
    return { guard, ctx, request };
  }
  const base = {
    sub: 'u1',
    email: 'u@example.com',
    role: 'CUSTOMER',
    iat: 1,
    exp: 9999999999,
  };

  it('accepts a genuine access token (control)', async () => {
    const { guard, ctx } = harness({ ...base, type: 'access' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it.each(['refresh', 'password-reset', 'email-verify', '', undefined])(
    'rejects token type %p even with a valid user',
    async (type) => {
      const { guard, ctx, request } = harness({ ...base, type });
      await expect(guard.canActivate(ctx)).rejects.toThrow(
        /Access token is invalid/,
      );
      expect(request.user).toBeUndefined();
    },
  );

  it('rejects an access token with no subject', async () => {
    const { guard, ctx } = harness({ ...base, type: 'access', sub: '' });
    await expect(guard.canActivate(ctx)).rejects.toThrow(
      /Access token is invalid/,
    );
  });
});

describe('round14 mutation: windowsOverlap is half-open [start, end)', () => {
  const t = (h: number, m = 0) => new Date(Date.UTC(2026, 0, 1, h, m));

  it('back-to-back windows touching at an endpoint do not overlap', () => {
    expect(windowsOverlap(t(18), t(20), t(20), t(22))).toBe(false);
    expect(windowsOverlap(t(20), t(22), t(18), t(20))).toBe(false);
  });

  it('genuinely overlapping / contained windows do overlap (control)', () => {
    expect(windowsOverlap(t(18), t(20), t(19, 59), t(22))).toBe(true);
    expect(windowsOverlap(t(18), t(22), t(19), t(20))).toBe(true);
    expect(windowsOverlap(t(18), t(20), t(18), t(20))).toBe(true);
  });

  it('disjoint windows do not overlap', () => {
    expect(windowsOverlap(t(18), t(19), t(20), t(21))).toBe(false);
  });
});

describe('round14 mutation: loyalty tier thresholds strictly increase', () => {
  it('accepts a strictly increasing ladder (control)', () => {
    expect(
      isValidTierLadder([
        { name: 'MEMBER', minLifetimePoints: 0 },
        { name: 'REGULAR', minLifetimePoints: 1000 },
        { name: 'VIP', minLifetimePoints: 5000 },
      ]),
    ).toBe(true);
  });

  it('rejects equal REGULAR and VIP thresholds', () => {
    expect(
      isValidTierLadder([
        { name: 'MEMBER', minLifetimePoints: 0 },
        { name: 'REGULAR', minLifetimePoints: 1000 },
        { name: 'VIP', minLifetimePoints: 1000 },
      ]),
    ).toBe(false);
  });

  it('rejects equal thresholds in a partial ladder, in any array order', () => {
    expect(
      isValidTierLadder([
        { name: 'VIP', minLifetimePoints: 1000 },
        { name: 'REGULAR', minLifetimePoints: 1000 },
      ]),
    ).toBe(false);
  });
});
