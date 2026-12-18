/**
 * Round-37C jobs/scheduler/outbox re-audit regressions.
 *
 * Defects found & fixed:
 *  D1 Deposit-refund outbox handler was not idempotent across
 *     redelivery: slices keyed per payment, so a crash/redelivery
 *     after a successful refund refunded the next deposit payment
 *     too (or dead-lettered with "no refundable payment").
 *  D2 Notification flush claim was stealable: claiming only rewrote
 *     `error`, status stayed QUEUED, so a second flusher (or the
 *     admin-retry claim) double-sent. Fresh claims are now a lease.
 *  D3 Flush took the oldest 100 QUEUED rows only: 100 not-yet-due /
 *     quiet-held rows starved due and urgent rows behind them.
 *  D4 Queued booking.reminder flushed after seating/cancel (the
 *     outbox handler checked, the flush did not).
 *  D5 Staff-invite handler bumped outbox `updatedAt`, breaking the
 *     drainer claim fence on every delivery; late drains also
 *     mailed revoked/expired invites. (Pinned in staff.spec.ts.)
 *  D6 Gift resend window keyed to delivery createdAt, so a card
 *     scheduled months ahead never got a resend; no attempt cap or
 *     backoff; concurrent preparers rotated the secret twice and
 *     emailed an invalidated code.
 *  D7 Careers resume purge window filled with still-referenced
 *     resumes, starving orphan/deleted assets forever.
 *  D8 Birthday job scanned every birthday profile every minute;
 *     one poison profile blocked all later members.
 *  D9 Expiry sweeps (reservation/waitlist/event holds) aborted on
 *     the first poison candidate; several scans were unordered.
 *  D10 Re-init re-registered outbox handlers as fresh closures
 *     (identity dedupe missed them) and double-delivered events;
 *     fallback sweep timers leaked/overlapped.
 *  D11 Silent drops/swallows: notification with no recipient marked
 *     SENT with no log; waitlist SMS consent lookup failure read
 *     as consent; promoted-event notification enqueue failure;
 *     deposit outbox mark-sent failure.
 *  D12 Dead letters only logged at transition; pre-restart letters
 *     were invisible unless admin polled metrics. Hourly re-warn.
 */
import { JobsService } from '../../common/jobs/jobs.service';
import { NotificationsDeliveryService } from '../notifications/notifications-delivery.service';
import { NotificationsOutboxService } from '../notifications/notifications-outbox.service';
import { NotificationsService } from '../notifications/notifications.facade';
import { ReservationDepositService } from '../reservations/reservation-deposit.service';
import { GiftCardsIssueCommands } from '../gift-cards/gift-cards-issue.commands';
import { CareersService } from '../careers/careers.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { WaitlistService } from '../waitlist/waitlist.service';

type Rec = Record<string, unknown>;
const loggerStub = {
  log: jest.fn(), warn: jest.fn(), error: jest.fn(),
} as never;

// ---------------------------------------------------------- D1 deposit
describe('round37C deposit refund handler idempotency (D1)', () => {
  function rig(priorCents: number) {
    const refund = jest.fn(async (..._args: unknown[]) => ({ status: 'SUCCEEDED' }));
    const prisma: Rec = {
      payment: {
        findMany: jest.fn(async () => [
          {
            id: 'pay-1', amountCents: 5000,
            refunds: priorCents
              ? [{ amountCents: Math.min(priorCents, 5000) }]
              : [],
          },
          { id: 'pay-2', amountCents: 5000, refunds: [] },
        ]),
      },
      refund: {
        findMany: jest.fn(async () =>
          priorCents ? [{ amountCents: priorCents }] : []),
        count: jest.fn(async () => 0),
      },
    };
    const service = new ReservationDepositService(
      prisma as never,
      { refund } as never,
      {} as never,
      loggerStub,
    );
    return { service, refund, prisma };
  }

  it('redelivery after a full refund refunds nothing more', async () => {
    const { service, refund } = rig(5000);
    await expect(
      service.refundDepositSlices('res-1', 5000, 'cancel', undefined, 'base-1'),
    ).resolves.toEqual([]);
    expect(refund).not.toHaveBeenCalled();
  });

  it('redelivery after a partial slice refunds only the remainder', async () => {
    const { service, refund } = rig(5000);
    await service.refundDepositSlices(
      'res-1', 8000, 'cancel', undefined, 'base-1',
    );
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund.mock.calls[0]![0]).toBe('pay-2');
    expect((refund.mock.calls[0]![1] as unknown as Rec).amountCents).toBe(3000);
  });
});

// ---------------------------------------------------------- D2-D4 flush
describe('round37C notification flush (D2-D4)', () => {
  function flushRig(queued: Rec[], extra: Rec = {}) {
    const updates: Rec[] = [];
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      notificationLog: {
        findMany: jest.fn(async (arg: Rec) => {
          const cursor = arg.cursor as Rec | undefined;
          if (!cursor) return queued.slice(0, 100);
          const start = queued.findIndex((q) => q.id === cursor.id) + 1;
          return queued.slice(start, start + 100);
        }),
        updateMany: jest.fn(async (arg: Rec) => {
          updates.push(arg);
          return { count: 1 };
        }),
        create: jest.fn(async ({ data }: { data: Rec }) => ({ id: 'log-1', ...data })),
      },
      consentRecord: { findFirst: jest.fn(async () => null) },
      customerProfile: { findUnique: jest.fn(async () => null) },
      ...extra,
    };
    const email = {
      send: jest.fn(async () => ({ stubbed: false, providerRef: 'r1' })),
    };
    const sms = {
      send: jest.fn(async () => ({ stubbed: false, providerRef: 's1' })),
    };
    const delivery = new NotificationsDeliveryService(
      prisma as never, email as never, sms as never,
    );
    return { delivery, email, sms, updates, prisma };
  }
  const row = (over: Rec): Rec => ({
    id: 'q1', channel: 'EMAIL', templateKey: 'booking.confirm',
    toAddress: 'ada@example.com', subject: 's', body: 'b',
    status: 'QUEUED', error: 'Quiet hours:transactional',
    relatedType: null, relatedId: null, ...over,
  });

  it('fresh claim lease is not stolen; stale claim is reclaimed', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const fresh = flushRig([row({
      error: `claimed:${new Date(now.getTime() - 60_000).toISOString()}:a1::uuid-1`,
    })]);
    await expect(fresh.delivery.flushQueued(now))
      .resolves.toEqual({ sent: 0, skipped: 0 });
    expect(fresh.email.send).not.toHaveBeenCalled();
    expect(fresh.updates).toHaveLength(0);

    const stale = flushRig([row({
      error: `claimed:${new Date(now.getTime() - 11 * 60_000).toISOString()}:a1::uuid-1`,
    })]);
    await expect(stale.delivery.flushQueued(now))
      .resolves.toEqual({ sent: 1, skipped: 0 });
    expect(stale.email.send).toHaveBeenCalledTimes(1);
  });

  it('admin retry claim (retry-claimed) is not stolen either', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const rigged = flushRig([row({
      error: `retry-claimed:${now.toISOString()}:q1`,
    })]);
    await expect(rigged.delivery.flushQueued(now))
      .resolves.toEqual({ sent: 0, skipped: 0 });
    expect(rigged.email.send).not.toHaveBeenCalled();
  });

  it('scans past 100 not-yet-due rows to reach a due row', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const notDue = Array.from({ length: 100 }, (_, i) => row({
      id: `q${i}`,
      error: `retry:3::${now.getTime() + 600_000}:smtp down`,
    }));
    const rigged = flushRig([...notDue, row({ id: 'q-due' })]);
    await expect(rigged.delivery.flushQueued(now))
      .resolves.toEqual({ sent: 1, skipped: 0 });
    expect(rigged.email.send).toHaveBeenCalledTimes(1);
  });

  it('drops a queued reminder whose reservation already started', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const rigged = flushRig(
      [row({
        channel: 'SMS', templateKey: 'booking.reminder',
        toAddress: '+15551234567',
        relatedType: 'Reservation', relatedId: 'res-1',
      })],
      {
        reservation: {
          findUnique: jest.fn(async () => ({
            status: 'CONFIRMED',
            startsAt: new Date(now.getTime() - 60_000),
          })),
        },
      },
    );
    await expect(rigged.delivery.flushQueued(now))
      .resolves.toEqual({ sent: 0, skipped: 1 });
    expect(rigged.sms.send).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------- D11 notif
describe('round37C notification silent drops (D11)', () => {
  function outboxRig(extra: Rec = {}) {
    const logs: Rec[] = [];
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      notificationTemplate: { findUnique: jest.fn(async () => null) },
      notificationLog: {
        create: jest.fn(async ({ data }: { data: Rec }) => {
          logs.push(data);
          return { id: 'log-1', ...data };
        }),
        findFirst: jest.fn(async () => null),
      },
      consentRecord: { findFirst: jest.fn(async () => null) },
      customerProfile: { findUnique: jest.fn(async () => null) },
      reservation: { findUnique: jest.fn(async () => null) },
      ...extra,
    };
    const email = { send: jest.fn(async () => ({ stubbed: false })) };
    const sms = { send: jest.fn(async () => ({ stubbed: false })) };
    const delivery = new NotificationsDeliveryService(
      prisma as never, email as never, sms as never,
    );
    const outbox = new NotificationsOutboxService(prisma as never, delivery);
    return { outbox, email, sms, logs };
  }

  it('no recipient resolved logs FAILED instead of silent SENT', async () => {
    const { outbox, email, logs } = outboxRig();
    await outbox.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res-gone', {},
    );
    expect(email.send).not.toHaveBeenCalled();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ status: 'FAILED' });
    expect(String(logs[0]!.error)).toContain('No recipient');
  });

  it('waitlist consent lookup failure retries, never sends blind', async () => {
    const { outbox, sms } = outboxRig({
      waitlistEntry: {
        findUnique: jest.fn(async () => {
          throw new Error('db down');
        }),
      },
    });
    await expect(outbox.handleOutboxEvent(
      'waitlist.seated', 'WaitlistEntry', 'w1',
      { guestName: 'Ada', guestPhone: '+15551234567' },
    )).rejects.toThrow('db down');
    expect(sms.send).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------- D6 gift
describe('round37C gift delivery jobs (D6)', () => {
  it('resend window keys to updatedAt and caps attempts', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const findMany = jest.fn(async (..._args: unknown[]) => [{
      id: 'd1', giftCardId: 'gc1',
      giftCard: { status: 'ACTIVE', balanceCents: 100, expiresAt: null },
      error: 'resend-attempts:20:smtp down',
      updatedAt: new Date(now.getTime() - 3600_000),
    }]);
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const prisma: Rec = {
      giftCardDelivery: { findMany, updateMany },
    };
    const issue = new GiftCardsIssueCommands(
      prisma as never, {} as never, loggerStub,
      { hmacKey: () => 'k'.repeat(32) } as never,
    );
    await expect(issue.resendFailedDeliveries(now))
      .resolves.toEqual({ resent: 0 });
    const where = (findMany.mock.calls[0]![0] as unknown as Rec).where as Rec;
    expect(where.createdAt).toBeUndefined();
    // Round 42B: the updatedAt floor nests under AND/OR so
    // deferred (never-attempted) rows are exempt from it.
    expect(JSON.stringify(where)).toContain('"updatedAt"');
    expect(JSON.stringify(updateMany.mock.calls))
      .toContain('retry limit reached');
  });

  it('fresh PENDING delivery blocks a second secret rotation', async () => {
    const cardUpdate = jest.fn(async () => ({}));
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (tx: Rec) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [{ id: 'gc1' }]),
          giftCard: {
            findUnique: jest.fn(async () => ({
              id: 'gc1', status: 'ACTIVE', balanceCents: 100,
              scheduledAt: null, expiresAt: null,
              deliveryMethod: 'EMAIL_NOW',
            })),
            update: cardUpdate,
          },
          giftCardDelivery: {
            findFirst: jest.fn(async () => ({
              id: 'd1', status: 'PENDING', updatedAt: new Date(),
            })),
            update: jest.fn(async () => ({})),
            create: jest.fn(async () => ({ id: 'd2' })),
          },
        })),
    };
    const email = { send: jest.fn(async () => ({})) };
    const issue = new GiftCardsIssueCommands(
      prisma as never, email as never, loggerStub,
      { hmacKey: () => 'k'.repeat(32) } as never,
    );
    await expect(issue.deliverWithFreshSecret('gc1')).resolves.toBe(false);
    expect(cardUpdate).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------- D7 careers
describe('round37C careers resume purge (D7)', () => {
  it('excludes referenced resumes in SQL (NOT EXISTS)', async () => {
    let sql = '';
    const prisma: Rec = {
      jobApplication: {
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 0 })),
        count: jest.fn(async () => 0),
      },
      uploadAsset: { delete: jest.fn(async () => ({})) },
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        sql = strings.join('?');
        return [];
      }),
    };
    const service = new CareersService(
      prisma as never, { delete: jest.fn(async () => undefined) } as never,
    );
    await service.purgeExpiredResumes(new Date());
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('ORDER BY');
  });
});

// ---------------------------------------------------------- D8 birthday
describe('round37C birthday rewards (D8)', () => {
  it('filters month/day in SQL and isolates a poison profile', async () => {
    let sql = '';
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
      siteSetting: { findUnique: jest.fn(async () => null) },
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        sql = strings.join('?');
        return [
          { id: 'prof-poison', userId: 'u-poison' },
          { id: 'prof-good', userId: 'u-good' },
        ];
      }),
      loyaltyAccount: {
        findUnique: jest.fn(async (arg: Rec) => {
          const userId = (arg.where as Rec).userId as string;
          if (userId === 'u-poison') throw new Error('user gone');
          return {
            id: `acct-${userId}`, userId,
            pointsBalance: 0, lifetimePoints: 0, tier: 'MEMBER',
          };
        }),
      },
      // Round 55C: page already-rewarded pre-check (no priors here).
      loyaltyTransaction: { findMany: jest.fn(async () => []) },
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const service = new LoyaltyService(prisma as never);
    const out = await service.grantBirthdayRewards(
      new Date('2026-06-15T16:00:00Z'),
    );
    expect(sql).toContain('EXTRACT(MONTH');
    expect(out.granted).toBe(1);
  });
});

// ---------------------------------------------------------- D9 expiry
describe('round37C expiry sweep isolation (D9)', () => {
  it('waitlist sweep continues past a poison candidate', async () => {
    const candidates = [
      { id: 'w-poison', guestName: 'A', guestPhone: '+1', smsConsent: true },
      { id: 'w-good', guestName: 'B', guestPhone: '+2', smsConsent: true },
    ];
    const prisma: Rec = {
      waitlistEntry: { findMany: jest.fn(async () => candidates) },
      $transaction: jest.fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockImplementation(async (cb: (tx: Rec) => Promise<unknown>) =>
          cb({
            waitlistEntry: {
              updateMany: jest.fn(async () => ({ count: 1 })),
            },
          })),
    };
    const outbox = { enqueue: jest.fn(async () => undefined) };
    const service = new WaitlistService(
      prisma as never, outbox as never, undefined,
    );
    await expect(service.expireStale(new Date()))
      .resolves.toEqual({ expired: 1 });
  });
});

// ---------------------------------------------------------- D10 re-init
describe('round37C re-init guard (D10)', () => {
  it('second onModuleInit registers no duplicate handlers/jobs', () => {
    const registerHandler = jest.fn();
    const register = jest.fn();
    const service = new NotificationsService(
      {} as never, {} as never, {} as never,
      { registerHandler } as never, { register } as never,
    );
    service.onModuleInit();
    const handlersAfterFirst = registerHandler.mock.calls.length;
    const jobsAfterFirst = register.mock.calls.length;
    expect(handlersAfterFirst).toBeGreaterThan(0);
    service.onModuleInit();
    expect(registerHandler.mock.calls.length).toBe(handlersAfterFirst);
    expect(register.mock.calls.length).toBe(jobsAfterFirst);
  });
});

// ---------------------------------------------------------- D12 dead letters
describe('round37C dead-letter re-warn (D12)', () => {
  it('tick warns when dead letters sit unretried', async () => {
    const model = () => ({
      findMany: jest.fn(async () => []),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      updateMany: jest.fn(async () => ({ count: 0 })),
    });
    const prisma: Rec = {
      $transaction: jest.fn(async (arg: unknown) => {
        if (Array.isArray(arg)) return Promise.all(arg);
        return (arg as (tx: Rec) => Promise<void>)({
          $queryRaw: async () => [{ locked: true }],
        });
      }),
      passwordResetToken: model(),
      emailVerificationToken: model(),
      idempotencyRecord: model(),
      authSession: model(),
      exportJob: model(),
      codeVerificationAttempt: model(),
      refreshToken: model(),
      invitation: model(),
      staffInvite: model(),
      outboxEvent: model(),
    };
    const config = {
      get: jest.fn((key: string) =>
        key === 'JOBS_INTERVAL_SECONDS' ? 60 : true),
    };
    const outbox = {
      drain: jest.fn(async () => ({ sent: 0, failed: 0, dead: 0 })),
      statusCounts: jest.fn(async () => ({ DEAD_LETTER: 3 })),
    };
    const jobs = new JobsService(
      config as never, prisma as never, outbox as never,
    );
    const warn = jest
      .spyOn(
        (jobs as unknown as { logger: { warn: (m: unknown) => void } })
          .logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(outbox.statusCounts).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls))
      .toContain('outbox_dead_letters_pending');
  });
});
