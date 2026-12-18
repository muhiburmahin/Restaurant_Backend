/**
 * Round 41C: bounded birthday missed-window catch-up.
 *
 * Previously the reward was granted only if the job ran on the
 * member's New York birthday; downtime that day lost the year's
 * reward. Now each run covers today plus the previous
 * BIRTHDAY_CATCH_UP_DAYS (7) NY celebration dates, deduped per
 * celebration year via the BIRTHDAY transaction reason.
 *
 * The $queryRaw fake faithfully emulates the SQL predicate from
 * the bound values (today month/day, Feb-29 flag, cursor, and the
 * catch-up month/day pairs inside the Prisma.join fragment), so
 * these tests fail if the service sends the wrong window.
 */
import {
  BIRTHDAY_CATCH_UP_DAYS,
  birthdayCelebrationWindow,
  birthdayRewardYearFor,
  LoyaltyService,
} from './loyalty.service';

type Rec = Record<string, unknown>;

interface Member {
  id: string;
  userId: string;
  birthMonth: number;
  birthDay: number;
}

function member(id: string, birthMonth: number, birthDay: number): Member {
  return { id, userId: `u-${id}`, birthMonth, birthDay };
}

function makeService(
  members: Member[],
  prior: Array<{ userId: string; reason: string }> = [],
  poisonUserIds: string[] = [],
) {
  const accounts = new Map(
    members.map((m) => [
      m.userId,
      {
        id: `acct-${m.userId}`, userId: m.userId,
        pointsBalance: 0, lifetimePoints: 0, tier: 'MEMBER',
      },
    ]),
  );
  const txs: Array<Rec> = prior.map((p) => ({
    accountId: `acct-${p.userId}`, type: 'BIRTHDAY',
    points: 100, reason: p.reason,
  }));
  const queryCalls: Array<{
    sql: string; month: number; day: number;
    includeFeb29: boolean; cursorId: string;
    pastPairs: Array<[number, number]>;
  }> = [];

  const tx: Rec = {
    $queryRaw: jest.fn(async () => []),
    loyaltyTransaction: {
      findFirst: jest.fn(async ({ where }: { where: Rec }) =>
        txs.find(
          (t) =>
            t.accountId === where.accountId &&
            t.type === where.type &&
            t.reason === where.reason,
        ) ?? null),
      create: jest.fn(async ({ data }: { data: Rec }) => {
        txs.push(data);
        return data;
      }),
    },
    loyaltyAccount: {
      findUniqueOrThrow: jest.fn(async ({ where }: { where: Rec }) =>
        [...accounts.values()].find((a) => a.id === where.id)),
      update: jest.fn(async ({ where, data }: { where: Rec; data: Rec }) => {
        const account = [...accounts.values()].find((a) => a.id === where.id)!;
        Object.assign(account, data);
        return account;
      }),
    },
  };

  const prisma: Rec = {
    siteSetting: { findUnique: jest.fn(async () => null) },
    $queryRaw: jest.fn(async (...args: unknown[]) => {
      // Bound order: today month/day, Feb-29 flag, cursor,
      // catch-up pairs fragment, cursor again (second branch).
      const [strings, month, day, includeFeb29, cursorId, pastSql] =
        args as [
          TemplateStringsArray, number, number, boolean, string,
          { values: number[] },
        ];
      const pastPairs: Array<[number, number]> = [];
      for (let i = 0; i < pastSql.values.length; i += 2) {
        pastPairs.push([pastSql.values[i]!, pastSql.values[i + 1]!]);
      }
      queryCalls.push({
        sql: strings.join('?'), month, day, includeFeb29, cursorId, pastPairs,
      });
      return members
        .filter(
          (m) =>
            m.id > cursorId &&
            ((m.birthMonth === month && m.birthDay === day) ||
              (includeFeb29 && m.birthMonth === 2 && m.birthDay === 29) ||
              pastPairs.some(
                ([pm, pd]) => m.birthMonth === pm && m.birthDay === pd,
              )),
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, 1000)
        .map((m) => ({ ...m }));
    }),
    // Round 55C: page already-rewarded pre-check fake.
    loyaltyTransaction: {
      findMany: jest.fn(async ({ where }: { where: Rec }) => {
        const reasons = (where.reason as Rec).in as string[];
        const userIds = ((where.account as Rec).userId as Rec).in as string[];
        return txs
          .filter((row) => row.type === 'BIRTHDAY'
            && reasons.includes(row.reason as string)
            && userIds.includes((row.accountId as string).slice('acct-'.length)))
          .map((row) => ({
            reason: row.reason,
            account: { userId: (row.accountId as string).slice('acct-'.length) },
          }));
      }),
    },
    loyaltyAccount: {
      findUnique: jest.fn(async ({ where }: { where: Rec }) => {
        if (poisonUserIds.includes(where.userId as string)) {
          throw new Error('user gone');
        }
        return accounts.get(where.userId as string) ?? null;
      }),
    },
    $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
  };

  return {
    service: new LoyaltyService(prisma as never),
    accounts, txs, queryCalls,
  };
}

function reasonsFor(txs: Array<Rec>, userId: string): string[] {
  return txs
    .filter((t) => t.accountId === `acct-${userId}` && t.type === 'BIRTHDAY')
    .map((t) => t.reason as string);
}

// Noon New York: 16:00Z in EDT (summer), 17:00Z in EST (winter).
const JUN_15_NOON_NY = new Date('2026-06-15T16:00:00Z');

describe('round41C birthday catch-up window helpers', () => {
  it('window is today plus the previous 7 dates, wrapping month and year', () => {
    expect(BIRTHDAY_CATCH_UP_DAYS).toBe(7);
    expect(birthdayCelebrationWindow(2027, 1, 3)).toEqual([
      { year: 2026, month: 12, day: 27 },
      { year: 2026, month: 12, day: 28 },
      { year: 2026, month: 12, day: 29 },
      { year: 2026, month: 12, day: 30 },
      { year: 2026, month: 12, day: 31 },
      { year: 2027, month: 1, day: 1 },
      { year: 2027, month: 1, day: 2 },
      { year: 2027, month: 1, day: 3 },
    ]);
    // Leap February: Mar 1 2028 window reaches back to Feb 23 and
    // includes Feb 29 as a real celebration date.
    const leap = birthdayCelebrationWindow(2028, 3, 1);
    expect(leap[0]).toEqual({ year: 2028, month: 2, day: 23 });
    expect(leap).toContainEqual({ year: 2028, month: 2, day: 29 });
    // Non-leap February has no Feb 29 date; Mar 1 stands in for it.
    const nonLeap = birthdayCelebrationWindow(2027, 3, 1);
    expect(nonLeap[0]).toEqual({ year: 2027, month: 2, day: 22 });
    expect(nonLeap).not.toContainEqual({ year: 2027, month: 2, day: 29 });
  });

  it('reward year is the celebration date year, Feb-29 via Mar 1', () => {
    const jan = birthdayCelebrationWindow(2027, 1, 3);
    expect(birthdayRewardYearFor(12, 31, jan)).toBe(2026);
    expect(birthdayRewardYearFor(1, 2, jan)).toBe(2027);
    expect(birthdayRewardYearFor(12, 26, jan)).toBeNull();
    expect(birthdayRewardYearFor(6, 15, jan)).toBeNull();

    const mar2027 = birthdayCelebrationWindow(2027, 3, 4);
    expect(birthdayRewardYearFor(2, 29, mar2027)).toBe(2027);
    const mar2028 = birthdayCelebrationWindow(2028, 3, 4);
    expect(birthdayRewardYearFor(2, 29, mar2028)).toBe(2028);
    // Mar 8 2028: Feb 29 is 8 days back and Mar 1 was a leap-year
    // Mar 1, so no Feb-29 celebration is in the window.
    expect(
      birthdayRewardYearFor(2, 29, birthdayCelebrationWindow(2028, 3, 8)),
    ).toBeNull();
  });
});

describe('round41C birthday catch-up grants', () => {
  it('job down 3 days grants the missed birthdays plus today, nothing older', async () => {
    const { service, txs, queryCalls } = makeService([
      member('p-jun07', 6, 7), // 8 days back: outside the window
      member('p-jun12', 6, 12),
      member('p-jun13', 6, 13),
      member('p-jun14', 6, 14),
      member('p-jun15', 6, 15),
      member('p-jun16', 6, 16), // tomorrow: not yet
    ]);
    const out = await service.grantBirthdayRewards(JUN_15_NOON_NY);
    expect(out.granted).toBe(4);
    for (const id of ['p-jun12', 'p-jun13', 'p-jun14', 'p-jun15']) {
      expect(reasonsFor(txs, `u-${id}`)).toEqual(['Birthday reward 2026']);
    }
    expect(reasonsFor(txs, 'u-p-jun07')).toEqual([]);
    expect(reasonsFor(txs, 'u-p-jun16')).toEqual([]);
    // SQL stays EXTRACT month/day per window date, cursor-batched.
    expect(queryCalls).toHaveLength(1);
    expect(queryCalls[0]).toMatchObject({ month: 6, day: 15, includeFeb29: false });
    expect(queryCalls[0]!.pastPairs).toEqual([
      [6, 8], [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
    ]);
    expect(queryCalls[0]!.sql).toContain('EXTRACT(MONTH');
    expect(queryCalls[0]!.sql).toContain('ORDER BY "id" ASC');
    expect(queryCalls[0]!.sql).toContain('LIMIT 1000');
  });

  it('normal running never double-grants: repeat runs are no-ops', async () => {
    const { service, accounts, txs } = makeService([
      member('p-jun14', 6, 14),
      member('p-jun15', 6, 15),
    ]);
    // Jun 14 run grants Jun 14; Jun 15 run grants Jun 15 only
    // (Jun 14 is rescanned as a catch-up date but deduped); a
    // same-day repeat grants nothing.
    expect(
      (await service.grantBirthdayRewards(new Date('2026-06-14T16:00:00Z')))
        .granted,
    ).toBe(1);
    expect((await service.grantBirthdayRewards(JUN_15_NOON_NY)).granted).toBe(1);
    expect((await service.grantBirthdayRewards(JUN_15_NOON_NY)).granted).toBe(0);
    expect(accounts.get('u-p-jun14')!.pointsBalance).toBe(100);
    expect(accounts.get('u-p-jun15')!.pointsBalance).toBe(100);
    expect(txs).toHaveLength(2);
  });

  it('already-granted catch-up members are skipped, missed ones granted', async () => {
    const { service, txs } = makeService(
      [member('p-jun12', 6, 12), member('p-jun13', 6, 13)],
      [{ userId: 'u-p-jun12', reason: 'Birthday reward 2026' }],
    );
    const out = await service.grantBirthdayRewards(JUN_15_NOON_NY);
    expect(out.granted).toBe(1);
    expect(reasonsFor(txs, 'u-p-jun12')).toEqual(['Birthday reward 2026']);
    expect(reasonsFor(txs, 'u-p-jun13')).toEqual(['Birthday reward 2026']);
  });

  it('uses the New York date, not UTC, for the whole window', async () => {
    const { service, txs } = makeService([
      member('p-jun15', 6, 15),
      member('p-jun16', 6, 16),
    ]);
    // 2026-06-16T02:00Z is still Jun 15, 22:00 in New York.
    const out = await service.grantBirthdayRewards(
      new Date('2026-06-16T02:00:00Z'),
    );
    expect(out.granted).toBe(1);
    expect(reasonsFor(txs, 'u-p-jun15')).toEqual(['Birthday reward 2026']);
    expect(reasonsFor(txs, 'u-p-jun16')).toEqual([]);
  });

  it('a poison profile in the catch-up window does not block later members', async () => {
    const { service } = makeService(
      [member('p-aaa-poison', 6, 13), member('p-zzz-good', 6, 13)],
      [],
      ['u-p-aaa-poison'],
    );
    const out = await service.grantBirthdayRewards(JUN_15_NOON_NY);
    expect(out.granted).toBe(1);
  });
});

describe('round41C Feb-29 catch-up', () => {
  it('non-leap: Mar 1 celebration caught up within 7 days, then bounded out', async () => {
    const caught = makeService([member('p-leap', 2, 29)]);
    // Job down over Mar 1 2027; back Mar 4.
    expect(
      (await caught.service.grantBirthdayRewards(
        new Date('2027-03-04T17:00:00Z'),
      )).granted,
    ).toBe(1);
    expect(reasonsFor(caught.txs, 'u-p-leap')).toEqual([
      'Birthday reward 2027',
    ]);
    // Still in window on Mar 8, but deduped.
    expect(
      (await caught.service.grantBirthdayRewards(
        new Date('2027-03-08T17:00:00Z'),
      )).granted,
    ).toBe(0);

    // Fresh member first seen Mar 9: Mar 1 is 8 days back, no grant.
    const tooLate = makeService([member('p-leap', 2, 29)]);
    expect(
      (await tooLate.service.grantBirthdayRewards(
        new Date('2027-03-09T17:00:00Z'),
      )).granted,
    ).toBe(0);
    expect(tooLate.queryCalls[0]!.includeFeb29).toBe(false);
  });

  it('leap: Feb 29 itself is caught up, Mar 1 run included, Mar 8 too late', async () => {
    const mar1 = makeService([member('p-leap', 2, 29)]);
    // Down on Feb 29 2028, back Mar 1: catch-up grants it (this is
    // the intentional 41C change from the old Mar-1-leap no-grant).
    expect(
      (await mar1.service.grantBirthdayRewards(
        new Date('2028-03-01T17:00:00Z'),
      )).granted,
    ).toBe(1);
    expect(reasonsFor(mar1.txs, 'u-p-leap')).toEqual([
      'Birthday reward 2028',
    ]);

    const mar7 = makeService([member('p-leap', 2, 29)]);
    expect(
      (await mar7.service.grantBirthdayRewards(
        new Date('2028-03-07T17:00:00Z'),
      )).granted,
    ).toBe(1);

    const mar8 = makeService([member('p-leap', 2, 29)]);
    expect(
      (await mar8.service.grantBirthdayRewards(
        new Date('2028-03-08T17:00:00Z'),
      )).granted,
    ).toBe(0);
  });
});

describe('round41C year-boundary catch-up', () => {
  it('January run grants December birthdays under the old year only', async () => {
    const { service, txs, queryCalls } = makeService([
      member('p-dec26', 12, 26), // 8 days before Jan 3: outside
      member('p-dec27', 12, 27),
      member('p-dec31', 12, 31),
      member('p-jan02', 1, 2),
      member('p-jan03', 1, 3),
    ]);
    const out = await service.grantBirthdayRewards(
      new Date('2027-01-03T17:00:00Z'),
    );
    expect(out.granted).toBe(4);
    expect(reasonsFor(txs, 'u-p-dec26')).toEqual([]);
    expect(reasonsFor(txs, 'u-p-dec27')).toEqual(['Birthday reward 2026']);
    expect(reasonsFor(txs, 'u-p-dec31')).toEqual(['Birthday reward 2026']);
    expect(reasonsFor(txs, 'u-p-jan02')).toEqual(['Birthday reward 2027']);
    expect(reasonsFor(txs, 'u-p-jan03')).toEqual(['Birthday reward 2027']);
    // Window pairs wrap Dec -> Jan in the SQL parameters.
    expect(queryCalls[0]).toMatchObject({ month: 1, day: 3 });
    expect(queryCalls[0]!.pastPairs).toEqual([
      [12, 27], [12, 28], [12, 29], [12, 30], [12, 31], [1, 1], [1, 2],
    ]);
    // Next day's run rescans the same members and grants nothing:
    // the December members are deduped by their 2026 reason, so
    // January never re-grants last year's birthday as a new year.
    expect(
      (await service.grantBirthdayRewards(new Date('2027-01-04T17:00:00Z')))
        .granted,
    ).toBe(0);
    expect(txs).toHaveLength(4);
  });

  it('December member already rewarded in December is not re-granted in January; January member with last year tx still granted', async () => {
    const { service, txs } = makeService(
      [member('p-dec31', 12, 31), member('p-jan02', 1, 2)],
      [
        { userId: 'u-p-dec31', reason: 'Birthday reward 2026' },
        // Jan member's previous reward was Jan 2026; it must not
        // block the Jan 2027 catch-up.
        { userId: 'u-p-jan02', reason: 'Birthday reward 2026' },
      ],
    );
    const out = await service.grantBirthdayRewards(
      new Date('2027-01-03T17:00:00Z'),
    );
    expect(out.granted).toBe(1);
    expect(reasonsFor(txs, 'u-p-dec31')).toEqual(['Birthday reward 2026']);
    expect(reasonsFor(txs, 'u-p-jan02')).toEqual([
      'Birthday reward 2026',
      'Birthday reward 2027',
    ]);
  });

  it('no last-year sweep beyond the window: Jan 8 does not grant Dec 31', async () => {
    const { service, txs } = makeService([member('p-dec31', 12, 31)]);
    const out = await service.grantBirthdayRewards(
      new Date('2027-01-08T17:00:00Z'),
    );
    expect(out.granted).toBe(0);
    expect(txs).toHaveLength(0);
  });
});

describe('round41C catch-up cursor batching', () => {
  it('pages past 1,000 catch-up members by id cursor', async () => {
    const total = 2500;
    const members = Array.from({ length: total }, (_, i) =>
      member(`prof${String(i).padStart(6, '0')}`, 6, 10));
    const { service, queryCalls } = makeService(members);
    // All birthdays were Jun 10; job returns Jun 15.
    const out = await service.grantBirthdayRewards(JUN_15_NOON_NY);
    expect(out.granted).toBe(total);
    expect(queryCalls.map((c) => c.cursorId)).toEqual([
      '',
      'prof000999',
      'prof001999',
    ]);
  });
});
