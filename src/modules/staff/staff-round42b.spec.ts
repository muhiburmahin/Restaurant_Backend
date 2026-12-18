/**
 * Round 42B: staff-invite outbox handler timeout alignment.
 *
 * A failed invite mail creates no flush/resend retry row — the
 * outbox event is the only durable retry — so unlike
 * notifications (41B) and gift cards (42B) the handler keeps
 * the full 3-attempt SMTP budget and instead registers an
 * explicit timeout covering that worst case. At the 30s
 * default the drainer abandoned invite sends mid-flight and
 * burned outbox attempts on redelivery alongside the original.
 */
import {
  JOB_TIMEOUT_MS, TICK_BUDGET_MS,
} from '../../common/jobs/jobs.service';
import {
  OUTBOX_CLAIM_STALE_MS, OUTBOX_HANDLER_TIMEOUT_MS,
} from '../../common/outbox/outbox.service';
import {
  EMAIL_SEND_WORST_CASE_MS,
} from '../../integrations/email/email.service';
import { STAFF_INVITE_HANDLER_TIMEOUT_MS } from './staff-invites.service';
import { StaffService } from './staff.service';

type Rec = Record<string, unknown>;

function rig() {
  const prisma: Rec = {
    // Round 55B: recipient derives from the aggregate User row.
    user: {
      findUnique: jest.fn(async () => ({
        email: 'host@example.com', firstName: 'Harriet', deletedAt: null,
      })),
    },
    invitation: {
      findFirst: jest.fn(async () => ({
        id: 'inv-1', email: 'host@example.com',
      })),
    },
    $executeRaw: jest.fn(async (..._args: unknown[]) => 1),
  };
  const email = {
    send: jest.fn(async (..._args: unknown[]) => ({
      delivered: true, stubbed: false,
    })),
  };
  const outbox = {
    registerHandler: jest.fn(),
    enqueue: jest.fn(async () => undefined),
  };
  const service = new StaffService(
    prisma as never, email as never,
    { get: jest.fn(() => 'https://example.com') } as never,
    outbox as never,
  );
  service.onModuleInit();
  const handler = outbox.registerHandler.mock.calls[0]![1] as (
    e: unknown,
  ) => Promise<void>;
  const event = {
    id: 'evt-1', aggregateType: 'User', aggregateId: 'staff-1',
    eventType: 'staff.invited',
    payload: {
      email: 'host@example.com', firstName: 'Harriet',
      token: 'sekrit-token',
    },
  };
  return { service, prisma, email, outbox, handler, event };
}

describe('round42B staff-invite handler timeout alignment', () => {
  it('timeout covers the full SMTP worst case and fits every budget', () => {
    // The old misalignment, stated.
    expect(EMAIL_SEND_WORST_CASE_MS)
      .toBeGreaterThan(OUTBOX_HANDLER_TIMEOUT_MS);
    expect(STAFF_INVITE_HANDLER_TIMEOUT_MS).toBe(151_250);
    expect(STAFF_INVITE_HANDLER_TIMEOUT_MS)
      .toBe(EMAIL_SEND_WORST_CASE_MS + 30_000);
    // Inside the outbox deliver budget (claim stale - 1m) and
    // the claim stale window, so no mid-send reclaim; stage
    // cap + overshoot inside the tick budget.
    expect(STAFF_INVITE_HANDLER_TIMEOUT_MS)
      .toBeLessThan(OUTBOX_CLAIM_STALE_MS - 60_000);
    expect(STAFF_INVITE_HANDLER_TIMEOUT_MS)
      .toBeLessThan(OUTBOX_CLAIM_STALE_MS);
    expect(JOB_TIMEOUT_MS + STAFF_INVITE_HANDLER_TIMEOUT_MS)
      .toBeLessThanOrEqual(TICK_BUDGET_MS);
  });

  it('handler registers the explicit timeout', () => {
    const { outbox } = rig();
    expect(outbox.registerHandler).toHaveBeenCalledTimes(1);
    expect(outbox.registerHandler.mock.calls[0]![0])
      .toBe('staff.invited');
    expect(outbox.registerHandler.mock.calls[0]![2]).toEqual({
      timeoutMs: STAFF_INVITE_HANDLER_TIMEOUT_MS,
    });
  });

  it('invite mail keeps the full attempt budget (no retry row behind it)', async () => {
    const { email, prisma, handler, event } = rig();
    await handler(event);
    expect(email.send).toHaveBeenCalledTimes(1);
    // No maxAttempts cap: EmailService default (3 attempts).
    expect(email.send.mock.calls[0]![1]).toBeUndefined();
    // Token stripped only after the successful send.
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('send failure propagates with the token unstripped for redelivery', async () => {
    const { email, prisma, handler, event } = rig();
    email.send.mockRejectedValueOnce(new Error('smtp down'));
    await expect(handler(event)).rejects.toThrow('smtp down');
    // No strip: the outbox retry still carries the token, so a
    // transient SMTP outage cannot lose the invite.
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
