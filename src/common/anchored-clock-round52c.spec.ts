/**
 * Round 52C — anchored-clock audit across jobs/handlers.
 *
 * The jobs tick (round 40C) decides expiry/scheduled times on a
 * DB-anchored `now`; the payments deadline was fixed to anchored
 * elapsed in round 51 after raw Date.now() against an anchored
 * deadline exhausted the budget instantly. This round audited
 * every remaining mix of the instance clock with an anchored /
 * injected now. Defects fixed, each pinned below with a lagging
 * anchored now (injected now in the past vs the real clock) or
 * the mirror image:
 *
 *  1. Outbox drain stamped processedAt / retry availableAt with
 *     Math.max(Date.now(), claimStamp): with the DB ahead of the
 *     instance and a handler running longer than the backoff,
 *     availableAt landed in the DB's past and the backoff was
 *     skipped; with the instance ahead, backoff grew by the skew.
 *     Now anchored elapsed: claim stamp + real elapsed.
 *  2. Gift-card deliverDue / resendFailedDeliveries selected on
 *     the anchored now but deliverWithFreshSecret re-read
 *     new Date() for the card scheduled/expiry checks, refusing
 *     due cards (or emailing DB-expired ones) under skew. Now the
 *     advancing anchored now is threaded through. The PENDING
 *     claim lease deliberately stays on the instance clock: its
 *     updatedAt stamp is writer-instance time.
 *  3. Events expireStaleHolds freed seats on the anchored now but
 *     promoteWaitlist re-read new Date() for the startsAt check,
 *     the booked-seats predicate and the fresh hold deadline.
 *     Now the advancing anchored now is threaded through.
 *  4. Payments reconciliation stored its unconfigured-warning
 *     throttle stamp in the injected-now domain, mixing direct
 *     (instance) and anchored calls. In-memory throttles are
 *     instance-elapsed durations; it now uses Date.now() only.
 *
 * Bounded residuals (documented in jobs.service tick): TTL rows
 * written/read instance-side but purged against anchored now
 * shift by exactly the skew; in-memory budgets/throttles/cache
 * are instance-elapsed on both sides; writer-instance claim
 * leases are aged on the instance clock so they cannot be stolen
 * by the skew.
 */
import { OutboxService } from './outbox/outbox.service';
import { GiftCardsIssueCommands } from '../modules/gift-cards/gift-cards-issue.commands';
import { EventsCapacityService } from '../modules/events/events-capacity.service';
import { PaymentsReconciliation } from '../modules/payments/payments-reconciliation';

type Rec = Record<string, unknown>;
const MIN = 60_000;
const HOUR = 60 * MIN;

afterEach(() => {
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------- outbox

function outboxRig(dbNow: Date) {
  const completion = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const tx = {
    $queryRaw: jest.fn(async () => [{ id: 'e1', dbNow }]),
    outboxEvent: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => [
        {
          id: 'e1',
          eventType: 'x.y',
          aggregateType: 'A',
          aggregateId: 'a1',
          payload: {},
          attempts: 0,
          updatedAt: dbNow,
        },
      ]),
    },
  };
  const service = new OutboxService({
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
    outboxEvent: { updateMany: completion },
  } as never);
  return { service, completion };
}

describe('round52C outbox anchored-elapsed stamps', () => {
  it('retry backoff is measured from the DB-domain failure instant, not max(instance, claim)', async () => {
    const base = Date.now();
    const dbNow = new Date(base + 5 * MIN); // DB clock 5m ahead
    let fakeNow = base;
    jest.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    const { service, completion } = outboxRig(dbNow);
    service.registerHandler('x.y', async () => {
      // Handler runs 2m of real time, then fails. DB-domain failure
      // instant is dbNow + 2m; the old max() stamp was dbNow (the
      // instance clock, base + 2m, is still behind it), so
      // availableAt = dbNow + 60s was already due at failure.
      fakeNow += 2 * MIN;
      throw new Error('provider down');
    });
    await expect(service.drain(1)).resolves.toEqual({
      sent: 0, failed: 1, dead: 0,
    });
    const data = (completion.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.status).toBe('PENDING');
    expect((data.availableAt as Date).getTime()).toBe(
      dbNow.getTime() + 2 * MIN + 60_000,
    );
  });

  it('processedAt is the DB-domain completion instant', async () => {
    const base = Date.now();
    const dbNow = new Date(base + 5 * MIN);
    let fakeNow = base;
    jest.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    const { service, completion } = outboxRig(dbNow);
    service.registerHandler('x.y', async () => {
      fakeNow += 2 * MIN;
    });
    await expect(service.drain(1)).resolves.toEqual({
      sent: 1, failed: 0, dead: 0,
    });
    const data = (completion.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.status).toBe('SENT');
    expect((data.processedAt as Date).getTime()).toBe(
      dbNow.getTime() + 2 * MIN,
    );
  });

  it('instance ahead of the DB does not extend the backoff by the skew', async () => {
    const base = Date.now();
    const dbNow = new Date(base - 5 * MIN); // DB clock 5m behind
    jest.spyOn(Date, 'now').mockImplementation(() => base);
    const { service, completion } = outboxRig(dbNow);
    service.registerHandler('x.y', async () => {
      throw new Error('provider down');
    });
    await service.drain(1);
    const data = (completion.mock.calls[0]![0] as Rec).data as Rec;
    // Anchored: dbNow + 60s. Old max() gave base + 60s (skew longer).
    expect((data.availableAt as Date).getTime()).toBe(
      dbNow.getTime() + 60_000,
    );
  });
});

// ------------------------------------------------------------- gift cards

function giftRig(card: Rec, delivery: Rec) {
  const updateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const tx = {
    $queryRaw: jest.fn(async () => []),
    giftCard: {
      findUnique: jest.fn(async () => card),
      update: jest.fn(async (arg: Rec) => ({ ...card, ...(arg.data as Rec) })),
    },
    giftCardDelivery: {
      findFirst: jest.fn(async () => delivery),
      update: jest.fn(async () => ({})),
      create: jest.fn(async (arg: Rec) => ({ id: 'd-new', ...(arg.data as Rec) })),
    },
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
    giftCardDelivery: {
      findMany: jest.fn(async () => [
        { ...delivery, giftCardId: card.id, giftCard: card },
      ]),
      updateMany,
    },
  };
  const issue = new GiftCardsIssueCommands(
    prisma as never,
    {} as never,
    { log: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
    { hmacKey: () => 'k'.repeat(32) } as never,
  );
  const deliverCard = jest.fn(async () => undefined);
  (issue as unknown as Rec).deliverCard = deliverCard;
  return { issue, updateMany, deliverCard };
}

function giftCard(over: Rec = {}): Rec {
  return {
    id: 'gc1',
    status: 'ACTIVE',
    balanceCents: 5000,
    scheduledAt: null,
    expiresAt: null,
    deliveryMethod: 'EMAIL_NOW',
    recipientName: 'Recipient',
    recipientEmail: 'r@example.com',
    buyerEmail: 'b@example.com',
    ...over,
  };
}

describe('round52C gift-card jobs decide on the anchored now', () => {
  // Anchored tick now lags the real (instance) clock by 2h.
  const anchored = (): Date => new Date(Date.now() - 2 * HOUR);

  it('deliverDue delivers a card not yet expired on the anchored clock', async () => {
    const now = anchored();
    const card = giftCard({
      scheduledAt: new Date(now.getTime() - HOUR),
      // Expired on the instance clock (1h ago real time), still
      // valid for another hour on the anchored clock.
      expiresAt: new Date(now.getTime() + HOUR),
    });
    const { issue, deliverCard } = giftRig(card, {
      id: 'd1', status: 'SCHEDULED', error: null,
      scheduledAt: new Date(now.getTime() - HOUR),
      updatedAt: new Date(now.getTime() - HOUR),
    });
    await expect(issue.deliverDue(now)).resolves.toEqual({ delivered: 1 });
    expect(deliverCard).toHaveBeenCalledTimes(1);
  });

  it('deliverDue does not deliver a card scheduled ahead of the anchored clock', async () => {
    const now = anchored();
    const card = giftCard({
      // Due on the instance clock (90m ago real time), 30m ahead
      // on the anchored clock the selection used.
      scheduledAt: new Date(now.getTime() + 30 * MIN),
    });
    const { issue, updateMany, deliverCard } = giftRig(card, {
      id: 'd1', status: 'SCHEDULED', error: null,
      scheduledAt: new Date(now.getTime() - HOUR),
      updatedAt: new Date(now.getTime() - HOUR),
    });
    await expect(issue.deliverDue(now)).resolves.toEqual({ delivered: 0 });
    expect(deliverCard).not.toHaveBeenCalled();
    // Not terminal either: it stays SCHEDULED for a later tick.
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('resendFailedDeliveries uses the anchored now for the expiry check', async () => {
    const now = anchored();
    const card = giftCard({
      expiresAt: new Date(now.getTime() + HOUR),
    });
    const { issue, deliverCard } = giftRig(card, {
      id: 'd1', status: 'FAILED', error: null,
      updatedAt: new Date(now.getTime() - 20 * MIN),
    });
    await expect(issue.resendFailedDeliveries(now))
      .resolves.toEqual({ resent: 1 });
    expect(deliverCard).toHaveBeenCalledTimes(1);
  });
});

// ----------------------------------------------------------------- events

describe('round52C events promotion decides on the anchored now', () => {
  it('expireStaleHolds promotes with anchored startsAt/booked/hold-deadline', async () => {
    const anchored = new Date(Date.now() - 2 * HOUR);
    const event = {
      id: 'e1',
      status: 'PUBLISHED',
      capacity: 10,
      // Started 90m ago on the instance clock; starts in 30m on
      // the anchored clock that expired the hold.
      startsAt: new Date(anchored.getTime() + 30 * MIN),
      tiers: [],
    };
    const waiting = {
      id: 'b1', eventId: 'e1', tierId: null, quantity: 2,
      totalCents: 5000, status: 'WAITLISTED',
    };
    const claimData: Rec[] = [];
    let updateCalls = 0;
    const groupBy = jest.fn(async (_arg: Rec) => []);
    const tx = {
      $queryRaw: jest.fn(async () => []),
      event: { findUnique: jest.fn(async () => event) },
      eventBooking: {
        findMany: jest.fn(async () => [waiting]),
        groupBy,
        updateMany: jest.fn(async (arg: Rec) => {
          updateCalls++;
          if (updateCalls > 1) claimData.push(arg.data as Rec);
          return { count: 1 };
        }),
        findUniqueOrThrow: jest.fn(async () => ({
          ...waiting, status: 'PENDING_PAYMENT',
        })),
      },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
      eventBooking: {
        findMany: jest.fn(async () => [{ id: 'b-old', eventId: 'e1' }]),
      },
    };
    const service = new EventsCapacityService(
      prisma as never,
      {} as never,
      { error: jest.fn() } as never,
    );
    const notifyPromoted = jest.fn(async (_promoted: unknown) => undefined);
    (service as unknown as Rec).notifyPromoted = notifyPromoted;

    await expect(service.expireStaleHolds(undefined, anchored))
      .resolves.toBe(1);
    // Promotion happened (instance clock would have suppressed it).
    expect(notifyPromoted).toHaveBeenCalledTimes(1);
    const promoted = notifyPromoted.mock.calls[0]![0] as unknown[];
    expect(promoted).toHaveLength(1);
    // Fresh hold deadline is anchored + 15m hold window (capped at
    // startsAt), not instance-now + 15m.
    const holdExpiresAt = claimData[0]!.holdExpiresAt as Date;
    expect(Math.abs(
      holdExpiresAt.getTime() - (anchored.getTime() + 15 * MIN),
    )).toBeLessThan(5_000);
    // Booked-seats predicate read the anchored now.
    const where = (groupBy.mock.calls[0]![0] as Rec).where as Rec;
    const pendingArm = (where.OR as Rec[])[1]!;
    const gt = ((pendingArm.OR as Rec[])[0]!.holdExpiresAt as Rec).gt as Date;
    expect(Math.abs(gt.getTime() - anchored.getTime())).toBeLessThan(5_000);
  });
});

// --------------------------------------------------------------- payments

describe('round52C payments unconfigured-warn throttle is instance-elapsed', () => {
  it('anchored-now jumps do not re-warn; real elapsed time does', async () => {
    const base = Date.now();
    let fakeNow = base;
    jest.spyOn(Date, 'now').mockImplementation(() => fakeNow);
    const warn = jest.fn();
    const reconciliation = new PaymentsReconciliation({
      prisma: {
        payment: { findMany: jest.fn(async () => [{ id: 'p1' }]) },
        refund: { findMany: jest.fn(async () => []) },
      },
      stripe: { isConfigured: false },
      logger: { warn, log: jest.fn() },
    } as never);

    const anchored = new Date(base - 2 * HOUR);
    await reconciliation.reconcile(anchored);
    expect(warn).toHaveBeenCalledTimes(1);
    // Anchored now jumps 3h (past the 1h interval) with no real
    // time passing: still throttled. The old injected-domain stamp
    // warned again here.
    await reconciliation.reconcile(new Date(anchored.getTime() + 3 * HOUR));
    expect(warn).toHaveBeenCalledTimes(1);
    // Real elapsed time past the interval re-arms the warning.
    fakeNow += 61 * MIN;
    await reconciliation.reconcile(new Date(anchored.getTime() + 3 * HOUR));
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
