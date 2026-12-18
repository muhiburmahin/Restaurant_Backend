/** Round 17C adversarial: fairness scan bound, dedupe scan, claimed removal. */
import { WaitlistService } from './waitlist.service';
import { joinWaitlistSchema } from './waitlist.validation';

type Rec = Record<string, unknown>;

describe('waitlist validation', () => {
  it('whitespace-only guest name is rejected', () => {
    expect(joinWaitlistSchema.safeParse({
      guestName: '  ', guestPhone: '+12125550123', partySize: 2,
    }).success).toBe(false);
  });
});

describe('join dedupe scan is narrowed by phone, not capped at 500 arbitrary rows', () => {
  it('queries active entries by phone suffix', async () => {
    const findMany = jest.fn(async (_args: Rec) => []);
    const entry = {
      id: 'w1', locationId: 'loc1', areaId: null, area: null, status: 'WAITING',
      guestName: 'Jane', guestPhone: '+12125550123', partySize: 2,
      preferredWindow: 'ASAP', occasion: null, allergyNote: null, smsConsent: false,
      joinedAt: new Date(), notifiedAt: null, holdExpiresAt: null,
      claimedAt: null, seatedAt: null,
    };
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      location: { findUniqueOrThrow: jest.fn(async () => ({ id: 'loc1', isComingSoon: false, name: 'EO' })) },
      locationSettings: { findUnique: jest.fn(async () => null) },
      waitlistEntry: {
        findMany,
        create: jest.fn(async () => entry),
        updateMany: jest.fn(async () => ({ count: 1 })),
        count: jest.fn(async () => 0),
      },
      locationSettings2: undefined,
      outboxEvent: { findFirst: jest.fn(async () => null) },
    };
    const prisma = {
      location: { findFirst: jest.fn(async () => ({ id: 'loc1', isComingSoon: false })) },
      waitlistEntry: { count: jest.fn(async () => 0) },
      outboxEvent: { findFirst: jest.fn(async () => null) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    // serialize() reads location walk-in wait via prisma/tx client
    (tx as Rec).location = {
      findUniqueOrThrow: tx.location.findUniqueOrThrow,
      findUnique: jest.fn(async () => ({ walkInWaitMinutes: 25 })),
    };
    const service = new WaitlistService(prisma as never, {} as never);
    await service.join({
      guestName: 'Jane', guestPhone: '+1 (212) 555-0123', partySize: 2,
    } as never);
    const where = (findMany.mock.calls[0]![0] as Rec).where as Rec;
    expect(JSON.stringify(where)).toContain('0123');
  });
});

describe('admin remove of a CLAIMED entry', () => {
  it('host can remove a claimed party (no-show at the stand)', async () => {
    const entry = {
      id: 'w1', locationId: 'loc1', areaId: null, area: null, status: 'CLAIMED',
      guestName: 'Jane', guestPhone: '+12125550123', partySize: 2,
      preferredWindow: 'ASAP', occasion: null, allergyNote: null, smsConsent: false,
      joinedAt: new Date(), notifiedAt: new Date(), holdExpiresAt: new Date(Date.now() + 60_000),
      claimedAt: new Date(), seatedAt: null,
    };
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: 'w1' }]),
      waitlistEntry: {
        findUniqueOrThrow: jest.fn(async () => ({ ...entry, status: 'REMOVED' })),
        updateMany,
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    // first findUniqueOrThrow is the pre-read (CLAIMED), second the post-read
    let reads = 0;
    tx.waitlistEntry.findUniqueOrThrow = jest.fn(async () => {
      reads += 1;
      return reads === 1 ? entry : { ...entry, status: 'REMOVED' };
    });
    const prisma = {
      waitlistEntry: { count: jest.fn(async () => 0) },
      location: { findUnique: jest.fn(async () => ({ walkInWaitMinutes: 25 })) },
      outboxEvent: { findFirst: jest.fn(async () => null) },
      $transaction: jest.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const service = new WaitlistService(prisma as never, {} as never);
    const out = await service.remove('w1', 'left the stand', 'admin1');
    expect(out.status).toBe('REMOVED');
    expect(updateMany).toHaveBeenCalled();
  });
});
