/**
 * Round-55C performance/index re-audit (post rounds 41-54 shapes):
 *  - careers resume purge: reference race-guard is ONE page query
 *    (was one count per asset, up to 500/page);
 *  - birthday rewards: already-rewarded members are filtered by
 *    ONE page query per tick (was getOrCreate + transaction per
 *    matched member per minute for the whole 8-date window);
 *  - handler aggregate derivation (resolveAggregate, per event
 *    since round 55B) selects only returned fields, and waitlist
 *    consent rides that same lookup (no second query);
 *  - deposit-credit derivation selects amounts only;
 *  - notification flush scan selects only claim/flush fields;
 *  - public cache still covers exactly 12 routes and every cached
 *    namespace has an invalidator.
 * Index proposals for migration 0008 live in code comments at
 * each query site (no schema change in this round).
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { CareersService } from '../modules/careers/careers.service';
import { LoyaltyService } from '../modules/loyalty/loyalty.service';
import { NotificationsDeliveryService } from '../modules/notifications/notifications-delivery.service';
import { NotificationsOutboxService } from '../modules/notifications/notifications-outbox.service';
import { ReservationDepositService } from '../modules/reservations/reservation-deposit.service';

type Rec = Record<string, unknown>;

describe('round55C careers purge reference guard', () => {
  it('one reference query for a 50-asset page, zero per-asset counts', async () => {
    const now = new Date('2026-12-18T00:00:00Z');
    const old = new Date(now.getTime() - 48 * 3600_000);
    const assets = Array.from({ length: 50 }, (_, i) => ({
      id: `a${i}`, publicId: `resumes/a${i}.pdf`,
      createdAt: old, deletedAt: null,
    }));
    const referenceQueries: Rec[] = [];
    const count = jest.fn(async () => 0);
    const prisma = {
      jobApplication: {
        findMany: jest.fn(async (args: Rec) => {
          const where = args.where as Rec;
          if (where.resumeUrl) {
            referenceQueries.push(args);
            return [{ resumeUrl: 'asset:a7' }];
          }
          return []; // rejected-application step
        }),
        updateMany: jest.fn(async () => ({ count: 0 })),
        count,
      },
      $queryRaw: jest.fn(async () => assets),
      uploadAsset: { delete: jest.fn(async () => ({})) },
    };
    const storage = { delete: jest.fn(async () => undefined) };
    const service = new CareersService(prisma as never, storage as never);
    const summary = await service.purgeExpiredResumes(now);
    expect(referenceQueries).toHaveLength(1);
    expect(count).not.toHaveBeenCalled();
    const urls = ((referenceQueries[0]!.where as Rec).resumeUrl as Rec)
      .in as string[];
    expect(urls).toHaveLength(50);
    expect(summary.purgedAssets).toBe(49);
    expect(summary.skippedReferenced).toBe(1);
  });
});

describe('round55C birthday already-rewarded pre-check', () => {
  function rig(rewardedUserIds: string[]) {
    const profiles = Array.from({ length: 30 }, (_, i) => ({
      id: `p${String(i).padStart(3, '0')}`, userId: `u${i}`,
      birthMonth: 6, birthDay: 15,
    }));
    const accountFindUnique = jest.fn(async (args: Rec) => ({
      id: `acct-${(args.where as Rec).userId as string}`,
      userId: (args.where as Rec).userId,
      pointsBalance: 0, lifetimePoints: 0, tier: 'MEMBER',
    }));
    const transaction = jest.fn(async (cb: (tx: Rec) => Promise<unknown>) =>
      cb({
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
      }));
    const preCheck = jest.fn(async () =>
      rewardedUserIds.map((userId) => ({
        reason: 'Birthday reward 2026', account: { userId },
      })));
    const prisma = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      $queryRaw: jest.fn(async () => profiles),
      loyaltyTransaction: { findMany: preCheck },
      loyaltyAccount: { findUnique: accountFindUnique },
      $transaction: transaction,
    };
    return {
      service: new LoyaltyService(prisma as never),
      preCheck, accountFindUnique, transaction,
    };
  }

  it('steady state: 30 already-rewarded members cost one query, no transactions', async () => {
    const all = Array.from({ length: 30 }, (_, i) => `u${i}`);
    const { service, preCheck, accountFindUnique, transaction } = rig(all);
    const out = await service.grantBirthdayRewards(
      new Date('2026-06-15T16:00:00Z'),
    );
    expect(out.granted).toBe(0);
    expect(preCheck).toHaveBeenCalledTimes(1);
    expect(accountFindUnique).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('unrewarded members still grant through the locked path', async () => {
    const rewarded = Array.from({ length: 29 }, (_, i) => `u${i}`);
    const { service, transaction } = rig(rewarded);
    const out = await service.grantBirthdayRewards(
      new Date('2026-06-15T16:00:00Z'),
    );
    expect(out.granted).toBe(1);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

describe('round55C aggregate derivation projections', () => {
  it('order aggregate selects only returned fields, one lookup per event', async () => {
    const findUnique = jest.fn(async (_args: Rec) => ({
      guestEmail: 'g@x.io', guestPhone: '+12125550123', userId: 'u1',
      guestName: 'G', code: 'EO-ORD-1', totalCents: 500,
      cancelReason: null, status: 'CANCELLED', pickupCode: null,
    }));
    const send = jest.fn(async (_args: Rec) => ({ status: 'SENT', logId: 'n1' }));
    const service = new NotificationsOutboxService(
      { order: { findUnique } } as never,
      { send, log: jest.fn(async () => ({})) } as never,
    );
    await service.handleOutboxEvent('order.cancelled', 'Order', 'o1', {});
    expect(findUnique).toHaveBeenCalledTimes(1);
    const select = (findUnique.mock.calls[0]![0] as Rec).select as Rec;
    expect(Object.keys(select).sort()).toEqual([
      'cancelReason', 'code', 'guestEmail', 'guestName', 'guestPhone',
      'pickupCode', 'status', 'totalCents', 'userId',
    ]);
    expect(send).toHaveBeenCalled();
    const variables = (send.mock.calls[0]![0] as Rec).variables as Rec;
    expect(variables).toMatchObject({ name: 'G', code: 'EO-ORD-1' });
  });

  it('waitlist consent rides the aggregate lookup (no second query)', async () => {
    const findUnique = jest.fn(async (_args: Rec) => ({
      guestPhone: '+12125550123', smsConsent: false,
      guestName: 'G', partySize: 2,
    }));
    const send = jest.fn(async () => ({ status: 'SENT', logId: 'n1' }));
    const log = jest.fn(async () => ({}));
    const service = new NotificationsOutboxService(
      { waitlistEntry: { findUnique } } as never,
      { send, log } as never,
    );
    await service.handleOutboxEvent('waitlist.notified', 'WaitlistEntry', 'w1', {});
    expect(findUnique).toHaveBeenCalledTimes(1);
    const select = (findUnique.mock.calls[0]![0] as Rec).select as Rec;
    expect(select.smsConsent).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });
});

describe('round55C derivation/flush projections', () => {
  it('depositPaidCents selects amounts only', async () => {
    const findMany = jest.fn(async (_args: Rec) => [
      { amountCents: 2500, refunds: [{ amountCents: 500 }] },
    ]);
    const service = new ReservationDepositService(
      { payment: { findMany } } as never,
      {} as never, {} as never, { warn: jest.fn() } as never,
    );
    await expect(service.depositPaidCents('r1')).resolves.toBe(2000);
    const select = (findMany.mock.calls[0]![0] as Rec).select as Rec;
    expect(select).toEqual({
      amountCents: true,
      refunds: {
        where: { status: 'SUCCEEDED' },
        select: { amountCents: true },
      },
    });
  });

  it('flush scan selects only claim/flush fields', async () => {
    const findMany = jest.fn(async (_args: Rec) => []);
    const service = new NotificationsDeliveryService(
      {
        siteSetting: { findUnique: jest.fn(async () => null) },
        notificationLog: { findMany },
      } as never,
      {} as never, {} as never,
    );
    await expect(service.flushQueued(new Date())).resolves.toEqual({
      sent: 0, skipped: 0,
    });
    const select = (findMany.mock.calls[0]![0] as Rec).select as Rec;
    expect(select.providerRef).toBeUndefined();
    expect(select.sentAt).toBeUndefined();
    expect(select.body).toBe(true);
    expect(select.error).toBe(true);
  });
});

describe('round55C public cache coverage', () => {
  it('exactly 12 cached routes; every namespace has an invalidator', () => {
    const root = join(__dirname, '..');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) {
          files.push(path);
        }
      }
    };
    walk(root);
    const cached: string[] = [];
    const invalidated = new Set<string>();
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(
        /@PublicCache\(\{ namespace: '([a-z]+)'/g,
      )) {
        cached.push(m[1]!);
      }
      for (const m of text.matchAll(/@InvalidatePublicCache\(([^)]*)\)/g)) {
        for (const ns of m[1]!.matchAll(/'([a-z]+)'/g)) {
          invalidated.add(ns[1]!);
        }
      }
    }
    expect(cached).toHaveLength(12);
    for (const ns of new Set(cached)) {
      expect(invalidated.has(ns)).toBe(true);
    }
  });
});
