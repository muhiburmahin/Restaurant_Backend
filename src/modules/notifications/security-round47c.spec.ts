/**
 * Round 47C security re-audit pin: admin notification retry
 * re-queue (round 44B) must never resurrect consent-skipped or
 * marketing rows past consent. Retry is FAILED-only, consent is
 * rechecked before the inline attempt, and a transient failure
 * re-queues with the marketing flag in the retry marker so the
 * flush job rechecks marketing consent (and quiet hours) again.
 */
import { NotificationsAdminService } from './notifications-admin.service';
import { NotificationsDeliveryService } from './notifications-delivery.service';

type Rec = Record<string, unknown>;

function rig(entry: Rec, consent: Rec | null) {
  const updates: Rec[] = [];
  const prisma: Rec = {
    notificationLog: {
      findUnique: jest.fn(async () => entry),
      updateMany: jest.fn(async (arg: Rec) => {
        updates.push(arg);
        return { count: 1 };
      }),
    },
    consentRecord: { findFirst: jest.fn(async () => consent) },
    customerProfile: { findUnique: jest.fn(async () => null) },
    auditLog: { create: jest.fn(async () => ({})) },
  };
  const email = {
    send: jest.fn(async (..._args: unknown[]) => ({
      stubbed: false,
      providerRef: 'e1',
    })),
  };
  const sms = {
    send: jest.fn(async (..._args: unknown[]) => ({
      stubbed: false,
      providerRef: 's1',
    })),
  };
  const delivery = new NotificationsDeliveryService(
    prisma as never,
    email as never,
    sms as never,
  );
  const admin = new NotificationsAdminService(
    prisma as never,
    email as never,
    sms as never,
    delivery,
    { log: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
  );
  return { admin, email, updates };
}

const row = (over: Rec = {}): Rec => ({
  id: 'log-1',
  status: 'FAILED',
  channel: 'EMAIL',
  templateKey: 'newsletter.welcome',
  toAddress: 'ada@example.com',
  subject: 'Welcome',
  body: 'Welcome aboard',
  error: 'smtp down',
  relatedType: null,
  relatedId: null,
  ...over,
});

describe('round47C admin retry consent pin', () => {
  it('SKIPPED_NO_CONSENT rows cannot be retried at all', async () => {
    const r = rig(row({ status: 'SKIPPED_NO_CONSENT' }), {
      granted: true,
      withdrawnAt: null,
    });
    await expect(r.admin.retryFailedLog('log-1', 'admin-1')).rejects.toThrow(
      /not FAILED/,
    );
    expect(r.email.send).not.toHaveBeenCalled();
    expect(r.updates).toHaveLength(0);
  });

  it('marketing FAILED row without consent is skipped, never queued/sent', async () => {
    const r = rig(row(), null);
    await expect(r.admin.retryFailedLog('log-1', 'admin-1')).resolves.toEqual({
      id: 'log-1',
      status: 'SKIPPED_NO_CONSENT',
    });
    expect(r.email.send).not.toHaveBeenCalled();
    const final = r.updates[r.updates.length - 1]!.data as Rec;
    expect(final.status).toBe('SKIPPED_NO_CONSENT');
  });

  it('marketing transient re-queue preserves the marketing flag for flush', async () => {
    const r = rig(row(), { granted: true, withdrawnAt: null });
    r.email.send.mockRejectedValueOnce(
      Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
    );
    await expect(r.admin.retryFailedLog('log-1', 'admin-1')).resolves.toEqual({
      id: 'log-1',
      status: 'QUEUED',
    });
    const final = r.updates[r.updates.length - 1]!.data as Rec;
    expect(final.status).toBe('QUEUED');
    // Flush derives marketing=true from this marker and rechecks
    // EMAIL_MARKETING consent before sending.
    expect(String(final.error)).toMatch(/^retry:1:marketing:\d{10,}:/);
  });
});
