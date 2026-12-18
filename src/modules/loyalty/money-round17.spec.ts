/**
 * Round 17D money adversarial regressions (loyalty):
 *  - the birthday job scanned an unordered take:5000 window, so past
 *    5,000 members with birthdays the same profiles were rescanned
 *    every run and later members never received the reward;
 *  - pointsToNextReward read 0 at a zero balance (0 % block === 0),
 *    telling a member with nothing that no points are needed.
 */
import { LoyaltyService } from './loyalty.service';

type Rec = Record<string, unknown>;

describe('round17 loyalty account summary', () => {
  it('zero balance needs a full block to the next reward', async () => {
    const prisma: Rec = {
      loyaltyAccount: {
        findUnique: jest.fn(async () => ({
          id: 'a1', userId: 'u1', pointsBalance: 0,
          lifetimePoints: 100, tier: 'MEMBER',
        })),
      },
      siteSetting: { findUnique: jest.fn(async () => null) },
    };
    const service = new LoyaltyService(prisma as never);
    const out = await service.myAccount('u1');
    expect(out.redeemableValueCents).toBe(0);
    expect(out.pointsToNextReward).toBe(500);
  });
});

describe('round17 birthday rewards reach every member', () => {
  it('paginates past 5,000 birthday profiles instead of rescanning one window', async () => {
    const total = 5001;
    const profiles = Array.from({ length: total }, (_, i) => ({
      id: `prof${String(i).padStart(6, '0')}`,
      userId: `u${i}`,
      birthday: new Date(Date.UTC(1990, 5, 15)),
    }));
    // Round 37C: month/day filtered raw query, cursor by id.
    const queryRaw = jest.fn(async (...args: unknown[]) => {
      const cursorId = typeof args[4] === 'string' ? args[4] : '';
      const start = cursorId
        ? profiles.findIndex((p) => p.id === cursorId) + 1
        : 0;
      return profiles.slice(start, start + 1000);
    });
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      loyaltyTransaction: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
      },
      loyaltyAccount: {
        findUniqueOrThrow: jest.fn(async () => ({
          pointsBalance: 0, lifetimePoints: 0,
        })),
        update: jest.fn(async () => ({})),
      },
    };
    const prisma: Rec = {
      $queryRaw: queryRaw,
      loyaltyAccount: {
        findUnique: jest.fn(async (arg: Rec) => ({
          id: `acct-${(arg.where as Rec).userId as string}`,
          userId: (arg.where as Rec).userId,
          pointsBalance: 0, lifetimePoints: 0, tier: 'MEMBER',
        })),
      },
      siteSetting: { findUnique: jest.fn(async () => null) },
      // Round 55C: page already-rewarded pre-check (no priors here).
      loyaltyTransaction: { findMany: jest.fn(async () => []) },
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const service = new LoyaltyService(prisma as never);
    // 2026-06-15 16:00 UTC = noon in New York on Jun 15.
    const out = await service.grantBirthdayRewards(new Date('2026-06-15T16:00:00Z'));
    expect(out.granted).toBe(total);
  });
});
