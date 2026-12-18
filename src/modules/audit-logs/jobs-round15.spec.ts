import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { JobsService } from '../../common/jobs/jobs.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { CareersService } from '../careers/careers.service';
import { EventsService } from '../events/events.facade';
import { ExportsService } from '../exports/exports.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { NotificationsService } from '../notifications/notifications.facade';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import { ReservationsService } from '../reservations/reservations.service';
import { StaffService } from '../staff/staff.service';
import { WaitlistService } from '../waitlist/waitlist.service';

/**
 * Round-15 jobs/scheduler completeness.
 *
 * Defects found & fixed:
 *  D1 payment.duplicate_paid / payment.paid_after_cancel were emitted
 *     with no outbox handler: 5 retries -> dead-letter, guest never
 *     told about the refund. Now notification-mapped.
 *  D2 Built-in cleanup nulled ExportJob.fileUrl BEFORE the
 *     exports.purge-expired domain job ran (cleanup stage precedes
 *     domain jobs), so the purge could never find/delete the PII
 *     file. Cleanup now flips status only; purge owns the pointer.
 *  D3 Export/resume purge deleted the DB pointer/row even when the
 *     storage delete failed, orphaning PII files unretryably.
 *  D4 Gift delivery: expired/disabled scheduled cards stayed
 *     SCHEDULED forever (poison starving take:100), stale PENDING
 *     deliveries were never retried, and a missing recipient was
 *     silently counted as delivered with the row stuck PENDING.
 *  D5 Cleanup never touched code-verification buckets, legacy
 *     refresh tokens, PENDING staff invitations past expiry, SENT
 *     outbox rows (PII/token payloads), or stale RUNNING exports.
 *  D6 A synchronously-throwing job escaped per-job isolation and
 *     aborted the whole tick; an abandoned cleanup could overlap
 *     itself; onModuleInit re-entry leaked intervals and a
 *     destroy->init cycle never ticked again; no tick ran until a
 *     full interval after boot.
 *  D7 A reservation reminder drained late (after seating/cancel)
 *     was still texted to the guest.
 */

type Rec = Record<string, unknown>;
const stub = {} as never;
const configStub = {
  get: jest.fn((key: string) => (key === 'JOBS_INTERVAL_SECONDS' ? 60 : true)),
} as never;

function cleanupPrisma(locked = true) {
  const calls: Array<[string, Rec]> = [];
  const model = (name: string) => ({
    // Round 38B: cleanup selects a batch of ids, then applies by id
    // with the predicate re-checked (assertions below read the
    // predicate off the deleteMany/updateMany call).
    findMany: jest.fn(async (arg: Rec) => {
      calls.push([`${name}.findMany`, arg]);
      return [{ id: `${name}-1` }];
    }),
    deleteMany: jest.fn(async (arg: Rec) => {
      calls.push([`${name}.deleteMany`, arg]);
      return { count: 1 };
    }),
    updateMany: jest.fn(async (arg: Rec) => {
      calls.push([`${name}.updateMany`, arg]);
      return { count: 1 };
    }),
  });
  const prisma: Rec = {
    $transaction: jest.fn(async (arg: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      return (arg as (tx: Rec) => Promise<void>)({
        $queryRaw: async () => [{ locked }],
      });
    }),
    passwordResetToken: model('passwordResetToken'),
    emailVerificationToken: model('emailVerificationToken'),
    idempotencyRecord: model('idempotencyRecord'),
    authSession: model('authSession'),
    exportJob: model('exportJob'),
    codeVerificationAttempt: model('codeVerificationAttempt'),
    refreshToken: model('refreshToken'),
    invitation: model('invitation'),
    staffInvite: model('staffInvite'),
    outboxEvent: model('outboxEvent'),
  };
  return { prisma, calls };
}

function jobsWith(prisma: Rec, drain = jest.fn(async () => ({ sent: 0, failed: 0, dead: 0 }))) {
  const jobs = new JobsService(configStub, prisma as never, { drain } as never);
  return { jobs, drain };
}

// ---------------------------------------------------------- registration
describe('round15 registration completeness', () => {
  it('every domain service registers its job(s) on the shared JobsService', () => {
    const { prisma } = cleanupPrisma();
    const jobs = new JobsService(configStub, prisma as never, stub);
    const outbox = new OutboxService(prisma as never);
    const services = [
      new GiftCardsService(prisma as never, configStub, stub, stub, outbox, jobs),
      new LoyaltyService(prisma as never, jobs, outbox),
      new EventsService(prisma as never, stub, jobs),
      new CareersService(prisma as never, stub, jobs),
      new NotificationsService(prisma as never, stub, stub, outbox, jobs),
      new ExportsService(prisma as never, stub, jobs),
      new ReservationsService(prisma as never, stub, outbox, jobs),
      new WaitlistService(prisma as never, outbox, jobs),
      new OrdersService(prisma as never, stub, configStub, outbox, jobs),
      // Round 39B: stale payment/refund reconciliation job.
      new PaymentsService(prisma as never, stub, configStub, outbox, jobs),
      new StaffService(prisma as never, stub, configStub, outbox),
    ];
    for (const s of services) s.onModuleInit();
    expect(jobs.registeredJobNames()).toEqual([
      'careers.purge-expired-resumes',
      'events.expire-payment-holds',
      'exports.purge-expired',
      'gift-cards.delivery-resend',
      'gift-cards.scheduled-delivery',
      'loyalty.birthday-rewards',
      'notifications.flush-queued',
      'orders.expire-unpaid',
      'payments.reconcile-stale',
      'reservations.expire-holds',
      'waitlist.expire',
    ]);
    expect(jobs.status().registeredJobs).toEqual(jobs.registeredJobNames());
  });

  it('every emitted outbox event type has a registered handler (D1)', () => {
    const { prisma } = cleanupPrisma();
    const jobs = new JobsService(configStub, prisma as never, stub);
    const outbox = new OutboxService(prisma as never);
    const services = [
      new GiftCardsService(prisma as never, configStub, stub, stub, outbox, jobs),
      new LoyaltyService(prisma as never, jobs, outbox),
      new NotificationsService(prisma as never, stub, stub, outbox, jobs),
      // Round 45B: orders owns the order.refund_requested handler.
      new OrdersService(prisma as never, stub, configStub, outbox, jobs),
      new ReservationsService(prisma as never, stub, outbox, jobs),
      new StaffService(prisma as never, stub, configStub, outbox),
    ];
    for (const s of services) s.onModuleInit();

    // Scan production sources for emitted event types.
    const srcRoot = join(__dirname, '..', '..');
    const emitted = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts')) {
          const text = readFileSync(full, 'utf8');
          for (const m of text.matchAll(/eventType:\s*'([a-z][a-z0-9_.-]*)'/g)) {
            emitted.add(m[1]!);
          }
          for (const m of text.matchAll(
            /(?:_EVENT|STAFF_INVITED_EVENT)\s*=\s*'([a-z][a-z0-9_.-]*)'/g,
          )) {
            emitted.add(m[1]!);
          }
        }
      }
    };
    walk(srcRoot);
    expect(emitted.size).toBeGreaterThan(20);
    const handled = new Set(outbox.registeredEventTypes());
    const unhandled = [...emitted].filter((e) => !handled.has(e)).sort();
    expect(unhandled).toEqual([]);
    // The two D1 events specifically:
    expect(handled.has('payment.duplicate_paid')).toBe(true);
    expect(handled.has('payment.paid_after_cancel')).toBe(true);
  });

  it('registering a different job under an existing name replaces, visibly', async () => {
    const { prisma } = cleanupPrisma();
    const { jobs } = jobsWith(prisma);
    const first = jest.fn(async () => undefined);
    const second = jest.fn(async () => undefined);
    jobs.register('domain', first);
    jobs.register('domain', second);
    expect(jobs.registeredJobNames()).toEqual(['domain']);
    await jobs.tick();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------- advisory lock + rerun
describe('round15 advisory lock, idempotent rerun, isolation', () => {
  it('locked-out tick runs no drain, no cleanup, no jobs', async () => {
    const { prisma, calls } = cleanupPrisma(false);
    const { jobs, drain } = jobsWith(prisma);
    const job = jest.fn(async () => undefined);
    jobs.register('domain', job);
    await expect(jobs.tick()).resolves.toBe('locked-out');
    await expect(jobs.tick()).resolves.toBe('locked-out');
    expect(drain).not.toHaveBeenCalled();
    expect(job).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(jobs.status().ticksLockedOut).toBe(2);
  });

  it('cleanup predicates cover tokens/code-attempts/invites/outbox and rerun identically (D2/D5)', async () => {
    const { prisma, calls } = cleanupPrisma();
    const { jobs } = jobsWith(prisma);
    await expect(jobs.tick()).resolves.toBe('ran');
    const firstRun = JSON.stringify(calls.map(([n]) => n));
    const byName = new Map(calls);
    // Export pointer preserved for the purge job (D2).
    const exportFlip = calls.find(
      ([n, a]) => n === 'exportJob.updateMany' && JSON.stringify(a).includes('COMPLETED'),
    );
    expect(exportFlip?.[1].data).toEqual({ status: 'EXPIRED' });
    // Stale RUNNING exports failed.
    expect(
      calls.some(([n, a]) => n === 'exportJob.updateMany' && JSON.stringify(a).includes('RUNNING')),
    ).toBe(true);
    for (const name of [
      'passwordResetToken.deleteMany',
      'emailVerificationToken.deleteMany',
      'idempotencyRecord.deleteMany',
      'authSession.deleteMany',
      'codeVerificationAttempt.deleteMany',
      'refreshToken.deleteMany',
      'invitation.updateMany',
      'outboxEvent.deleteMany',
    ]) {
      expect(byName.has(name)).toBe(true);
    }
    expect(JSON.stringify(byName.get('codeVerificationAttempt.deleteMany'))).toContain('resetAt');
    expect(byName.get('invitation.updateMany')?.data).toEqual({
      status: 'EXPIRED',
    });
    expect(JSON.stringify(byName.get('outboxEvent.deleteMany'))).toContain('SENT');
    // Idempotent rerun: same stage set, no error.
    calls.length = 0;
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(JSON.stringify(calls.map(([n]) => n))).toBe(firstRun);
  });

  it('a synchronously-throwing job does not abort later jobs (D6)', async () => {
    const { prisma } = cleanupPrisma();
    const { jobs } = jobsWith(prisma);
    const later = jest.fn(async () => undefined);
    jobs.register('sync-throw', () => {
      throw new Error('sync boom');
    });
    jobs.register('later', later);
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(later).toHaveBeenCalledTimes(1);
    // And it can run (and fail) again next tick: not stuck in-flight.
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(later).toHaveBeenCalledTimes(2);
  });

  it('one failing job does not skip the rest; rerun is clean', async () => {
    const { prisma } = cleanupPrisma();
    const { jobs } = jobsWith(prisma);
    const bad = jest.fn(async () => undefined).mockRejectedValueOnce(new Error('boom'));
    const good = jest.fn(async () => undefined);
    jobs.register('bad', bad);
    jobs.register('good', good);
    await jobs.tick();
    await jobs.tick();
    expect(bad).toHaveBeenCalledTimes(2);
    expect(good).toHaveBeenCalledTimes(2);
  });

  it('onModuleInit is idempotent and destroy->init ticks again (D6)', async () => {
    const { prisma } = cleanupPrisma();
    const { jobs, drain } = jobsWith(prisma);
    jobs.onModuleInit();
    jobs.onModuleInit(); // must not leak a second interval
    await jobs.onModuleDestroy();
    await expect(jobs.tick()).resolves.toBe('stopping');
    jobs.onModuleInit();
    // Initial tick fires without waiting the full interval.
    await new Promise((r) => setTimeout(r, 1_200));
    expect(drain).toHaveBeenCalled();
    await jobs.onModuleDestroy();
  }, 15_000);
});

// ------------------------------------------------------------- dead letter
describe('round15 outbox dead-letter lifecycle', () => {
  function outboxHarness() {
    const event: Rec = {
      id: 'evt1',
      aggregateType: 'Order',
      aggregateId: 'o1',
      eventType: 'x.y',
      payload: { secret: 'do-not-list', code: 'EO-ORD-1' },
      status: 'PENDING',
      attempts: 4,
      availableAt: new Date(0),
      processedAt: null,
      lastError: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    let claimable = true;
    const prisma: Rec = {
      $transaction: jest.fn(async (arg: unknown) => {
        if (typeof arg === 'function') {
          return (arg as (tx: Rec) => Promise<unknown>)({
            $queryRaw: async () => (claimable ? [{ id: 'evt1', dbNow: new Date() }] : []),
            outboxEvent: {
              updateMany: jest.fn(async (arg: { data: Rec }) => {
                Object.assign(event, arg.data);
                return { count: 1 };
              }),
              findMany: jest.fn(async () => [{ ...event }]),
              findUnique: jest.fn(async () => ({ ...event })),
            },
            auditLog: { create: jest.fn(async () => ({})) },
          });
        }
        return Promise.all(arg as Promise<unknown>[]);
      }),
      outboxEvent: {
        updateMany: jest.fn(async (arg: { data: Rec }) => {
          Object.assign(event, arg.data);
          if (event.status !== 'PENDING') claimable = false;
          return { count: 1 };
        }),
        findMany: jest.fn(async () => (event.status === 'DEAD_LETTER' ? [{ ...event }] : [])),
        count: jest.fn(async () => (event.status === 'DEAD_LETTER' ? 1 : 0)),
        groupBy: jest.fn(async () => [{ status: event.status, _count: { _all: 1 } }]),
      },
    };
    return { prisma, event, setClaimable: (v: boolean) => (claimable = v) };
  }

  it('poison event dead-letters, lists without payload, retry re-queues and then sends', async () => {
    const { prisma, event, setClaimable } = outboxHarness();
    const service = new OutboxService(prisma as never);
    const handler = jest
      .fn(async () => undefined)
      .mockRejectedValueOnce(new Error('provider down'));
    service.registerHandler('x.y', handler);

    await expect(service.drain(1)).resolves.toMatchObject({ dead: 1 });
    expect(event.status).toBe('DEAD_LETTER');
    expect(event.attempts).toBe(5);

    const { items, total } = await service.listDeadLetters(10);
    expect(total).toBe(1);
    expect(JSON.stringify(items)).not.toContain('do-not-list');

    // Retry while still dead-lettered: CAS back to PENDING, attempts reset.
    setClaimable(false);
    await expect(service.retryDeadLetter('evt1', 'admin1')).resolves.toMatchObject({
      status: 'PENDING',
    });
    expect(event.attempts).toBe(0);

    setClaimable(true);
    await expect(service.drain(1)).resolves.toMatchObject({ sent: 1 });
    expect(event.status).toBe('SENT');
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('retrying a non-dead-letter event conflicts (no double-queue)', async () => {
    const { prisma, event } = outboxHarness();
    event.status = 'PENDING';
    const service = new OutboxService(prisma as never);
    await expect(service.retryDeadLetter('evt1', 'a')).rejects.toMatchObject({
      status: 409,
    });
  });
});

// ------------------------------------------------------------ cleanup jobs
describe('round15 export/resume purge retry safety (D3)', () => {
  it('export purge keeps fileUrl when delete fails; rerun retries only it', async () => {
    const rows = [
      { id: 'e1', fileUrl: 'exports/e1.csv' },
      { id: 'e2', fileUrl: 'exports/e2.csv' },
    ];
    let remaining = [...rows];
    const updateMany = jest.fn(async (arg: { where: { id: { in: string[] } } }) => {
      remaining = remaining.filter((r) => !arg.where.id.in.includes(r.id));
      return { count: arg.where.id.in.length };
    });
    const prisma: Rec = {
      exportJob: {
        findMany: jest.fn(async () => [...remaining]),
        updateMany,
      },
    };
    const del = jest
      .fn(async (key: string) => {
        if (key.includes('e2')) throw new Error('disk busy');
      })
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(async () => {
        throw new Error('disk busy');
      })
      .mockImplementation(async () => undefined);
    const service = new ExportsService(prisma as never, { delete: del } as never);
    await expect(service.purgeExpiredExports(new Date())).resolves.toBe(1);
    expect(updateMany.mock.calls[0]![0].where.id.in).toEqual(['e1']);
    // Rerun: e2 still findable (pointer kept) and now purged.
    await expect(service.purgeExpiredExports(new Date())).resolves.toBe(1);
    expect(remaining).toEqual([]);
    // Third run: nothing left, idempotent.
    await expect(service.purgeExpiredExports(new Date())).resolves.toBe(0);
  });

  it('resume purge keeps the asset row when file delete fails', async () => {
    const asset = { id: 'a1', publicId: 'resumes/a1.pdf', deletedAt: new Date() };
    let present = true;
    const prisma: Rec = {
      // Round 37C: purgeable assets come from the NOT EXISTS query.
      $queryRaw: jest.fn(async () => (present ? [asset] : [])),
      jobApplication: {
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 0 })),
        count: jest.fn(async () => 0),
      },
      uploadAsset: {
        findMany: jest.fn(async () => (present ? [asset] : [])),
        delete: jest.fn(async () => {
          present = false;
          return asset;
        }),
      },
    };
    const del = jest.fn(async () => undefined).mockRejectedValueOnce(new Error('disk busy'));
    const service = new CareersService(prisma as never, { delete: del } as never);
    await expect(service.purgeExpiredResumes(new Date())).resolves.toMatchObject({
      purgedAssets: 0,
    });
    expect(present).toBe(true); // row kept for retry
    await expect(service.purgeExpiredResumes(new Date())).resolves.toMatchObject({
      purgedAssets: 1,
    });
    await expect(service.purgeExpiredResumes(new Date())).resolves.toMatchObject({
      purgedAssets: 0,
    });
  });
});

describe('round15 gift-card delivery jobs (D4)', () => {
  const giftConfig = {
    get: jest.fn(() => 'test-secret-at-least-32-characters-long'),
  } as never;

  function giftService(prisma: Rec, email: Rec) {
    return new GiftCardsService(prisma as never, giftConfig, email as never, stub, stub, stub);
  }

  it('deliverDue terminally fails a poison (expired) delivery and still delivers later ones', async () => {
    const expiredCard = {
      id: 'gc-expired',
      code: 'EO-GIFT-1',
      status: 'ACTIVE',
      balanceCents: 5000,
      initialAmountCents: 5000,
      scheduledAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() - 1000),
      deliveryMethod: 'EMAIL_SCHEDULED',
      recipientName: 'R',
      recipientEmail: 'r@example.com',
      buyerEmail: 'b@example.com',
      senderName: 'S',
      message: null,
    };
    const goodCard = {
      ...expiredCard,
      id: 'gc-good',
      code: 'EO-GIFT-2',
      expiresAt: new Date(Date.now() + 86_400_000),
    };
    const deliveries = [
      { id: 'd1', giftCardId: 'gc-expired', giftCard: expiredCard },
      { id: 'd2', giftCardId: 'gc-good', giftCard: goodCard },
    ];
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const prisma: Rec = {
      giftCardDelivery: {
        findMany: jest.fn(async () => deliveries),
        findFirst: jest.fn(async () => ({
          id: 'd2',
          recipientEmail: 'r@example.com',
          status: 'PENDING',
        })),
        update: jest.fn(async () => ({})),
        updateMany,
      },
      $transaction: jest.fn(async (cb: (tx: Rec) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [{ id: 'x' }]),
          giftCard: {
            findUnique: jest.fn(async (arg: { where: { id: string } }) =>
              arg.where.id === 'gc-expired' ? expiredCard : goodCard,
            ),
            update: jest.fn(async () => goodCard),
          },
          giftCardDelivery: {
            findFirst: jest.fn(async () => ({ id: 'd2', status: 'SCHEDULED' })),
            update: jest.fn(async () => ({})),
            create: jest.fn(async () => ({ id: 'd2' })),
          },
        }),
      ),
    };
    const email = { send: jest.fn(async () => ({ providerRef: 'm1' })) };
    const service = giftService(prisma, email);
    await expect(service.deliverDue(new Date())).resolves.toEqual({
      delivered: 1,
    });
    expect(email.send).toHaveBeenCalledTimes(1);
    // Poison row moved out of SCHEDULED with the terminal marker.
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'd1', status: 'SCHEDULED' },
        data: expect.objectContaining({
          status: 'FAILED',
          error: expect.stringContaining('not-deliverable:'),
        }),
      }),
    );
  });

  it('resend job query includes stale PENDING and excludes terminal rows', async () => {
    const findMany = jest.fn(async (_arg: Rec) => []);
    const service = giftService({ giftCardDelivery: { findMany } }, { send: jest.fn() });
    await expect(service.resendFailedDeliveries(new Date())).resolves.toEqual({
      resent: 0,
    });
    const where = (findMany.mock.calls[0]![0] as Rec).where as Rec;
    expect(where.status).toEqual({ in: ['FAILED', 'PENDING'] });
    expect(JSON.stringify(where.OR)).toContain('not-deliverable:');
  });

  it('delivery with no recipient fails visibly instead of counting as delivered', async () => {
    const card = {
      id: 'gc1',
      code: 'EO-GIFT-3',
      status: 'ACTIVE',
      balanceCents: 100,
      initialAmountCents: 100,
      scheduledAt: null,
      expiresAt: new Date(Date.now() + 86_400_000),
      deliveryMethod: 'EMAIL_NOW',
      recipientName: null,
      recipientEmail: null,
      buyerEmail: null,
      senderName: null,
      message: null,
    };
    const deliveryUpdate = jest.fn(async () => ({}));
    const prisma: Rec = {
      giftCardDelivery: {
        findFirst: jest.fn(async () => ({
          id: 'd1',
          recipientEmail: null,
          status: 'PENDING',
        })),
        update: deliveryUpdate,
      },
      $transaction: jest.fn(async (cb: (tx: Rec) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => [{ id: 'gc1' }]),
          giftCard: {
            findUnique: jest.fn(async () => card),
            update: jest.fn(async () => card),
          },
          giftCardDelivery: {
            findFirst: jest.fn(async () => ({ id: 'd1', status: 'FAILED' })),
            update: jest.fn(async () => ({})),
            create: jest.fn(async () => ({ id: 'd1' })),
          },
        }),
      ),
    };
    const email = { send: jest.fn(async () => ({})) };
    const service = giftService(prisma, email);
    await expect(service.deliverWithFreshSecret('gc1')).rejects.toThrow(/no recipient/i);
    expect(email.send).not.toHaveBeenCalled();
    expect(deliveryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });
});

describe('round15 hold/waitlist expiry idempotent rerun', () => {
  it('reservation hold expiry: second sweep expires nothing, one notification', async () => {
    let stale = [{ id: 'r1', code: 'EO-RES-1', version: 1 }];
    const enqueue = jest.fn(async (_tx: unknown, _p: Rec) => undefined);
    const tx: Rec = {
      reservation: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservationTable: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservationStatusHistory: { create: jest.fn(async () => ({})) },
      outboxEvent: {
        deleteMany: jest.fn(async () => ({ count: 1 })),
        create: jest.fn(async () => ({})),
        findMany: jest.fn(async () => []),
      },
      payment: { findMany: jest.fn(async () => []) },
    };
    const prisma: Rec = {
      reservation: {
        findMany: jest.fn(async () => {
          const rows = stale;
          stale = [];
          return rows;
        }),
      },
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const service = new ReservationsService(
      prisma as never,
      stub,
      { enqueue, registerHandler: jest.fn() } as never,
      stub,
    );
    await expect(service.expireHolds(new Date())).resolves.toEqual({ expired: 1 });
    await expect(service.expireHolds(new Date())).resolves.toEqual({ expired: 0 });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![1]).toMatchObject({
      eventType: 'reservation.hold_expired',
    });
  });

  it('waitlist expiry: second sweep expires nothing, one notification', async () => {
    let stale = [{ id: 'w1', guestName: 'G', guestPhone: '555' }];
    const enqueue = jest.fn(async (_tx: unknown, _p: Rec) => undefined);
    const tx: Rec = {
      waitlistEntry: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma: Rec = {
      waitlistEntry: {
        findMany: jest.fn(async () => {
          const rows = stale;
          stale = [];
          return rows;
        }),
      },
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const service = new WaitlistService(prisma as never, { enqueue } as never, stub);
    await expect(service.expireStale(new Date())).resolves.toEqual({ expired: 1 });
    await expect(service.expireStale(new Date())).resolves.toEqual({ expired: 0 });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('round15 reservation reminder guard (D7)', () => {
  function notifications(reservation: Rec | null) {
    const sms = { send: jest.fn(async () => ({ providerRef: 's1' })) };
    const email = { send: jest.fn(async () => ({ providerRef: 'e1' })) };
    const prisma: Rec = {
      reservation: { findUnique: jest.fn(async () => reservation) },
      siteSetting: { findUnique: jest.fn(async () => null) },
      notificationTemplate: { findFirst: jest.fn(async () => null) },
      notificationLog: { create: jest.fn(async () => ({ id: 'n1' })) },
      customerProfile: { findFirst: jest.fn(async () => null) },
      user: { findFirst: jest.fn(async () => null) },
      consentRecord: { findFirst: jest.fn(async () => null) },
    };
    const service = new NotificationsService(
      prisma as never,
      email as never,
      sms as never,
      stub,
      stub,
    );
    return { service, sms };
  }
  const payload = (startsAt: Date): Rec => ({
    reservationId: 'r1',
    code: 'EO-RES-1',
    guestName: 'G',
    guestPhone: '+15551234567',
    guestEmail: 'g@example.com',
    partySize: 2,
    startsAt: startsAt.toISOString(),
  });

  it('late-drained reminder (seating already passed) is not sent', async () => {
    const past = new Date(Date.now() - 3_600_000);
    const { service, sms } = notifications({
      status: 'CONFIRMED',
      startsAt: past,
    });
    await service.handleOutboxEvent('reservation.reminder', 'Reservation', 'r1', payload(past));
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('reminder for a cancelled reservation is not sent', async () => {
    const future = new Date(Date.now() + 3_600_000);
    const { service, sms } = notifications({
      status: 'CANCELLED',
      startsAt: future,
    });
    await service.handleOutboxEvent('reservation.reminder', 'Reservation', 'r1', payload(future));
    expect(sms.send).not.toHaveBeenCalled();
  });
});
