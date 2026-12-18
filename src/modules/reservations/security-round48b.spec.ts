/**
 * Round 48B: deposit-refund payload minimization (the round-47C
 * order-refund defect, residual surface).
 *
 * The reservation.deposit_refund_requested payload carried trusted
 * amountCents/forfeitCents/heldAfterCents plus the free-text
 * cancel/no-show reason. A reason containing the guest's
 * email/phone/name could make anonymize's identity scan
 * dead-letter the event and strand the deposit, and the amounts
 * were only capped by refundable slices (stacked modify+cancel
 * episodes could sum past the forfeit).
 *
 * Now payloads are minimal ({reservationId, actorId?,
 * idempotencyKey}) and the handler re-derives everything from DB
 * state persisted in the enqueueing transaction: captured
 * payments, succeeded/pending refunds, the deposit-forfeit ledger
 * events, depositRequiredCents and status. Legacy in-flight
 * payloads still process — their amount/reason/forfeit/held
 * fields are ignored — and deferral/enqueue copies strip them.
 * The forfeit ledger event likewise no longer carries the
 * free-text reason (its amountCents is the ledger and stays).
 */
import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ReservationDepositService } from './reservation-deposit.service';
import { DEPOSIT_REFUND_EVENT } from './reservations.types';

type Rec = Record<string, unknown>;

interface RigOpts {
  status?: string;
  depositRequiredCents?: number;
  cancelReason?: string | null;
  /** Captured deposit payments: [amountCents, prior refunds]. */
  payments?: Array<{
    amountCents: number;
    refunds?: Array<{
      amountCents: number;
      status: string;
      idempotencyKey?: string;
    }>;
  }>;
  /** Forfeit ledger amounts (DEPOSIT_FORFEIT_EVENT payloads). */
  forfeits?: number[];
  missing?: boolean;
}

function rig(opts: RigOpts = {}) {
  const payments = (opts.payments ?? [{ amountCents: 10_000 }]).map(
    (p, i) => ({
      id: `pay-${i + 1}`,
      amountCents: p.amountCents,
      refunds: (p.refunds ?? []).map((r) => ({ ...r })),
    }),
  );
  const refund = jest.fn(
    async (paymentId: string, dto: Rec, _actorId?: string) => {
      const payment = payments.find((p) => p.id === paymentId)!;
      payment.refunds.push({
        amountCents: dto.amountCents as number,
        status: 'SUCCEEDED',
        idempotencyKey: `scoped:${dto.idempotencyKey as string}`,
      });
      return {
        refundId: `re-${paymentId}`,
        paymentId,
        amountCents: dto.amountCents,
        status: 'SUCCEEDED',
      };
    },
  );
  const outboxCreate = jest.fn(async (_arg: Rec) => ({ id: 'evt-new' }));
  const reservationUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
  const allRefunds = () =>
    payments.flatMap((p) =>
      p.refunds.map((r) => ({ ...r, paymentId: p.id })),
    );
  const prisma: Rec = {
    reservation: {
      findUnique: jest.fn(async () =>
        opts.missing
          ? null
          : {
              status: opts.status ?? 'CANCELLED',
              depositRequiredCents: opts.depositRequiredCents ?? 10_000,
              cancelReason:
                opts.cancelReason === undefined
                  ? 'guest changed plans'
                  : opts.cancelReason,
            },
      ),
      updateMany: reservationUpdateMany,
    },
    payment: {
      // Query-aware: depositPaidCents selects SUCCEEDED refunds,
      // the slice loop SUCCEEDED+PENDING (round 55C: nested under
      // select, was include).
      findMany: jest.fn(async (arg: Rec) => {
        const select = arg.select as Rec | undefined;
        const where = (
          (select?.refunds as Rec | undefined)?.where as Rec | undefined
        )?.status as Rec | string | undefined;
        const wanted =
          typeof where === 'string'
            ? [where]
            : ((where?.in as string[] | undefined) ?? []);
        return payments.map((p) => ({
          ...p,
          refunds: p.refunds.filter((r) => wanted.includes(r.status)),
        }));
      }),
    },
    refund: {
      findMany: jest.fn(async (arg: Rec) => {
        const where = arg.where as Rec;
        if (where.status === 'PENDING') {
          return allRefunds().filter((r) => r.status === 'PENDING');
        }
        const contains = (where.idempotencyKey as Rec).contains as string;
        return allRefunds().filter(
          (r) =>
            (r.status === 'SUCCEEDED' || r.status === 'PENDING')
            && (r.idempotencyKey ?? '').includes(contains),
        );
      }),
      count: jest.fn(async () => 0),
    },
    outboxEvent: {
      create: outboxCreate,
      updateMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () =>
        (opts.forfeits ?? []).map((amountCents) => ({
          payload: { reservationId: 'res-1', amountCents },
        })),
      ),
    },
  };
  const service = new ReservationDepositService(
    prisma as never,
    { refund } as never,
    {} as never,
    new Logger('round48b'),
  );
  return { service, refund, outboxCreate, reservationUpdateMany, payments };
}

const legacyPayload = {
  reservationId: 'res-1',
  amountCents: 999_999,
  reason: 'refund ada@example.com +1-555-0100 Ada Lovelace in full',
  forfeitCents: 0,
  heldAfterCents: 0,
  idempotencyKey: 'reservation-refund:res-1:cancel:v3',
};

describe('round48B deposit refund payload distrust', () => {
  it('legacy/poisoned payload: amount capped by DB forfeit, reason from DB row', async () => {
    const r = rig({ forfeits: [3000] });
    const results = await r.service.processDepositRefund({
      ...legacyPayload,
      actorId: 42,
    } as never);
    expect(results).toHaveLength(1);
    expect(r.refund).toHaveBeenCalledTimes(1);
    const dto = r.refund.mock.calls[0]![1] as Rec;
    // 10_000 captured - 3_000 forfeited (ledger), never 999_999.
    expect(dto.amountCents).toBe(7000);
    expect(dto.reason).toBe(
      'Reservation deposit refund: guest changed plans',
    );
    expect(dto.idempotencyKey).toBe(
      'reservation-refund:res-1:cancel:v3:pay-1',
    );
    // Non-string actorId dropped, never attributed.
    expect(r.refund.mock.calls[0]![2]).toBeUndefined();
    // Finalized from derived figures: 3_000 remains = forfeit.
    expect(r.reservationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'res-1' },
      data: { depositStatus: 'DEPOSIT_FORFEITED' },
    });
  });

  it('modify episode: held amount is depositRequiredCents, not payload heldAfter', async () => {
    const r = rig({ status: 'CONFIRMED', depositRequiredCents: 6000 });
    await r.service.processDepositRefund({
      ...legacyPayload,
      idempotencyKey: 'reservation-refund:res-1:modify:v4',
    });
    expect((r.refund.mock.calls[0]![1] as Rec).amountCents).toBe(4000);
    expect(r.reservationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'res-1' },
      data: { depositStatus: 'DEPOSIT_HELD' },
    });
  });

  it('no DB excess: poisoned amount refunds nothing and does not throw', async () => {
    const r = rig({ status: 'CONFIRMED', depositRequiredCents: 10_000 });
    const results = await r.service.processDepositRefund(legacyPayload);
    expect(results).toEqual([]);
    expect(r.refund).not.toHaveBeenCalled();
  });

  it('completed booking: only excess over required refunds, depositStatus untouched', async () => {
    const r = rig({ status: 'COMPLETED', depositRequiredCents: 6000 });
    await r.service.processDepositRefund({
      ...legacyPayload,
      idempotencyKey: 'reservation-refund:res-1:modify:v4',
    });
    // Deposit applied to the bill (6_000) is never refunded back.
    expect((r.refund.mock.calls[0]![1] as Rec).amountCents).toBe(4000);
    expect(r.reservationUpdateMany).not.toHaveBeenCalled();
  });

  it('provider-pending refund from another episode nets against the excess', async () => {
    const r = rig({
      forfeits: [3000],
      payments: [
        {
          amountCents: 10_000,
          refunds: [
            {
              amountCents: 2000,
              status: 'PENDING',
              idempotencyKey:
                'pay-1:reservation-refund:res-1:modify:v2:pay-1',
            },
          ],
        },
      ],
    });
    await r.service.processDepositRefund(legacyPayload);
    // Excess 10_000 - 2_000 pending - 3_000 forfeit; total eventual
    // refund 7_000, never into the forfeit.
    expect((r.refund.mock.calls[0]![1] as Rec).amountCents).toBe(5000);
  });

  it('redelivery: prior slice under the episode base counts once', async () => {
    const r = rig({
      forfeits: [3000],
      payments: [
        {
          amountCents: 5000,
          refunds: [
            {
              amountCents: 5000,
              status: 'SUCCEEDED',
              idempotencyKey:
                'pay-1:reservation-refund:res-1:cancel:v3:pay-1',
            },
          ],
        },
        { amountCents: 5000 },
      ],
    });
    await r.service.processDepositRefund(legacyPayload);
    expect(r.refund).toHaveBeenCalledTimes(1);
    expect(r.refund.mock.calls[0]![0]).toBe('pay-2');
    expect((r.refund.mock.calls[0]![1] as Rec).amountCents).toBe(2000);
  });

  it('generic reason when cancelReason was scrubbed (anonymize)', async () => {
    const r = rig({ cancelReason: null });
    await r.service.processDepositRefund({
      reservationId: 'res-1',
      actorId: 'staff-1',
      idempotencyKey: 'reservation-refund:res-1:cancel:v3',
    });
    expect((r.refund.mock.calls[0]![1] as Rec).reason).toBe(
      'Reservation deposit refund: Reservation cancelled',
    );
    expect(r.refund.mock.calls[0]![2]).toBe('staff-1');
  });

  it('refuses a payload naming a missing reservation', async () => {
    const r = rig({ missing: true });
    await expect(
      r.service.processDepositRefund(legacyPayload),
    ).rejects.toThrow(/refused: reservation is missing/);
    expect(r.refund).not.toHaveBeenCalled();
  });

  it('refuses a malformed idempotency base (visible dead-letter, no money moved)', async () => {
    const r = rig();
    await expect(
      r.service.processDepositRefund({
        ...legacyPayload,
        idempotencyKey: 'base-1',
      }),
    ).rejects.toThrow(/malformed idempotencyKey/);
    await expect(
      r.service.processDepositRefund({
        ...legacyPayload,
        idempotencyKey: 'reservation-refund:res-2:cancel:v3',
      }),
    ).rejects.toThrow(/malformed idempotencyKey/);
    expect(r.refund).not.toHaveBeenCalled();
  });
});

describe('round48B payload minimization at enqueue/deferral', () => {
  it('enqueue strips legacy amount/reason/forfeit/held; no identity strings persist', async () => {
    const r = rig();
    const tx = { outboxEvent: { create: r.outboxCreate } };
    await r.service.enqueueDepositRefund(tx as never, {
      ...legacyPayload,
      actorId: 'staff-1',
    });
    const data = (r.outboxCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.eventType).toBe(DEPOSIT_REFUND_EVENT);
    expect(data.payload).toEqual({
      reservationId: 'res-1',
      actorId: 'staff-1',
      idempotencyKey: 'reservation-refund:res-1:cancel:v3',
    });
    const serialized = JSON.stringify(data.payload);
    for (const identity of ['ada@example.com', '555-0100', 'Ada', '999999']) {
      expect(serialized).not.toContain(identity);
    }
  });

  it('deferral copy of a legacy event is minimal', async () => {
    const r = rig({
      payments: [{ amountCents: 5000 }, { amountCents: 5000 }],
    });
    await r.service.processDepositRefund(legacyPayload, {
      inlineBudgetMs: 0,
    });
    expect(r.refund).toHaveBeenCalledTimes(1);
    const data = (r.outboxCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.payload).toEqual({
      reservationId: 'res-1',
      idempotencyKey: 'reservation-refund:res-1:cancel:v3',
    });
    expect(JSON.stringify(data.payload)).not.toContain('ada@example.com');
  });

  it('forfeit ledger event carries amount only, no free-text reason', async () => {
    const r = rig();
    const tx = { outboxEvent: { create: r.outboxCreate } };
    await r.service.enqueueForfeit(tx as never, 'res-1', 3000);
    const data = (r.outboxCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.payload).toEqual({ reservationId: 'res-1', amountCents: 3000 });
  });

  it('no creation site builds a payload with amount/reason/forfeit/held', () => {
    const sources = [
      'reservations-commands.service.ts',
      'reservations-admin.service.ts',
    ]
      .map((f) => readFileSync(join(__dirname, f), 'utf8'))
      .join('\n');
    expect(sources).not.toMatch(/heldAfterCents/);
    expect(sources).not.toMatch(/amountCents: (refundCents|credit),/);
    expect(sources).not.toMatch(/forfeitCents: priorForfeit/);
    // (reason: opts.reason still rides the status-history / audit
    // rows; round 49B stripped it from the reservation.cancelled
    // notification payload too — pinned in security-round49b.)
  });
});
