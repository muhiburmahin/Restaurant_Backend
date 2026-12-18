/**
 * Round 54B: staff invite handler anchored-now adoption.
 *
 * 53B gave outbox handlers an advancing DB-anchored `event.nowAt`,
 * but the staff.invited handler never forwarded it: deliverInvite
 * judged the pending invitation's 72h expiry on the instance
 * clock, so an instance ahead of the DB refused (and stripped
 * the token of) an invite still live on the DB clock, and one
 * behind mailed a set-password link already dead there. The
 * handler now forwards event.nowAt; direct callers omit it and
 * keep the instance fallback.
 */
import { StaffInvitesService } from './staff-invites.service';
import { StaffService } from './staff.service';

type Rec = Record<string, unknown>;

const HOUR = 3600_000;

/**
 * Rig whose invitation.findFirst honours the expiry predicate
 * exactly as Prisma would: the row matches only while
 * expiresAt > where.expiresAt.gt.
 */
function rig(opts: {
  expiresAt: Date;
  onUserRead?: () => void;
}) {
  const email = { send: jest.fn(async (_m: Rec) => ({ providerRef: 'e1' })) };
  const prisma: Rec = {
    user: {
      findUnique: jest.fn(async () => {
        opts.onUserRead?.();
        return {
          email: 'host@example.com', firstName: 'Harriet',
          deletedAt: null,
        };
      }),
    },
    invitation: {
      findFirst: jest.fn(async ({ where }: { where: Rec }) => {
        const gt = (where.expiresAt as Rec).gt as Date;
        return opts.expiresAt > gt ? { id: 'inv-1' } : null;
      }),
    },
    $executeRaw: jest.fn(async (..._args: unknown[]) => 1),
  };
  const config = { get: jest.fn(() => 'https://example.com') };
  const logger = { warn: jest.fn(), error: jest.fn(), log: jest.fn() };
  const service = new StaffInvitesService(
    prisma as never,
    email as never,
    config as never,
    {} as never,
    {} as never,
    logger as never,
  );
  return { service, email, prisma, logger };
}

const PAYLOAD = {
  userId: 'staff-1', roles: ['HOST'], token: 'sekrit-token',
  invitedById: 'owner-1',
};

describe('round54B staff invite anchored expiry', () => {
  it('lagging anchor: invite expired on instance clock but live on DB clock still mails', async () => {
    const expiresAt = new Date(Date.now() - HOUR);
    const anchor = new Date(expiresAt.getTime() - HOUR);
    const r = rig({ expiresAt });
    await r.service.deliverInvite('evt-1', PAYLOAD, () => anchor);
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect((r.email.send.mock.calls[0]![0] as Rec).to)
      .toBe('host@example.com');
    // The predicate carried the anchor, not instance now.
    const where = ((r.prisma.invitation as Rec).findFirst as jest.Mock)
      .mock.calls[0]![0].where as Rec;
    expect((where.expiresAt as Rec).gt).toEqual(anchor);
  });

  it('anchor past expiry: no mail even though instance clock says live, token stripped', async () => {
    const expiresAt = new Date(Date.now() + HOUR);
    const anchor = new Date(expiresAt.getTime() + HOUR);
    const r = rig({ expiresAt });
    await r.service.deliverInvite('evt-1', PAYLOAD, () => anchor);
    expect(r.email.send).not.toHaveBeenCalled();
    const raw = JSON.stringify(
      (r.prisma.$executeRaw as jest.Mock).mock.calls[0],
    );
    expect(raw).not.toContain('sekrit-token');
    expect(raw).toContain('tokenDelivered');
  });

  it('anchor is read at the predicate, not snapshotted at entry', async () => {
    // Advancing anchor: past expiry when the handler starts,
    // back inside the window by the time the recipient row has
    // been derived and the predicate runs.
    const expiresAt = new Date(Date.now() + HOUR);
    let anchor = new Date(expiresAt.getTime() + HOUR);
    const r = rig({
      expiresAt,
      onUserRead: () => {
        anchor = new Date(expiresAt.getTime() - HOUR);
      },
    });
    await r.service.deliverInvite('evt-1', PAYLOAD, () => anchor);
    expect(r.email.send).toHaveBeenCalledTimes(1);
  });

  it('direct caller without nowAt keeps the instance-clock fallback', async () => {
    const live = rig({ expiresAt: new Date(Date.now() + HOUR) });
    await live.service.deliverInvite('evt-1', PAYLOAD);
    expect(live.email.send).toHaveBeenCalledTimes(1);

    const dead = rig({ expiresAt: new Date(Date.now() - HOUR) });
    await dead.service.deliverInvite('evt-1', PAYLOAD);
    expect(dead.email.send).not.toHaveBeenCalled();
  });

  it('staff.invited handler forwards event.nowAt end to end', async () => {
    // Expired on the instance clock, live on the lagging anchor:
    // mail only goes out if the registered handler forwards it.
    const expiresAt = new Date(Date.now() - HOUR);
    const anchor = new Date(expiresAt.getTime() - HOUR);
    const email = {
      send: jest.fn(async (_m: Rec) => ({ providerRef: 'e1' })),
    };
    const prisma: Rec = {
      user: {
        findUnique: jest.fn(async () => ({
          email: 'host@example.com', firstName: 'Harriet',
          deletedAt: null,
        })),
      },
      invitation: {
        findFirst: jest.fn(async ({ where }: { where: Rec }) => {
          const gt = (where.expiresAt as Rec).gt as Date;
          return expiresAt > gt ? { id: 'inv-1' } : null;
        }),
      },
      $executeRaw: jest.fn(async (..._args: unknown[]) => 1),
    };
    const registerHandler = jest.fn();
    const service = new StaffService(
      prisma as never,
      email as never,
      { get: jest.fn(() => 'https://example.com') } as never,
      { registerHandler } as never,
    );
    service.onModuleInit();
    const handler = registerHandler.mock.calls
      .find((call) => call[0] === 'staff.invited')![1] as
      (event: Rec) => Promise<void>;
    await handler({
      id: 'evt-1', aggregateType: 'User', aggregateId: 'staff-1',
      eventType: 'staff.invited', payload: PAYLOAD,
      nowAt: () => anchor,
    });
    expect(email.send).toHaveBeenCalledTimes(1);
  });
});
