/**
 * Round 34C: lockout count was not reset when the lock expired, so
 * one wrong attempt after expiry re-locked immediately (count was
 * still at the threshold) — and an attacker could keep the owner
 * locked out forever with one guess per 15-minute window. Nothing
 * documented that strictness as intended. Fix: the first failure
 * after expiry atomically resets to count 1 / lockedUntil null
 * (fresh window), preserving no-increment-while-locked and the
 * lock being revealed only after a correct password (login flow,
 * covered by round3/round17 specs — recordFailedAttempt itself
 * returns nothing user-visible).
 *
 * The fake Prisma below implements the conditional-update semantics
 * the fix relies on (single-statement WHERE matching, comparison
 * filters never matching null) against one mutable row, so the
 * state assertions exercise the same transitions Postgres would.
 */
import { AuthSession } from './auth-session';

interface Row {
  failedLoginCount: number;
  lockedUntil: Date | null;
}

type Where = Record<string, unknown>;

function matches(where: Where, row: Row): boolean {
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'id') continue; // single-row fake
    if (key === 'OR') {
      const branches = condition as Where[];
      if (!branches.some((branch) => matches(branch, row))) return false;
      continue;
    }
    const value = row[key as keyof Row];
    if (condition === null) {
      if (value !== null) return false;
      continue;
    }
    const filter = condition as { lte?: Date; gte?: number };
    if (filter.lte !== undefined) {
      // SQL: NULL <= x is not true — comparison filters skip nulls.
      if (!(value instanceof Date) || value.getTime() > filter.lte.getTime()) {
        return false;
      }
    }
    if (filter.gte !== undefined) {
      if (typeof value !== 'number' || value < filter.gte) return false;
    }
  }
  return true;
}

function makeSession(initial: Row) {
  const row: Row = { ...initial };
  const updateMany = jest.fn(
    async (args: { where: Where; data: Record<string, unknown> }) => {
      if (!matches(args.where, row)) return { count: 0 };
      const count = args.data.failedLoginCount;
      if (typeof count === 'number') row.failedLoginCount = count;
      else if (count && typeof count === 'object') {
        row.failedLoginCount += (count as { increment: number }).increment;
      }
      if ('lockedUntil' in args.data) {
        row.lockedUntil = args.data.lockedUntil as Date | null;
      }
      return { count: 1 };
    },
  );
  const findUnique = jest.fn(async () => ({ ...row }));
  const prisma = {
    user: {
      updateMany,
      findUnique,
      // The fix must not fall back to an unconditional by-id update.
      update: jest.fn(async () => {
        throw new Error('unconditional user.update must not be used');
      }),
    },
  };
  const session = new AuthSession(
    prisma as never,
    {} as never,
    {} as never,
  );
  return { session, row, updateMany, findUnique };
}

const NOW = new Date('2026-12-18T12:00:00.000Z');
const LOCK_MS = 15 * 60_000;

describe('round34C: lockout expiry resets the failed count', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('first wrong attempt after expiry is count 1, not an instant re-lock', async () => {
    const { session, row, updateMany, findUnique } = makeSession({
      failedLoginCount: 5,
      lockedUntil: new Date(NOW.getTime() - 1),
    });
    await expect(session.recordFailedAttempt('user-1')).resolves.toBe(1);
    expect(row).toEqual({ failedLoginCount: 1, lockedUntil: null });
    // One atomic conditional reset, no read-modify-write.
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', lockedUntil: { lte: NOW } },
      data: { failedLoginCount: 1, lockedUntil: null },
    });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('expiry boundary: lockedUntil == now is expired, now+1ms is still locked', async () => {
    const atBoundary = makeSession({
      failedLoginCount: 5,
      lockedUntil: new Date(NOW.getTime()),
    });
    await expect(
      atBoundary.session.recordFailedAttempt('user-1'),
    ).resolves.toBe(1);
    expect(atBoundary.row).toEqual({
      failedLoginCount: 1,
      lockedUntil: null,
    });

    const stillLockedUntil = new Date(NOW.getTime() + 1);
    const stillLocked = makeSession({
      failedLoginCount: 5,
      lockedUntil: stillLockedUntil,
    });
    await expect(
      stillLocked.session.recordFailedAttempt('user-1'),
    ).resolves.toBe(5);
    expect(stillLocked.row.failedLoginCount).toBe(5);
    expect(stillLocked.row.lockedUntil).toEqual(stillLockedUntil);
  });

  it('fresh window after expiry: re-locks only at the 5th new failure', async () => {
    const { session, row } = makeSession({
      failedLoginCount: 5,
      lockedUntil: new Date(NOW.getTime() - LOCK_MS),
    });
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expect(session.recordFailedAttempt('user-1')).resolves.toBe(
        attempt,
      );
      expect(row.lockedUntil).toBeNull();
    }
    await expect(session.recordFailedAttempt('user-1')).resolves.toBe(5);
    expect(row.failedLoginCount).toBe(5);
    expect(row.lockedUntil).toEqual(new Date(NOW.getTime() + LOCK_MS));
  });

  it('a served sub-threshold lock also clears the slate', async () => {
    const { session, row } = makeSession({
      failedLoginCount: 3,
      lockedUntil: new Date(NOW.getTime() - 1),
    });
    await expect(session.recordFailedAttempt('user-1')).resolves.toBe(1);
    expect(row).toEqual({ failedLoginCount: 1, lockedUntil: null });
  });

  it('while locked: no increment, no lock extension (threshold or not)', async () => {
    for (const failedLoginCount of [5, 3]) {
      const lockedUntil = new Date(NOW.getTime() + 10 * 60_000);
      const { session, row } = makeSession({
        failedLoginCount,
        lockedUntil,
      });
      await expect(session.recordFailedAttempt('user-1')).resolves.toBe(
        failedLoginCount,
      );
      expect(row.failedLoginCount).toBe(failedLoginCount);
      expect(row.lockedUntil).toEqual(lockedUntil);
    }
  });

  it('unlocked path unchanged: increments, locks at the threshold', async () => {
    const below = makeSession({ failedLoginCount: 0, lockedUntil: null });
    await expect(below.session.recordFailedAttempt('user-1')).resolves.toBe(1);
    expect(below.row).toEqual({ failedLoginCount: 1, lockedUntil: null });

    const atThreshold = makeSession({
      failedLoginCount: 4,
      lockedUntil: null,
    });
    await expect(
      atThreshold.session.recordFailedAttempt('user-1'),
    ).resolves.toBe(5);
    expect(atThreshold.row.lockedUntil).toEqual(
      new Date(NOW.getTime() + LOCK_MS),
    );
    // Lock is set conditionally (cannot clobber a concurrent reset
    // or extend a lock a concurrent failure already set).
    expect(atThreshold.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: 'user-1',
        failedLoginCount: { gte: 5 },
        OR: [{ lockedUntil: null }, { lockedUntil: { lte: NOW } }],
      },
      data: { lockedUntil: new Date(NOW.getTime() + LOCK_MS) },
    });
  });

  it('concurrent failures after expiry count once each and re-lock at 5', async () => {
    const { session, row } = makeSession({
      failedLoginCount: 5,
      lockedUntil: new Date(NOW.getTime() - 1),
    });
    // Exactly one wins the atomic reset; the rest increment the
    // fresh count. None is lost, none double-counts the stale 5.
    await Promise.all(
      Array.from({ length: 5 }, () => session.recordFailedAttempt('user-1')),
    );
    expect(row.failedLoginCount).toBe(5);
    expect(row.lockedUntil).toEqual(new Date(NOW.getTime() + LOCK_MS));
  });
});
