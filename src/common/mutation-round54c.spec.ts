/**
 * Round 54C: mutation/adversarial pass on the round 47–53 surfaces
 * (media purge, order/deposit/loyalty payload distrust, retention,
 * sweep fairness, anchored clock, notification PII/consent).
 *
 * 22 mutants were applied one at a time against the targeted
 * suites: 17 killed, 5 survived (M05 media repoint guard, M09
 * deposit prior-pending, M11 order pending netting, M12 backfill
 * DEAD_LETTER block, M21 consent withdrawnAt). The survivors were
 * mock-fidelity gaps — the targeted fakes ignored the mutated
 * query predicate — so the killing tests below use fakes that
 * honour the where/include shapes Prisma would.
 *
 * The adversarial arm found two real defects, fixed alongside:
 *  1. Handler aggregate mismatch: deposit refund/intent/forfeit,
 *     order refund, notification aggregate derivation/reminder/
 *     payment-alert and payment.succeeded all let a payload id
 *     naming another guest's row win over the event aggregateId
 *     every creation site sets. The aggregate is now authority.
 *  2. Forfeit-ledger amount shape: a negative/fractional/NaN
 *     amountCents on a deposit_forfeited outbox row inflated the
 *     refundable excess into the held portion (and the loyalty
 *     earn basis past captured). Only positive integer cents —
 *     the only shape enqueueForfeit writes — now count.
 */
import { Logger } from '@nestjs/common';
import { LoyaltyService } from '../modules/loyalty/loyalty.service';
import {
  MEDIA_DELETED_ASSET_GRACE_MS,
  MediaService,
} from '../modules/media/media.service';
import { NotificationsDeliveryService } from '../modules/notifications/notifications-delivery.service';
import { NotificationsOutboxService } from '../modules/notifications/notifications-outbox.service';
import {
  ORDER_REFUND_BACKFILL_MIN_AGE_MS,
  OrderRefundService,
} from '../modules/orders/order-refund.service';
import { OrdersService } from '../modules/orders/orders.service';
import { ReservationDepositService } from '../modules/reservations/reservation-deposit.service';
import { ReservationsService } from '../modules/reservations/reservations.service';

type Rec = Record<string, unknown>;
const NOW = new Date('2026-12-18T12:00:00Z');

/** Faithful-enough Prisma where evaluation for the shapes used here. */
function matches(row: Rec, where: Rec): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Rec[]).some((sub) => matches(row, sub));
    const value = row[key];
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date) {
      return value instanceof Date && value.getTime() === cond.getTime();
    }
    if (typeof cond === 'object') {
      const c = cond as Rec;
      if (Array.isArray(c.in)) return c.in.includes(value);
      if ('not' in c) return value !== c.not;
      for (const op of ['lt', 'lte', 'gt', 'gte'] as const) {
        if (c[op] instanceof Date) {
          if (!(value instanceof Date)) return false;
          const a = value.getTime();
          const b = (c[op] as Date).getTime();
          return op === 'lt' ? a < b : op === 'lte' ? a <= b
            : op === 'gt' ? a > b : a >= b;
        }
      }
      throw new Error(`unsupported condition ${JSON.stringify(c)}`);
    }
    return value === cond;
  });
}

// ------------------------------------------------------------ M05 media
describe('round54C M05: media purge row-delete re-asserts the pointer', () => {
  it('a row repointed between selection and hard-delete is left alone', async () => {
    const rows: Rec[] = [{
      id: 'repointed',
      publicId: 'media/old.jpg',
      deletedAt: new Date(NOW.getTime() - MEDIA_DELETED_ASSET_GRACE_MS - 60_000),
      credit: null,
    }];
    const prisma: Rec = {
      uploadAsset: {
        findMany: jest.fn(async (args: Rec) => {
          let out = rows.filter((r) => matches(r, (args.where ?? {}) as Rec));
          if (typeof args.take === 'number') out = out.slice(0, args.take);
          return out.map((r) => ({ ...r }));
        }),
        deleteMany: jest.fn(async (args: Rec) => {
          const before = rows.length;
          for (let i = rows.length - 1; i >= 0; i--) {
            if (matches(rows[i]!, args.where as Rec)) rows.splice(i, 1);
          }
          return { count: before - rows.length };
        }),
      },
    };
    const storage = {
      delete: jest.fn(async () => {
        // Concurrent writer repoints the row at a new file while
        // the sweep deletes the old one.
        rows[0]!.publicId = 'media/new.jpg';
      }),
    };
    const service = new MediaService(
      prisma as never, storage as never, { get: () => 10 } as never,
      { register: jest.fn() } as never,
    );
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({ purged: 0, skippedChanged: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.publicId).toBe('media/new.jpg');
  });

  it('M01: grace boundary is strict under an lte-honouring fake', async () => {
    // The 47B fake rejects the lte shape outright, so its M01
    // kill was partly a mock-shape throw; this fake evaluates
    // lte faithfully and the boundary itself must do the work.
    const rows: Rec[] = [{
      id: 'edge',
      publicId: 'media/edge.jpg',
      deletedAt: new Date(NOW.getTime() - MEDIA_DELETED_ASSET_GRACE_MS),
      credit: null,
    }];
    const prisma: Rec = {
      uploadAsset: {
        findMany: jest.fn(async (args: Rec) => {
          let out = rows.filter((r) => matches(r, (args.where ?? {}) as Rec));
          if (typeof args.take === 'number') out = out.slice(0, args.take);
          return out.map((r) => ({ ...r }));
        }),
        deleteMany: jest.fn(async () => ({ count: 0 })),
      },
    };
    const service = new MediaService(
      prisma as never,
      { delete: jest.fn(async () => undefined) } as never,
      { get: () => 10 } as never,
      { register: jest.fn() } as never,
    );
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({ scanned: 0, purged: 0 });
    expect(rows).toHaveLength(1);
  });
});

// ------------------------------------------- M09/M11 pending netting
function depositRig(opts: {
  status?: string;
  depositRequiredCents?: number;
  forfeitAmounts?: unknown[];
}) {
  const payments = [{
    id: 'pay-1',
    amountCents: 10_000,
    refunds: [{
      amountCents: 2000,
      status: 'PENDING',
      idempotencyKey: 'scoped:reservation-refund:res-1:modify:v4:pay-1',
    }],
  }];
  const refund = jest.fn(async (paymentId: string, dto: Rec) => {
    payments[0]!.refunds.push({
      amountCents: dto.amountCents as number,
      status: 'SUCCEEDED',
      idempotencyKey: `scoped:${dto.idempotencyKey as string}`,
    });
    return { refundId: 're-1', paymentId, amountCents: dto.amountCents, status: 'SUCCEEDED' };
  });
  const allRefunds = () => payments.flatMap((p) => p.refunds.map((r) => ({ ...r })));
  const prisma: Rec = {
    reservation: {
      findUnique: jest.fn(async () => ({
        status: opts.status ?? 'CONFIRMED',
        depositRequiredCents: opts.depositRequiredCents ?? 6000,
        cancelReason: null,
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    payment: {
      findMany: jest.fn(async (arg: Rec) => {
        const wanted = (((arg.select as Rec)?.refunds as Rec)?.where as Rec)
          ?.status as Rec | string | undefined;
        const statuses = typeof wanted === 'string'
          ? [wanted] : ((wanted?.in as string[] | undefined) ?? []);
        return payments.map((p) => ({
          ...p, refunds: p.refunds.filter((r) => statuses.includes(r.status)),
        }));
      }),
    },
    refund: {
      // Faithful: honour status + idempotency contains exactly.
      findMany: jest.fn(async (arg: Rec) => {
        const where = arg.where as Rec;
        return allRefunds().filter((r) => {
          const status = where.status as Rec | string | undefined;
          const statuses = typeof status === 'string'
            ? [status] : ((status?.in as string[] | undefined) ?? [r.status]);
          if (!statuses.includes(r.status)) return false;
          const contains = (where.idempotencyKey as Rec | undefined)
            ?.contains as string | undefined;
          return !contains || r.idempotencyKey.includes(contains);
        });
      }),
      count: jest.fn(async () => 0),
    },
    outboxEvent: {
      create: jest.fn(async () => ({ id: 'evt' })),
      findMany: jest.fn(async () =>
        (opts.forfeitAmounts ?? []).map((amountCents) => ({
          payload: { reservationId: 'res-1', amountCents },
        }))),
    },
  };
  const service = new ReservationDepositService(
    prisma as never, { refund } as never, {} as never, new Logger('54c'),
  );
  return { service, refund };
}

describe('round54C M09: deposit prior-pending slice counts toward the episode', () => {
  it('held 6000, prior PENDING 2000 under the base: another 2000 still refunds', async () => {
    const r = depositRig({});
    // excess = 10_000 - 2_000 pending - 6_000 held = 2_000; the
    // slice loop is handed prior + excess so its already-refunded
    // subtraction leaves exactly the excess. Dropping PENDING from
    // the prior query strands this 2_000 (event marked SENT).
    await r.service.processDepositRefund({
      reservationId: 'res-1',
      idempotencyKey: 'reservation-refund:res-1:modify:v4',
    });
    expect(r.refund).toHaveBeenCalledTimes(1);
    expect((r.refund.mock.calls[0]![1] as Rec).amountCents).toBe(2000);
  });

  it('forfeit ledger: negative/fractional/NaN amounts never inflate the excess', async () => {
    const r = depositRig({
      forfeitAmounts: [-4000, 0.5, Number.NaN, '3000', 1000],
    });
    // Only the honest 1_000 counts:
    // excess = 10_000 - 2_000 pending - 1_000 forfeit - 6_000 held.
    await r.service.processDepositRefund({
      reservationId: 'res-1',
      idempotencyKey: 'reservation-refund:res-1:modify:v4',
    });
    expect(r.refund).toHaveBeenCalledTimes(1);
    expect((r.refund.mock.calls[0]![1] as Rec).amountCents).toBe(1000);
  });
});

describe('round54C M11: order refund nets provider-PENDING slices', () => {
  it('fully pending-covered captured payment is not refunded again', async () => {
    const refund = jest.fn(async () => ({ status: 'SUCCEEDED' }));
    const orderUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const captured = [{
      id: 'pay-1', status: 'PARTIALLY_REFUNDED', amountCents: 3000,
      refunds: [{ amountCents: 3000, status: 'PENDING' }],
    }];
    const prisma: Rec = {
      order: {
        findUnique: jest.fn(async () => ({ status: 'CANCELLED', cancelReason: null })),
        update: jest.fn(async () => ({})),
        updateMany: orderUpdateMany,
      },
      payment: {
        // Faithful: honour the refunds status filter (round 55C:
        // nested under select, was include).
        findMany: jest.fn(async (arg: Rec) => {
          const wanted = (((arg.select as Rec)?.refunds as Rec)?.where as Rec)
            ?.status as Rec;
          const statuses = wanted.in as string[];
          return captured.map((p) => ({
            ...p, refunds: p.refunds.filter((x) => statuses.includes(x.status)),
          }));
        }),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
    };
    const service = new OrderRefundService(
      prisma as never, { refund } as never, new Logger('54c'),
    );
    const result = await service.processOrderRefund({ orderId: 'o1' });
    expect(refund).not.toHaveBeenCalled();
    expect(result.refundPending).toBe(true);
    expect(orderUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { refundStatus: 'REFUND_PENDING' },
    }));
  });
});

// -------------------------------------- M12/M13 backfill block + age
describe('round54C M12/M13: backfill DEAD_LETTER block and strict age gate', () => {
  it('dead-lettered order stays blocked; exactly-min-age order waits a tick', async () => {
    const aged = (id: string, ageMs: number): Rec => ({
      id,
      status: 'CANCELLED',
      refundStatus: 'REFUND_FAILED',
      cancelledAt: new Date(NOW.getTime() - ageMs),
      payments: [{
        id: `p-${id}`, purpose: 'ORDER', status: 'PAID',
        amountCents: 3000, refunds: [],
      }],
    });
    const rows = [
      aged('dead', ORDER_REFUND_BACKFILL_MIN_AGE_MS + 3_600_000),
      aged('exact', ORDER_REFUND_BACKFILL_MIN_AGE_MS),
      aged('older', ORDER_REFUND_BACKFILL_MIN_AGE_MS + 60_000),
    ];
    const events = [{
      aggregateId: 'dead', status: 'DEAD_LETTER',
      eventType: 'order.refund_requested',
    }];
    const enqueued: string[] = [];
    const prisma: Rec = {
      order: {
        findMany: jest.fn(async (args: Rec) => {
          const where = args.where as Rec;
          let out = rows.filter((r) => {
            const { payments: _p, ...scalars } = r;
            if (!matches(scalars, {
              status: where.status,
              refundStatus: where.refundStatus,
              cancelledAt: where.cancelledAt,
              ...(where.OR ? { OR: where.OR } : {}),
            })) return false;
            const some = (where.payments as Rec).some as Rec;
            return (r.payments as Rec[]).some((p) => matches(p, some));
          });
          out = [...out].sort((a, b) =>
            (a.cancelledAt as Date).getTime() - (b.cancelledAt as Date).getTime()
            || String(a.id).localeCompare(String(b.id)));
          return out.slice(0, args.take as number);
        }),
      },
      outboxEvent: {
        // Faithful: honour the status filter.
        findMany: jest.fn(async (args: Rec) => {
          const where = args.where as Rec;
          return events.filter((e) => matches(e, where));
        }),
        create: jest.fn(async (args: Rec) => {
          enqueued.push((args.data as Rec).aggregateId as string);
          return {};
        }),
      },
    };
    const service = new OrderRefundService(
      prisma as never, { refund: jest.fn() } as never, new Logger('54c'),
    );
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(1);
    expect(enqueued).toEqual(['older']);
  });
});

// ------------------------------------------------------- M21 consent
describe('round54C M21: withdrawn consent record denies even when granted', () => {
  const serviceWith = (record: Rec | null) => new NotificationsDeliveryService(
    {
      consentRecord: { findFirst: jest.fn(async () => record) },
      customerProfile: { findUnique: jest.fn(async () => null) },
    } as never,
    {} as never,
    {} as never,
  );

  it('granted + withdrawnAt set: no marketing, no transactional', async () => {
    const service = serviceWith({ granted: true, withdrawnAt: NOW });
    await expect(service.hasConsent({
      email: 'ada@example.com', channel: 'EMAIL', marketing: true,
    })).resolves.toBe(false);
    await expect(service.hasConsent({
      email: 'ada@example.com', channel: 'EMAIL',
    })).resolves.toBe(false);
  });

  it('granted + not withdrawn still consents (control)', async () => {
    const service = serviceWith({ granted: true, withdrawnAt: null });
    await expect(service.hasConsent({
      email: 'ada@example.com', channel: 'EMAIL', marketing: true,
    })).resolves.toBe(true);
  });
});

// ------------------------------------------- loyalty ledger poisoning
describe('round54C: loyalty earn basis ignores poisoned forfeit amounts', () => {
  it('negative ledger row does not inflate points past captured', async () => {
    const handlers = new Map<string, (event: Rec) => Promise<void>>();
    const txCreate = jest.fn(async (_arg: Rec) => ({}));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      loyaltyAccount: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 'la1', userId: 'u-real', pointsBalance: 100,
          lifetimePoints: 100, tier: 'MEMBER',
        })),
        update: jest.fn(async () => ({})),
      },
      loyaltyTransaction: {
        findFirst: jest.fn(async () => null),
        create: txCreate,
      },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (fn: (t: Rec) => Promise<unknown>) => fn(tx)),
      siteSetting: { findUnique: jest.fn(async () => null) },
      reservation: {
        findUnique: jest.fn(async () => ({ status: 'COMPLETED', userId: 'u-real' })),
      },
      payment: {
        findMany: jest.fn(async () => [{ amountCents: 15_000, refunds: [] }]),
      },
      outboxEvent: {
        findMany: jest.fn(async () => [
          { payload: { reservationId: 'r1', amountCents: -5000 } },
          { payload: { reservationId: 'r1', amountCents: 3000 } },
        ]),
      },
      loyaltyAccount: {
        findUnique: jest.fn(async () => ({
          id: 'la1', userId: 'u-real', pointsBalance: 100,
          lifetimePoints: 100, tier: 'MEMBER',
        })),
      },
    };
    const service = new LoyaltyService(
      prisma as never,
      { register: jest.fn() } as never,
      {
        registerHandler: (type: string, fn: (event: Rec) => Promise<void>) => {
          handlers.set(type, fn);
        },
      } as never,
    );
    service.onModuleInit();
    await handlers.get('loyalty.earn_reservation')!({
      id: 'e1', aggregateType: 'Reservation', aggregateId: 'r1',
      eventType: 'loyalty.earn_reservation', payload: { reservationId: 'r1' },
    });
    // Basis = 15_000 captured - 3_000 honest forfeit = 12_000c.
    expect(txCreate).toHaveBeenCalledTimes(1);
    expect((txCreate.mock.calls[0]![0] as Rec).data).toMatchObject({ points: 120 });
  });
});

// ------------------------------------------ aggregate mismatch (fix 1)
describe('round54C: payload id naming another guest never redirects a handler', () => {
  it('notifications derive recipient/code from the aggregate order', async () => {
    const orders: Record<string, Rec> = {
      'o-real': {
        id: 'o-real', guestName: 'Real Guest', guestEmail: 'real@example.com',
        guestPhone: '+15550101', code: 'EO-REAL', totalCents: 4200,
        cancelReason: 'real reason', status: 'CANCELLED', pickupCode: null,
        userId: null,
      },
      'o-other': {
        id: 'o-other', guestName: 'Other Guest', guestEmail: 'other@example.com',
        guestPhone: '+15550102', code: 'EO-OTHER', totalCents: 9900,
        cancelReason: 'other reason', status: 'CANCELLED', pickupCode: null,
        userId: null,
      },
    };
    const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
    const service = new NotificationsOutboxService(
      {
        order: {
          findUnique: jest.fn(async (args: Rec) =>
            orders[(args.where as Rec).id as string] ?? null),
        },
      } as never,
      { send, log: jest.fn(async () => undefined), getConfig: jest.fn() } as never,
    );
    await service.handleOutboxEvent(
      'order.cancelled', 'Order', 'o-real', { orderId: 'o-other' }, 'evt-1',
    );
    expect(send).toHaveBeenCalled();
    for (const call of send.mock.calls) {
      const params = call[0] as Rec;
      expect(params.to).not.toBe('other@example.com');
      expect(params.to).not.toBe('+15550102');
      expect((params.variables as Rec).code).toBe('EO-REAL');
      expect((params.variables as Rec).reason).toBe('real reason');
    }
  });

  it('reminder liveness judges the aggregate reservation, not the payload one', async () => {
    const reservations: Record<string, Rec> = {
      'res-real': { status: 'CANCELLED', startsAt: new Date(NOW.getTime() + 3_600_000) },
      'res-other': { status: 'CONFIRMED', startsAt: new Date(NOW.getTime() + 3_600_000) },
    };
    const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
    const service = new NotificationsOutboxService(
      {
        reservation: {
          findUnique: jest.fn(async (args: Rec) =>
            reservations[(args.where as Rec).id as string] ?? null),
        },
      } as never,
      { send, log: jest.fn(async () => undefined), getConfig: jest.fn() } as never,
    );
    await service.handleOutboxEvent(
      'reservation.reminder', 'Reservation', 'res-real',
      {
        reservationId: 'res-other',
        startsAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
        phone: '+15550101',
      },
      'evt-2',
      () => NOW,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('payment.succeeded confirms the aggregate payment booking only', async () => {
    const payments: Record<string, Rec> = {
      'pay-real': {
        id: 'pay-real', purpose: 'EVENT_TICKET', status: 'PAID',
        eventBookingId: 'book-real', enquiryId: null,
      },
      'pay-other': {
        id: 'pay-other', purpose: 'EVENT_TICKET', status: 'PAID',
        eventBookingId: 'book-other', enquiryId: null,
      },
    };
    const claimed: string[] = [];
    const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
    const service = new NotificationsOutboxService(
      {
        payment: {
          findUnique: jest.fn(async (args: Rec) =>
            payments[(args.where as Rec).id as string] ?? null),
        },
        eventBooking: {
          updateMany: jest.fn(async (args: Rec) => {
            claimed.push((args.where as Rec).id as string);
            return { count: 1 };
          }),
          findUnique: jest.fn(async (args: Rec) => ({
            id: (args.where as Rec).id, guestEmail: 'real@example.com',
            guestName: 'Real Guest', code: 'EO-EVT-REAL', userId: null,
          })),
        },
        enquiry: { updateMany: jest.fn(async () => ({ count: 0 })) },
        auditLog: { create: jest.fn(async () => ({})) },
      } as never,
      { send, log: jest.fn(async () => undefined), getConfig: jest.fn() } as never,
    );
    await service.handlePaymentSucceeded(
      { paymentId: 'pay-other', eventBookingId: 'book-other' },
      () => NOW,
      'pay-real',
    );
    expect(claimed).toEqual(['book-real']);
  });

  it('deposit refund/intent handlers act on the aggregate reservation', async () => {
    const handlers = new Map<string, (event: Rec) => Promise<void>>();
    const reservations: Record<string, Rec> = {
      'res-real': {
        id: 'res-real', status: 'CONFIRMED', code: 'EO-REAL',
        depositRequiredCents: 10_000, version: 2, cancelReason: null,
      },
      'res-other': {
        id: 'res-other', status: 'CANCELLED', code: 'EO-OTHER',
        depositRequiredCents: 10_000, version: 2, cancelReason: null,
      },
    };
    const refund = jest.fn(async () => ({ status: 'SUCCEEDED' }));
    const createIntent = jest.fn(async (_arg: Rec) => ({ id: 'pi_x' }));
    const prisma: Rec = {
      reservation: {
        findUnique: jest.fn(async (args: Rec) =>
          reservations[(args.where as Rec).id as string] ?? null),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      payment: { findMany: jest.fn(async () => []) },
      refund: {
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
      },
      outboxEvent: {
        create: jest.fn(async () => ({ id: 'evt' })),
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const service = new ReservationsService(
      prisma as never,
      { refund, createIntent } as never,
      {
        registerHandler: (type: string, fn: (event: Rec) => Promise<void>) => {
          handlers.set(type, fn);
        },
      } as never,
      { register: jest.fn() } as never,
    );
    service.onModuleInit();

    // Refund payload + key scoped to the other (cancelled) guest:
    // pinned to the aggregate, the key no longer validates and
    // nothing refunds.
    await expect(handlers.get('reservation.deposit_refund_requested')!({
      id: 'e1', aggregateType: 'Reservation', aggregateId: 'res-real',
      eventType: 'reservation.deposit_refund_requested',
      payload: {
        reservationId: 'res-other',
        idempotencyKey: 'reservation-refund:res-other:cancel:v1',
      },
      nowAt: () => NOW,
    })).rejects.toThrow(/malformed idempotencyKey/);
    expect(refund).not.toHaveBeenCalled();

    // Intent payload naming the other guest mints (if at all) for
    // the aggregate reservation, with its code/key.
    await handlers.get('reservation.deposit_intent_requested')!({
      id: 'e2', aggregateType: 'Reservation', aggregateId: 'res-real',
      eventType: 'reservation.deposit_intent_requested',
      payload: { reservationId: 'res-other', amountCents: 999_999 },
      nowAt: () => NOW,
    });
    expect(createIntent).toHaveBeenCalledTimes(1);
    expect(createIntent.mock.calls[0]![0]).toMatchObject({
      reservationId: 'res-real',
      amountCents: 10_000,
      idempotencyKey: 'reservation-deposit:res-real:10000:v2',
    });
  });

  it('order refund handler acts on the aggregate order', async () => {
    const handlers = new Map<string, (event: Rec) => Promise<void>>();
    const orders: Record<string, Rec> = {
      'o-real': { status: 'ACCEPTED', cancelReason: null },
      'o-other': { status: 'CANCELLED', cancelReason: null },
    };
    const refund = jest.fn(async () => ({ status: 'SUCCEEDED' }));
    const prisma: Rec = {
      order: {
        findUnique: jest.fn(async (args: Rec) =>
          orders[(args.where as Rec).id as string] ?? null),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      payment: { findMany: jest.fn(async () => []) },
      outboxEvent: { create: jest.fn(async () => ({})) },
    };
    const service = new OrdersService(
      prisma as never,
      { refund } as never,
      { get: () => undefined } as never,
      {
        registerHandler: (type: string, fn: (event: Rec) => Promise<void>) => {
          handlers.set(type, fn);
        },
      } as never,
      { register: jest.fn() } as never,
    );
    service.onModuleInit();
    // Aggregate order is live; payload names a cancelled one.
    await expect(handlers.get('order.refund_requested')!({
      id: 'e1', aggregateType: 'Order', aggregateId: 'o-real',
      eventType: 'order.refund_requested',
      payload: { orderId: 'o-other' },
      nowAt: () => NOW,
    })).rejects.toThrow(/not CANCELLED/);
    expect(refund).not.toHaveBeenCalled();
  });
});
