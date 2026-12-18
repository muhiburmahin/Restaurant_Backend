/**
 * Round 53C: staff.invited payload assessment.
 *
 * Email/firstName no longer ride in the creation payload — the
 * handler derives them from the User row (legacy payloads that
 * still carry them keep working). The plaintext token stays by
 * design: Invitation stores only its hash, so the payload is the
 * sole copy until stripInviteToken runs after delivery or skip.
 * Residual: a PENDING/FAILED invite event holds a usable
 * set-password token at rest in OutboxEvent.payload; anonymize
 * deletes the Invitation row, so the pending check then fails
 * and the handler strips the token without mailing.
 */
import { StaffInvitesService } from './staff-invites.service';

type Rec = Record<string, unknown>;

function rig(opts: {
  user?: Rec | null;
  invitation?: Rec | null;
} = {}) {
  const email = { send: jest.fn(async (_m: Rec) => ({ providerRef: 'e1' })) };
  const prisma: Rec = {
    user: {
      findUnique: jest.fn(async () => (opts.user === undefined
        ? {
            email: 'host@example.com', firstName: 'Harriet',
            deletedAt: null,
          }
        : opts.user)),
    },
    invitation: {
      findFirst: jest.fn(async () => (opts.invitation === undefined
        ? { id: 'inv-1' }
        : opts.invitation)),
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

describe('round53C staff invite derivation', () => {
  it('stripped payload derives email/firstName from the user row', async () => {
    const r = rig();
    await r.service.deliverInvite('evt-1', {
      userId: 'staff-1', roles: ['HOST'], token: 'sekrit-token',
      expiresAt: '2026-12-21T00:00:00.000Z', invitedById: 'owner-1',
    });
    expect(r.email.send).toHaveBeenCalledTimes(1);
    const mail = r.email.send.mock.calls[0]![0] as Rec;
    expect(mail.to).toBe('host@example.com');
    expect(mail.text).toContain('Hi Harriet,');
    expect(mail.text).toContain('token=sekrit-token');
    // Token stripped from the stored payload after delivery.
    const raw = JSON.stringify(
      (r.prisma.$executeRaw as jest.Mock).mock.calls[0],
    );
    expect(raw).not.toContain('sekrit-token');
    expect(raw).toContain('tokenDelivered');
    expect(raw).not.toContain('host@example.com');
  });

  it('legacy payload with email/firstName still delivers', async () => {
    const r = rig({ user: null });
    await r.service.deliverInvite('evt-1', {
      email: 'host@example.com', firstName: 'Harriet',
      token: 'sekrit-token',
    });
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect((r.email.send.mock.calls[0]![0] as Rec).to)
      .toBe('host@example.com');
  });

  it('anonymized/gone invitee: no mail, token stripped', async () => {
    const r = rig({
      user: {
        email: 'deleted-x@anonymized.emberandoak.local',
        firstName: 'Deleted', deletedAt: new Date(),
      },
      invitation: null,
    });
    await r.service.deliverInvite('evt-1', {
      userId: 'staff-1', roles: ['HOST'], token: 'sekrit-token',
    });
    expect(r.email.send).not.toHaveBeenCalled();
    const raw = JSON.stringify(
      (r.prisma.$executeRaw as jest.Mock).mock.calls[0],
    );
    expect(raw).not.toContain('sekrit-token');
    expect(raw).toContain('tokenDelivered');
  });

  it('revoked/expired invitation: no mail, token stripped', async () => {
    const r = rig({ invitation: null });
    await r.service.deliverInvite('evt-1', {
      userId: 'staff-1', roles: ['HOST'], token: 'sekrit-token',
    });
    expect(r.email.send).not.toHaveBeenCalled();
    const raw = JSON.stringify(
      (r.prisma.$executeRaw as jest.Mock).mock.calls[0],
    );
    expect(raw).not.toContain('sekrit-token');
  });
});
