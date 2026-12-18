/**
 * Round 58B: mutation pass #3 over the rounds 55-57 changes
 * (aggregate authority, perf guards, residual payload/clock
 * hardening, jobs staleness + export/anonymize, display caps).
 *
 * 27 mutants were applied one at a time against the targeted
 * suites: 20 killed, 7 survived (M01 identity strip, M07 gift
 * applied-total cap, M08 birthday dedupe fallback, M11 refund
 * ledger binding, M12 deposit/party/date payload deletes, M19
 * export finalize CAS, M20 export advisory lock). Six were
 * mock-fidelity / assertion gaps — the targeted fakes ignored
 * the mutated predicate or never asserted the leaked variable —
 * so the killing tests below use fakes that honour the
 * where/status shapes Prisma would, and assert the variables
 * the mutants leak. M07 is an equivalent mutant: capping
 * giftRefundAppliedCents at the refunded total vs trusting an
 * over-total value both yield delta <= 0, no clawback, and the
 * same fully-refunded disable branch; the applied total is
 * only rewritten when delta > 0, so no observable behaviour
 * distinguishes them. Its test below pins that boundary
 * semantics instead of pretending to kill it.
 */
import { GiftCardsPurchaseCommands } from '../modules/gift-cards/gift-cards-purchase.commands';
import { LoyaltyService } from '../modules/loyalty/loyalty.service';
import { NotificationsOutboxService } from '../modules/notifications/notifications-outbox.service';
import {
  EXPORT_ANONYMIZE_LOCK_KEY, ExportsService,
} from '../modules/exports/exports.service';

type Rec = Record<string, unknown>;

// ------------------------------------------------------------ M01 / M12
function notificationRig(rows: Record<string, unknown>) {
  const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
  const delivery = {
    send,
    log: jest.fn(async (..._args: unknown[]) => undefined),
    getConfig: jest.fn(async () => ({ staffEmail: 'staff@example.com' })),
  };
  const model = (key: string) => ({
    findUnique: jest.fn(async () => rows[key] ?? null),
  });
  const prisma: Rec = {
    reservation: model('reservation'),
    enquiry: model('enquiry'),
    newsletterSubscriber: model('newsletterSubscriber'),
    restaurantProfile: { findFirst: jest.fn(async () => null) },
    notificationLog: { findFirst: jest.fn(async () => null) },
  };
  const service = new NotificationsOutboxService(
    prisma as never, delivery as never,
  );
  const sent = (templateKey: string): Rec => {
    const call = send.mock.calls
      .map((c) => c[0] as Rec)
      .find((p) => p.templateKey === templateKey);
    expect(call).toBeDefined();
    return call!;
  };
  return { service, sent };
}

describe('round58B M01: payload identity variables never render', () => {
  it('enquiry: identity keys are stripped, row name/code stand', async () => {
    const r = notificationRig({
      enquiry: {
        id: 'q1', code: 'EO-CAT-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: null,
        quoteTotalCents: 50000, depositDueCents: 10000, type: 'CATERING',
      },
    });
    await r.service.handleOutboxEvent(
      'enquiry.quoted', 'Enquiry', 'q1',
      {
        enquiryId: 'q1', email: 'evil@example.com',
        guestEmail: 'evil@example.com', phone: '+15550999',
        guestPhone: '+15550999', userId: 'u-evil', name: 'Eve',
        guestName: 'Eve', firstName: 'Eve', code: 'EO-CAT-9999',
        reason: 'poison', pickupCode: '9999', topic: 'REFUND',
        roleTitle: 'Owner', smsConsent: true,
      },
      'evt-1',
    );
    const mail = r.sent('enquiry.quoted');
    expect(mail.to).toBe('ada@example.com');
    const vars = mail.variables as Rec;
    expect(vars.name).toBe('Ada');
    expect(vars.code).toBe('EO-CAT-1000');
    // An admin template may render any variable; none of the
    // payload identity copies may survive into the send.
    for (const key of [
      'email', 'guestEmail', 'phone', 'guestPhone', 'userId',
      'guestName', 'firstName', 'reason', 'pickupCode', 'topic',
      'roleTitle', 'smsConsent',
    ]) {
      expect(vars[key]).toBeUndefined();
    }
  });
});

describe('round58B M12: reservation party/deposit/date derive from row', () => {
  it('payload partySize copy does not render beside row guests', async () => {
    const r = notificationRig({
      reservation: {
        id: 'res1', code: 'EO-RES-1000', guestName: 'Ada',
        guestEmail: 'ada@example.com', guestPhone: '+15550100',
        userId: null, partySize: 4, depositRequiredCents: 2500,
        date: new Date('2026-12-20T00:00:00.000Z'), time: '19:00',
        startsAt: new Date('2026-12-20T19:00:00.000Z'),
        cancelReason: null, area: null, location: null,
      },
    });
    await r.service.handleOutboxEvent(
      'reservation.confirmed', 'Reservation', 'res1',
      {
        reservationId: 'res1', partySize: 99, guests: 99,
        depositRequiredCents: 999999,
        startsAt: '1999-01-01T03:00:00.000Z',
        date: '1999-01-01', time: '03:00',
      },
      'evt-1',
    );
    const vars = r.sent('booking.confirm').variables as Rec;
    expect(vars.guests).toBe(4);
    expect(vars.partySize).toBeUndefined();
    expect(vars.depositRequiredCents).toBe(2500);
    expect(vars.deposit).toBe('$25.00');
    expect(vars.startsAt).toBe('2026-12-20T19:00:00.000Z');
    expect(vars.date).not.toBe('1999-01-01');
    expect(vars.time).not.toBe('03:00');
  });
});

// ------------------------------------------------------------------ M11
describe('round58B M11: refund ledger is bound to the aggregate payment', () => {
  function refundRig() {
    const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
    const delivery = {
      send,
      log: jest.fn(async (..._args: unknown[]) => undefined),
      getConfig: jest.fn(async () => ({ staffEmail: 'staff@example.com' })),
    };
    const refundRows = [
      { id: 'ref-1', paymentId: 'pay1', status: 'SUCCEEDED', amountCents: 1000 },
      { id: 'ref-2', paymentId: 'pay-other', status: 'SUCCEEDED', amountCents: 9000 },
      { id: 'ref-3', paymentId: 'pay1', status: 'FAILED', amountCents: 5000 },
    ];
    const prisma: Rec = {
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'pay1', amountCents: 4200,
          order: {
            guestName: 'Ada', guestEmail: 'ada@example.com',
            guestPhone: null, code: 'EO-ORD-1000', userId: null,
          },
          reservation: null, eventBooking: null, enquiry: null,
          giftCard: null,
        })),
      },
      // Faithful where evaluation: only rows matching every
      // predicate the query actually carries come back.
      refund: {
        findMany: jest.fn(async (args: Rec) => {
          const where = args.where as Rec;
          return refundRows.filter((row) =>
            Object.entries(where).every(
              ([key, value]) => (row as Rec)[key] === value,
            ));
        }),
      },
      restaurantProfile: { findFirst: jest.fn(async () => null) },
      notificationLog: { findFirst: jest.fn(async () => null) },
    };
    const service = new NotificationsOutboxService(
      prisma as never, delivery as never,
    );
    const vars = (): Rec => {
      const call = send.mock.calls
        .map((c) => c[0] as Rec)
        .find((p) => p.templateKey === 'payment.refunded');
      expect(call).toBeDefined();
      return call!.variables as Rec;
    };
    return { service, vars };
  }

  it('bound refund id sums only this payment succeeded rows', async () => {
    const r = refundRig();
    await r.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      { paymentId: 'pay1', refundId: 'ref-1', amountCents: 999999 },
      'evt-1',
    );
    expect(r.vars().amount).toBe('$10.00');
    expect(r.vars().totalRefundedCents).toBe(1000);
  });

  it('legacy delta caps at this payment succeeded total only', async () => {
    const r = refundRig();
    await r.service.handleOutboxEvent(
      'payment.refunded', 'Payment', 'pay1',
      { paymentId: 'pay1', amountCents: 999999 },
      'evt-1',
    );
    expect(r.vars().amount).toBe('$10.00');
    expect(r.vars().totalRefundedCents).toBe(1000);
  });
});

// ------------------------------------------------------------------ M08
describe('round58B M08: birthday dedupe fallback when pre-check misses', () => {
  it('pre-check failure still cannot double-grant a rewarded member', async () => {
    const create = jest.fn(async () => ({}));
    const accountUpdate = jest.fn(async () => ({}));
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      $queryRaw: jest.fn(async () => [{
        id: 'p000', userId: 'u0', birthMonth: 6, birthDay: 15,
      }]),
      // Pre-check blows up: the documented fallback is the
      // per-member under-lock dedupe, never a blind grant.
      loyaltyTransaction: {
        findMany: jest.fn(async () => {
          throw new Error('pre-check unavailable');
        }),
      },
      loyaltyAccount: {
        findUnique: jest.fn(async () => ({
          id: 'acct-u0', userId: 'u0', pointsBalance: 100,
          lifetimePoints: 100, tier: 'MEMBER',
        })),
      },
      $transaction: jest.fn(async (cb: (tx: Rec) => Promise<unknown>) =>
        cb({
          $queryRaw: jest.fn(async () => []),
          loyaltyTransaction: {
            // The member already holds this year's birthday row.
            findFirst: jest.fn(async () => ({ id: 'bt-1' })),
            create,
          },
          loyaltyAccount: {
            findUniqueOrThrow: jest.fn(async () => ({
              pointsBalance: 100, lifetimePoints: 100,
            })),
            update: accountUpdate,
          },
        })),
    };
    const service = new LoyaltyService(prisma as never);
    const out = await service.grantBirthdayRewards(
      new Date('2026-06-15T16:00:00Z'),
    );
    expect(out.granted).toBe(0);
    expect(create).not.toHaveBeenCalled();
    expect(accountUpdate).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------- M19 / M20
describe('round58B M19/M20: export finalize CAS + anonymize lock', () => {
  function exportRig(initialStatus: string) {
    const row: Rec = {
      id: 'job1', type: 'orders', format: 'CSV', status: initialStatus,
      fileUrl: null, rowCount: 0, requestedById: 'user1',
    };
    const lockCalls: unknown[][] = [];
    // Faithful updateMany: the where predicate decides the count,
    // and a match applies the data to the row.
    const updateMany = jest.fn(async (args: Rec) => {
      const where = args.where as Rec;
      const matches = Object.entries(where).every(
        ([key, value]) => row[key] === value,
      );
      if (!matches) return { count: 0 };
      Object.assign(row, args.data as Rec);
      return { count: 1 };
    });
    let txCalls = 0;
    const prisma: Rec = {
      exportJob: {
        create: jest.fn(async () => ({ id: 'job1' })),
        updateMany,
      },
      order: {
        findMany: jest.fn(async () => [{
          code: 'EO-ORD-1', placedAt: new Date('2026-12-17T00:00:00Z'),
          type: 'PICKUP', status: 'DELIVERED', guestName: 'Jane Doe',
          guestPhone: '555', guestEmail: 'jane@example.com',
          subtotalCents: 1000, discountCents: 0, taxCents: 80,
          deliveryFeeCents: 0, tipCents: 0, giftCardAppliedCents: 0,
          pointsValueCents: 0, totalCents: 1080, paymentStatus: 'PAID',
        }]),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        txCalls += 1;
        if (txCalls === 1) {
          // Advisory-lock wrapper transaction.
          return fn({
            $executeRaw: jest.fn(async (...args: unknown[]) => {
              lockCalls.push(args);
              return 1;
            }),
          });
        }
        return fn({
          exportJob: {
            updateMany,
            findUnique: jest.fn(async () => ({ ...row })),
          },
          auditLog: { create: jest.fn(async () => ({})) },
        });
      }),
    };
    const storage = {
      put: jest.fn(async (key: string) => ({ key })),
      get: jest.fn(),
      delete: jest.fn(async () => undefined),
    };
    const service = new ExportsService(prisma as never, storage as never);
    return { service, row, lockCalls, storage };
  }

  it('M19: an export invalidated mid-generation stays EXPIRED', async () => {
    const r = exportRig('EXPIRED');
    await expect(
      r.service.create(
        { type: 'orders', format: 'CSV', range: '7d' } as never,
        { id: 'user1', permissions: ['orders.read'] },
      ),
    ).rejects.toThrow(/invalidated/);
    expect(r.row.status).toBe('EXPIRED');
    expect(r.storage.delete).toHaveBeenCalledWith('exports/job1.csv');
  });

  it('M20: PII generation takes the shared anonymize advisory lock', async () => {
    const r = exportRig('RUNNING');
    const result = await r.service.create(
      { type: 'orders', format: 'CSV', range: '7d' } as never,
      { id: 'user1', permissions: ['orders.read'] },
    ) as unknown as { status: string };
    expect(result.status).toBe('COMPLETED');
    expect(r.lockCalls).toHaveLength(1);
    const [strings, ...values] = r.lockCalls[0]!;
    expect((strings as string[]).join('?'))
      .toContain('pg_advisory_xact_lock');
    expect(values).toContain(EXPORT_ANONYMIZE_LOCK_KEY);
  });
});

// ------------------------------------------------------------------ M07
describe('round58B M07: gift applied-total cap boundary (equivalent)', () => {
  it('applied total past the refunded total claws nothing further', async () => {
    const cardUpdates: Rec[] = [];
    const tx: Rec = {
      $executeRaw: jest.fn(async () => 1),
      $queryRaw: jest.fn(async () => []),
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', amountCents: 10000,
          giftCardId: 'card-1',
          providerMeta: {
            issuedGiftCardIds: ['card-1'],
            // Over-total applied claim: capped or trusted, the
            // delta is <= 0 and no further clawback may happen.
            giftRefundAppliedCents: 999999,
          },
          refunds: [{ amountCents: 3000, status: 'SUCCEEDED' }],
        })),
        update: jest.fn(async () => ({})),
      },
      giftCard: {
        findUnique: jest.fn(async () => ({
          id: 'card-1', balanceCents: 7000,
          initialAmountCents: 10000, status: 'PARTIALLY_REDEEMED',
        })),
        update: jest.fn(async (arg: Rec) => {
          cardUpdates.push(arg);
          return {};
        }),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      giftCardTransaction: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<void>) => cb(tx)),
    };
    const purchase = new GiftCardsPurchaseCommands(
      prisma as never, {} as never, {} as never, {} as never, {} as never,
    );
    await purchase.handlePurchaseRefunded('pay1', 'card-1');
    expect(cardUpdates).toHaveLength(0);
  });
});
