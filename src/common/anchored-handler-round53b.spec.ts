/**
 * Round 53B — outbox handler anchored-now threading.
 *
 * Residual from 52C: drain stamps (processedAt / retry
 * availableAt) moved to anchored elapsed, but handlers received
 * no anchor, so their internal time decisions (notifications
 * quiet hours, stale-reminder drop, event-hold expiry) ran on
 * the instance clock, shifted by DB/instance skew. The handler
 * event now carries `nowAt()` — claim stamp + elapsed, advancing
 * like the flush job's nowAt (round 41B) rather than a snapshot,
 * because a handler may decide again after a slow first send.
 * Existing handlers ignore the extra field; registration sites
 * are unchanged. Notifications threads it through; direct calls
 * without an anchor fall back to the instance clock.
 *
 * Other handlers audited (instance clock remains, bounded):
 * gift-card paid (scheduled-delivery/expiry judged by instance,
 * shifts by skew; the deliverDue job path is already anchored),
 * staff invite expiry predicate (shifts by skew against a 72h
 * window), loyalty earn / deposit refund+intent+forfeit / order
 * refund / gift refund (no wall-clock decision — only elapsed
 * inline budgets, which are instance durations on both sides).
 */
import { OutboxService } from './outbox/outbox.service';
import { NotificationsService } from '../modules/notifications/notifications.facade';

type Rec = Record<string, unknown>;
const MIN = 60_000;
const HOUR = 60 * MIN;

// Instance clock pinned at 09:00Z; the anchored (DB) clock lags
// it by 2h at 07:00Z. Quiet hours are 22:00-08:00 UTC, so the
// instance clock is outside quiet hours and the anchored clock
// is inside them — every decision below flips on which clock
// the handler reads.
const INSTANCE_NOW = new Date('2026-06-15T09:00:00Z');
const ANCHORED_NOW = new Date(INSTANCE_NOW.getTime() - 2 * HOUR);
const anchoredNowAt = (): Date => new Date(ANCHORED_NOW);

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(INSTANCE_NOW);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ------------------------------------------------------------------ drain

function outboxRig(dbNow: Date) {
  const completion = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const tx = {
    $queryRaw: jest.fn(async () => [{ id: 'e1', dbNow }]),
    outboxEvent: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => [{
        id: 'e1', eventType: 'x.y', aggregateType: 'A',
        aggregateId: 'a1', payload: {}, attempts: 0, updatedAt: dbNow,
      }]),
    },
  };
  const service = new OutboxService({
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
    outboxEvent: { updateMany: completion },
  } as never);
  return { service, completion };
}

describe('round53B outbox handler anchored nowAt', () => {
  it('hands the handler an advancing clock anchored at the claim stamp, lagging the instance by the skew', async () => {
    const { service } = outboxRig(ANCHORED_NOW);
    const seen: number[] = [];
    service.registerHandler('x.y', async (event) => {
      seen.push(event.nowAt().getTime());
      // Five minutes of handler work (instance elapsed).
      jest.setSystemTime(new Date(INSTANCE_NOW.getTime() + 5 * MIN));
      seen.push(event.nowAt().getTime());
    });
    await expect(service.drain(1)).resolves.toEqual({
      sent: 1, failed: 0, dead: 0,
    });
    // Anchored at the DB claim stamp, not the instance clock,
    // and advancing with elapsed time (not a frozen snapshot).
    expect(seen).toEqual([
      ANCHORED_NOW.getTime(),
      ANCHORED_NOW.getTime() + 5 * MIN,
    ]);
  });

  it('existing handlers that ignore nowAt register and drain unchanged', async () => {
    const { service, completion } = outboxRig(ANCHORED_NOW);
    const legacy = jest.fn(async (event: { payload: unknown }) => {
      expect(event.payload).toEqual({});
    });
    service.registerHandler('x.y', legacy);
    await expect(service.drain(1)).resolves.toEqual({
      sent: 1, failed: 0, dead: 0,
    });
    expect(legacy).toHaveBeenCalledTimes(1);
    const data = (completion.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.status).toBe('SENT');
  });
});

// ------------------------------------------------------------ notifications

function notificationsRig(over: Rec = {}) {
  const logs: Rec[] = [];
  const prisma: Rec = {
    siteSetting: {
      findUnique: jest.fn(async () => ({
        value: {
          quietHours: { startHour: 22, endHour: 8, timezone: 'UTC' },
        },
      })),
    },
    notificationTemplate: { findUnique: jest.fn(async () => null) },
    consentRecord: { findFirst: jest.fn(async () => null) },
    customerProfile: { findUnique: jest.fn(async () => null) },
    notificationLog: {
      create: jest.fn(async ({ data }: { data: Rec }) => {
        logs.push(data);
        return { id: `log-${logs.length}`, ...data };
      }),
    },
    reservation: {
      findUnique: jest.fn(async () => ({
        status: 'CONFIRMED',
        // 08:00Z: future on the anchored clock, past on the
        // instance clock.
        startsAt: new Date('2026-06-15T08:00:00Z'),
        // Round 55B: recipient/code derive from the aggregate row.
        code: 'R-1', guestName: 'Ada', guestEmail: 'ada@example.com',
        guestPhone: '+15551234567', userId: null, partySize: 2,
        date: new Date('2026-06-15T00:00:00Z'), time: '08:00',
        cancelReason: null,
      })),
    },
    ...over,
  };
  const email = {
    send: jest.fn(async () => ({ stubbed: false, providerRef: 'e1' })),
  };
  const sms = {
    send: jest.fn(async () => ({ stubbed: false, providerRef: 's1' })),
  };
  const service = new NotificationsService(
    prisma as never, email as never, sms as never,
  );
  return { service, prisma, email, sms, logs };
}

const reminderPayload = {
  reservationId: 'r1',
  guestName: 'Ada',
  guestEmail: 'ada@example.com',
  guestPhone: '+15551234567',
  partySize: 2,
  startsAt: '2026-06-15T08:00:00Z',
  code: 'R-1',
};

describe('round53B notifications handler decisions follow the anchored now', () => {
  it('stale-reminder drop and quiet hours both judge on the anchored clock', async () => {
    const { service, sms, logs } = notificationsRig();
    await service.handleOutboxEvent(
      'reservation.reminder', 'Reservation', 'r1',
      reminderPayload, undefined, anchoredNowAt,
    );
    // Anchored 07:00Z: seating (08:00Z) is still ahead, so the
    // reminder is not dropped as stale — but 07:00 is inside
    // quiet hours, so it queues instead of texting. On the
    // instance clock (09:00Z) it would have been dropped, and
    // quiet hours would not have applied at all.
    expect(sms.send).not.toHaveBeenCalled();
    expect(logs).toHaveLength(1);
    expect(logs[0]!.status).toBe('QUEUED');
    expect(logs[0]!.error).toBe('Quiet hours:transactional');
  });

  it('direct call without an anchor falls back to the instance clock', async () => {
    const { service, sms, logs } = notificationsRig();
    await service.handleOutboxEvent(
      'reservation.reminder', 'Reservation', 'r1', reminderPayload,
    );
    // Instance 09:00Z is past the 08:00Z seating: dropped as
    // stale, exactly the pre-53B direct-call behaviour.
    expect(sms.send).not.toHaveBeenCalled();
    expect(logs).toHaveLength(0);
  });

  it('event-hold expiry predicate in payment.succeeded uses the anchored now', async () => {
    const cas = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const { service, email } = notificationsRig({
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'pay-1', purpose: 'EVENT_TICKET', status: 'PAID',
          eventBookingId: 'book-1', enquiryId: null,
        })),
      },
      eventBooking: {
        updateMany: cas,
        findUnique: jest.fn(async () => ({
          id: 'book-1', guestEmail: 'ada@example.com',
          guestName: 'Ada', code: 'E-1', userId: null,
        })),
      },
    });
    await service.handlePaymentSucceeded(
      { paymentId: 'pay-1' }, anchoredNowAt,
    );
    // Hold judged live against 07:00Z (anchored), not 09:00Z: a
    // hold expiring at 08:00Z still confirms.
    const where = (cas.mock.calls[0]![0] as Rec).where as Rec;
    const or = where.OR as Array<Rec>;
    const gt = (or[0]!.holdExpiresAt as Rec).gt as Date;
    expect(gt.getTime()).toBe(ANCHORED_NOW.getTime());
    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it('registration closures forward event.nowAt into the handlers', async () => {
    const registerHandler = jest.fn();
    const service = new NotificationsService(
      {} as never, {} as never, {} as never,
      { registerHandler } as never, { register: jest.fn() } as never,
    );
    const spy = jest.spyOn(service, 'handleOutboxEvent')
      .mockResolvedValue(undefined);
    const paySpy = jest.spyOn(service, 'handlePaymentSucceeded')
      .mockResolvedValue(undefined);
    service.onModuleInit();
    const event = {
      id: 'e1', aggregateType: 'Reservation', aggregateId: 'r1',
      eventType: 'reservation.reminder', payload: {},
      nowAt: anchoredNowAt,
    };
    const reminder = registerHandler.mock.calls.find(
      (call) => call[0] === 'reservation.reminder',
    );
    await (reminder![1] as (e: typeof event) => Promise<void>)(event);
    expect(spy.mock.calls[0]![5]).toBe(anchoredNowAt);
    const paid = registerHandler.mock.calls.find(
      (call) => call[0] === 'payment.succeeded',
    );
    await (paid![1] as (e: typeof event) => Promise<void>)(event);
    expect(paySpy.mock.calls[0]![1]).toBe(anchoredNowAt);
  });
});
