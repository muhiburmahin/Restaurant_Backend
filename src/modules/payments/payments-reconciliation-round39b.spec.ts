/**
 * Round 39B — stale payment / PENDING-refund reconciliation job.
 * Lost-webhook backstop: re-reads the provider object and settles
 * only through the existing CAS paths (applySucceeded/applyFailed,
 * finalizePendingRefund/failPendingRefund). Covers: stale resolved,
 * fresh/stub untouched, gateway error -> throttled alert + retry
 * next tick, concurrent webhook race, batch cap + deadline, refund
 * replay safety (unkeyed only, inside the idempotency window).
 */
import { PaymentsService } from './payments.service';
import {
  RECONCILE_PAYMENT_BATCH_CAP,
  RECONCILE_STALE_MS,
} from './payments-reconciliation';

type Rec = Record<string, unknown>;
const NOW = new Date('2026-12-18T12:00:00Z');
const min = 60_000;
const hour = 60 * min;
const day = 24 * hour;

function matches(row: Rec, where: Rec, store: Store): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'payment') {
      const payment = store.payments.find((p) => p.id === row.paymentId);
      if (!payment || !matches(payment, cond as Rec, store)) return false;
      continue;
    }
    const value = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Rec;
      if (Array.isArray(c.in) && !c.in.includes(value)) return false;
      if (c.lt instanceof Date && !((value as Date) < c.lt)) return false;
      if (c.gt instanceof Date && !((value as Date) > c.gt)) return false;
      if (c.gte instanceof Date && !((value as Date) >= c.gte)) return false;
      if ('not' in c && value === c.not) return false;
    } else if (cond instanceof Date) {
      if (!(value instanceof Date) || value.getTime() !== cond.getTime()) {
        return false;
      }
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

interface Store {
  payments: Rec[];
  refunds: Rec[];
  orders: Rec[];
  audit: Rec[];
}

function makeHarness(opts: {
  payments?: Rec[];
  refunds?: Rec[];
  orders?: Rec[];
  intents?: Record<string, Rec | Error>;
  providerRefunds?: Record<string, Rec | Error>;
  refundCreate?: jest.Mock;
  stripeConfigured?: boolean;
}) {
  const store: Store = {
    payments: opts.payments ?? [],
    refunds: opts.refunds ?? [],
    orders: opts.orders ?? [],
    audit: [],
  };
  const enqueue = jest.fn(async (_tx: unknown, _event: Rec) => undefined);
  const delegate = (rows: () => Rec[]) => ({
    findMany: jest.fn(async (arg: Rec = {}) => {
      let out = rows().filter((r) =>
        matches(r, (arg.where as Rec) ?? {}, store),
      );
      const orderBy = arg.orderBy as Array<Rec> | undefined;
      if (orderBy?.length) {
        const key = Object.keys(orderBy[0]!)[0]!;
        out = [...out].sort(
          (a, b) =>
            (a[key] as Date).getTime() - (b[key] as Date).getTime() ||
            String(a.id).localeCompare(String(b.id)),
        );
      }
      if (typeof arg.take === 'number') out = out.slice(0, arg.take);
      return out.map((r) => {
        const copy = { ...r };
        if ((arg.include as Rec)?.payment) {
          copy.payment = store.payments.find((p) => p.id === r.paymentId);
        }
        return copy;
      });
    }),
    findUnique: jest.fn(async (arg: Rec) =>
      rows().find((r) => matches(r, arg.where as Rec, store)) ?? null,
    ),
    findFirst: jest.fn(async (arg: Rec = {}) =>
      rows().find((r) => matches(r, (arg.where as Rec) ?? {}, store)) ?? null,
    ),
    updateMany: jest.fn(async (arg: Rec) => {
      let count = 0;
      for (const row of rows()) {
        if (matches(row, arg.where as Rec, store)) {
          Object.assign(row, arg.data as Rec);
          count++;
        }
      }
      return { count };
    }),
    update: jest.fn(async (arg: Rec) => {
      const row = rows().find((r) => matches(r, arg.where as Rec, store));
      if (row) Object.assign(row, arg.data as Rec);
      return row;
    }),
    create: jest.fn(async (arg: Rec) => {
      const row = { id: `row_${rows().length + 1}`, ...(arg.data as Rec) };
      rows().push(row);
      return row;
    }),
  });
  const prisma: Rec = {
    payment: delegate(() => store.payments),
    refund: delegate(() => store.refunds),
    order: delegate(() => store.orders),
    reservation: delegate(() => []),
    paymentAttempt: { updateMany: jest.fn(async () => ({ count: 1 })) },
    auditLog: {
      create: jest.fn(async (arg: Rec) => {
        const row = {
          id: `audit_${store.audit.length + 1}`,
          createdAt: NOW,
          ...(arg.data as Rec),
        };
        store.audit.push(row);
        return row;
      }),
      findFirst: jest.fn(async (arg: Rec) =>
        store.audit.find((r) => matches(r, arg.where as Rec, store)) ?? null,
      ),
    },
    $queryRaw: jest.fn(async () => []),
  };
  prisma.$transaction = jest.fn(
    async (fn: (tx: Rec) => Promise<unknown>) => fn(prisma),
  );

  const intentRetrieve = jest.fn(async (ref: string) => {
    const found = opts.intents?.[ref];
    if (!found) throw Object.assign(new Error('missing'), { code: 'resource_missing' });
    if (found instanceof Error) throw found;
    return { id: ref, amount: 5000, currency: 'usd', ...found };
  });
  const refundRetrieve = jest.fn(async (ref: string) => {
    const found = opts.providerRefunds?.[ref];
    if (!found) throw Object.assign(new Error('missing'), { code: 'resource_missing' });
    if (found instanceof Error) throw found;
    return { id: ref, amount: 2000, currency: 'usd', ...found };
  });
  const refundCreate =
    opts.refundCreate ??
    jest.fn(async () => ({
      id: 're_replayed', status: 'succeeded', amount: 2000, currency: 'usd',
    }));
  const stripe = {
    isConfigured: opts.stripeConfigured ?? true,
    currency: 'usd',
    getClient: () => ({
      paymentIntents: { retrieve: intentRetrieve },
      refunds: { retrieve: refundRetrieve, create: refundCreate },
    }),
  };
  const config = {
    get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
  };
  const jobs = { register: jest.fn() };
  const service = new PaymentsService(
    prisma as never,
    stripe as never,
    config as never,
    { enqueue } as never,
    jobs as never,
  );
  const alerts = () =>
    enqueue.mock.calls.filter(
      (c) => (c[1] as Rec).eventType === 'payment.alert',
    );
  return { service, store, enqueue, alerts, intentRetrieve, refundRetrieve, refundCreate, jobs };
}

function payment(over: Rec = {}): Rec {
  return {
    id: 'pay1', purpose: 'ORDER', provider: 'STRIPE', status: 'PENDING',
    amountCents: 5000, currency: 'usd', providerRef: 'pi_1',
    providerMeta: { stub: false },
    orderId: 'o1', reservationId: null, giftCardId: null,
    eventBookingId: null, enquiryId: null,
    createdAt: new Date(NOW.getTime() - hour),
    updatedAt: new Date(NOW.getTime() - hour),
    ...over,
  };
}
function refundRow(over: Rec = {}): Rec {
  return {
    id: 'ref1', paymentId: 'pay1', orderId: 'o1', amountCents: 2000,
    currency: 'usd', status: 'PENDING', reason: 'guest request',
    providerRef: 're_1', idempotencyKey: 'pay1:cancel:o1',
    requestedById: 'admin1',
    createdAt: new Date(NOW.getTime() - hour),
    updatedAt: new Date(NOW.getTime() - hour),
    ...over,
  };
}
const paidPayment = (over: Rec = {}) =>
  payment({ status: 'PAID', ...over });
const order = { id: 'o1', code: 'EO-1', status: 'NEW', paymentStatus: 'PENDING' };

describe('round39b payment reconciliation', () => {
  it('stale PENDING whose intent succeeded settles via applySucceeded', async () => {
    const h = makeHarness({
      payments: [payment()],
      orders: [{ ...order }],
      intents: { pi_1: { status: 'succeeded' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments).toMatchObject({ checked: 1, resolved: 1, errors: 0 });
    expect(h.store.payments[0]!.status).toBe('PAID');
    expect(h.store.orders[0]!.paymentStatus).toBe('PAID');
    expect(
      h.enqueue.mock.calls.some((c) => (c[1] as Rec).eventType === 'order.paid'),
    ).toBe(true);
  });

  it('stale PENDING whose intent was canceled fails via applyFailed', async () => {
    const h = makeHarness({
      payments: [payment()],
      orders: [{ ...order }],
      intents: { pi_1: { status: 'canceled' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments.resolved).toBe(1);
    expect(h.store.payments[0]!.status).toBe('FAILED');
  });

  it('fresh, stub and non-gateway rows are untouched', async () => {
    const h = makeHarness({
      payments: [
        payment({ id: 'fresh', updatedAt: new Date(NOW.getTime() - min) }),
        payment({ id: 'stub', provider: 'STUB_DEMO', providerRef: 'stub_pi_x' }),
        payment({ id: 'cash', provider: 'CASH', providerRef: null }),
        payment({
          id: 'ancient',
          createdAt: new Date(NOW.getTime() - 31 * day),
          updatedAt: new Date(NOW.getTime() - 31 * day),
        }),
      ],
      intents: { pi_1: { status: 'succeeded' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments.checked).toBe(0);
    expect(h.intentRetrieve).not.toHaveBeenCalled();
    expect(h.store.payments.every((p) => p.status === 'PENDING')).toBe(true);
  });

  it('requires_* (abandoned checkout) is rotation-touched, never failed or alerted', async () => {
    const h = makeHarness({
      payments: [payment()],
      intents: { pi_1: { status: 'requires_payment_method' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments).toMatchObject({ checked: 1, resolved: 0, alerted: 0 });
    expect(h.store.payments[0]!.status).toBe('PENDING');
    expect(h.store.payments[0]!.updatedAt).toEqual(NOW);
    expect(
      (h.store.payments[0]!.providerMeta as Rec).reconcile,
    ).toMatchObject({ providerStatus: 'requires_payment_method' });
    // Rotated out of the stale set: an immediate second pass is a no-op.
    const again = await h.service.reconcileStalePayments(NOW);
    expect(again.payments.checked).toBe(0);
  });

  it('gateway error alerts once (throttled), leaves the row for next tick, batch continues', async () => {
    const boom = Object.assign(new Error('conn lost'), {
      name: 'StripeConnectionError',
    });
    const h = makeHarness({
      payments: [
        payment({ id: 'pay_err', providerRef: 'pi_err', orderId: null }),
        payment({ id: 'pay_ok', providerRef: 'pi_ok', orderId: null }),
      ],
      intents: { pi_err: boom, pi_ok: { status: 'canceled' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments).toMatchObject({ checked: 2, resolved: 1, errors: 1, alerted: 1 });
    const errRow = h.store.payments.find((p) => p.id === 'pay_err')!;
    expect(errRow.status).toBe('PENDING');
    // Untouched: still stale, so the next tick retries it.
    expect((errRow.updatedAt as Date).getTime()).toBe(NOW.getTime() - hour);
    expect(h.alerts()).toHaveLength(1);
    expect(h.store.audit[0]).toMatchObject({
      action: 'payment.reconcile_gateway_error',
      entityId: 'pay_err',
    });

    const retry = await h.service.reconcileStalePayments(
      new Date(NOW.getTime() + min),
    );
    expect(retry.payments).toMatchObject({ checked: 1, errors: 1, alerted: 0, alertSuppressed: 1 });
    expect(h.alerts()).toHaveLength(1);
  });

  it('concurrent webhook settlement wins the CAS; job is a counted no-op', async () => {
    const row = payment();
    const h = makeHarness({
      payments: [row],
      orders: [{ ...order, paymentStatus: 'PAID' }],
      intents: { pi_1: { status: 'succeeded' } },
    });
    // Webhook applies between selection snapshot and settlement.
    h.intentRetrieve.mockImplementationOnce(async () => {
      row.status = 'PAID';
      return { id: 'pi_1', status: 'succeeded', amount: 5000, currency: 'usd' };
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments.resolved).toBe(0);
    expect(out.raceSkipped).toBe(1);
    expect(
      h.enqueue.mock.calls.some((c) => (c[1] as Rec).eventType === 'order.paid'),
    ).toBe(false);
  });

  it('amount mismatch never settles; alerts throttled', async () => {
    const h = makeHarness({
      payments: [payment()],
      intents: { pi_1: { status: 'succeeded', amount: 4000 } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments).toMatchObject({ resolved: 0, alerted: 1 });
    expect(h.store.payments[0]!.status).toBe('PENDING');
    expect(h.store.audit[0]).toMatchObject({ action: 'payment.reconcile_mismatch' });
  });

  it('resource_missing fails the row and alerts exactly once', async () => {
    const h = makeHarness({ payments: [payment({ orderId: null })], intents: {} });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments).toMatchObject({ resolved: 1, alerted: 1 });
    expect(h.store.payments[0]!.status).toBe('FAILED');
    expect(h.store.audit[0]).toMatchObject({
      action: 'payment.reconcile_missing_intent',
    });
  });

  it('missing providerRef alerts only past the alert age, never fabricates', async () => {
    const young = makeHarness({
      payments: [payment({ providerRef: null })],
    });
    const outYoung = await young.service.reconcileStalePayments(NOW);
    expect(outYoung.payments.alerted).toBe(0);
    expect(young.intentRetrieve).not.toHaveBeenCalled();

    const old = makeHarness({
      payments: [
        payment({
          providerRef: null,
          createdAt: new Date(NOW.getTime() - 2 * day),
          updatedAt: new Date(NOW.getTime() - hour),
        }),
      ],
    });
    const outOld = await old.service.reconcileStalePayments(NOW);
    expect(outOld.payments.alerted).toBe(1);
    expect(old.store.payments[0]!.status).toBe('PENDING');
  });

  it('STRIPE rows with Stripe unconfigured are skipped, not settled or alerted', async () => {
    const h = makeHarness({
      payments: [payment()],
      refunds: [refundRow()],
      stripeConfigured: false,
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.unconfigured).toBe(true);
    expect(out.payments.checked).toBe(0);
    expect(h.intentRetrieve).not.toHaveBeenCalled();
    expect(h.alerts()).toHaveLength(0);
    expect(h.store.payments[0]!.status).toBe('PENDING');
  });

  it('batch cap bounds one pass; rotation lets the next pass reach the rest', async () => {
    const rows = Array.from({ length: RECONCILE_PAYMENT_BATCH_CAP + 5 }, (_, i) =>
      payment({
        id: `pay_${i}`,
        providerRef: `pi_${i}`,
        orderId: null,
        updatedAt: new Date(NOW.getTime() - hour - i * min),
      }),
    );
    const intents: Record<string, Rec> = {};
    rows.forEach((r) => {
      intents[r.providerRef as string] = { status: 'requires_action' };
    });
    const h = makeHarness({ payments: rows, intents });
    const first = await h.service.reconcileStalePayments(NOW);
    expect(first.payments.checked).toBe(RECONCILE_PAYMENT_BATCH_CAP);
    const second = await h.service.reconcileStalePayments(NOW);
    expect(second.payments.checked).toBe(5);
  });

  it('deadline stops starting new items', async () => {
    const h = makeHarness({
      payments: [payment()],
      intents: { pi_1: { status: 'succeeded' } },
    });
    const out = await h.service.reconcileStalePayments(NOW, NOW.getTime() - 1);
    expect(out.payments.checked).toBe(0);
    expect(out.deadlineSkipped).toBe(1);
    expect(h.intentRetrieve).not.toHaveBeenCalled();
  });

  it('stale threshold boundary: exactly at the cutoff is not yet stale', async () => {
    const h = makeHarness({
      payments: [
        payment({ updatedAt: new Date(NOW.getTime() - RECONCILE_STALE_MS) }),
      ],
      intents: { pi_1: { status: 'succeeded' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.payments.checked).toBe(0);
  });
});

describe('round39b refund reconciliation', () => {
  it('stale PENDING refund succeeded at provider finalizes exactly once', async () => {
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [refundRow()],
      orders: [{ ...order, paymentStatus: 'PAID' }],
      providerRefunds: { re_1: { status: 'succeeded' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.refunds).toMatchObject({ checked: 1, resolved: 1, errors: 0 });
    expect(h.store.refunds[0]!.status).toBe('SUCCEEDED');
    expect(h.store.payments[0]!.status).toBe('PARTIALLY_REFUNDED');
    expect(h.store.orders[0]!.paymentStatus).toBe('PARTIALLY_REFUNDED');
    expect(
      h.enqueue.mock.calls.filter(
        (c) => (c[1] as Rec).eventType === 'payment.refunded',
      ),
    ).toHaveLength(1);
    expect(h.store.audit[0]).toMatchObject({
      action: 'payment.refund_reconciled',
    });
    // Terminal now: a second pass does not reprocess or re-notify.
    const again = await h.service.reconcileStalePayments(NOW);
    expect(again.refunds.checked).toBe(0);
  });

  it('provider-failed refund flips FAILED, frees balance, alerts once', async () => {
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [refundRow()],
      providerRefunds: { re_1: { status: 'failed' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.refunds).toMatchObject({ resolved: 1, alerted: 1 });
    expect(h.store.refunds[0]!.status).toBe('FAILED');
    expect(h.store.payments[0]!.status).toBe('PAID');
    expect(h.store.audit[0]).toMatchObject({
      action: 'payment.refund_reconcile_failed',
      entityType: 'Refund',
      entityId: 'ref1',
    });
  });

  it('provider-pending refund stays PENDING, rotation-touched, no early alert', async () => {
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [refundRow()],
      providerRefunds: { re_1: { status: 'pending' } },
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.refunds).toMatchObject({ checked: 1, resolved: 0, alerted: 0 });
    expect(h.store.refunds[0]!.status).toBe('PENDING');
    expect(h.store.refunds[0]!.updatedAt).toEqual(NOW);
  });

  it('concurrent webhook flip wins; finalize side effects do not double-run', async () => {
    const row = refundRow();
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [row],
      providerRefunds: { re_1: { status: 'succeeded' } },
    });
    h.refundRetrieve.mockImplementationOnce(async () => {
      row.status = 'SUCCEEDED';
      return { id: 're_1', status: 'succeeded', amount: 2000, currency: 'usd' };
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.refunds.resolved).toBe(0);
    expect(out.raceSkipped).toBe(1);
    expect(
      h.enqueue.mock.calls.some(
        (c) => (c[1] as Rec).eventType === 'payment.refunded',
      ),
    ).toBe(false);
  });

  it('unkeyed no-ref refund replays with the original idempotency key', async () => {
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [refundRow({ providerRef: null, idempotencyKey: null })],
      orders: [{ ...order, paymentStatus: 'PAID' }],
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(h.refundCreate).toHaveBeenCalledTimes(1);
    expect(h.refundCreate).toHaveBeenCalledWith(
      { payment_intent: 'pi_1', amount: 2000, reason: 'requested_by_customer' },
      { idempotencyKey: 'refund:ref1' },
    );
    expect(out.refunds.resolved).toBe(1);
    expect(h.store.refunds[0]).toMatchObject({
      status: 'SUCCEEDED',
      providerRef: 're_replayed',
    });
  });

  it('keyed no-ref refund is never replayed (per-retry key unreconstructable); alerts when old', async () => {
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [
        refundRow({
          providerRef: null,
          createdAt: new Date(NOW.getTime() - 2 * day),
          updatedAt: new Date(NOW.getTime() - hour),
        }),
      ],
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(h.refundCreate).not.toHaveBeenCalled();
    expect(out.refunds).toMatchObject({ resolved: 0, alerted: 1 });
    expect(h.store.refunds[0]!.status).toBe('PENDING');
  });

  it('unkeyed no-ref refund past the replay window is alert-only', async () => {
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [
        refundRow({
          providerRef: null,
          idempotencyKey: null,
          createdAt: new Date(NOW.getTime() - 13 * hour),
          updatedAt: new Date(NOW.getTime() - hour),
        }),
      ],
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(h.refundCreate).not.toHaveBeenCalled();
    expect(out.refunds.resolved).toBe(0);
    expect(h.store.refunds[0]!.status).toBe('PENDING');
  });

  it('replay gateway error keeps PENDING and retries next tick with same key', async () => {
    const refundCreate = jest
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('conn lost'), { name: 'StripeConnectionError' }),
      )
      .mockResolvedValueOnce({
        id: 're_replayed', status: 'succeeded', amount: 2000, currency: 'usd',
      });
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [refundRow({ providerRef: null, idempotencyKey: null })],
      orders: [{ ...order, paymentStatus: 'PAID' }],
      refundCreate,
    });
    const first = await h.service.reconcileStalePayments(NOW);
    expect(first.refunds).toMatchObject({ errors: 1, alerted: 1, resolved: 0 });
    expect(h.store.refunds[0]!.status).toBe('PENDING');
    const second = await h.service.reconcileStalePayments(
      new Date(NOW.getTime() + min),
    );
    expect(second.refunds.resolved).toBe(1);
    expect(refundCreate).toHaveBeenCalledTimes(2);
    expect(refundCreate.mock.calls[1]![1]).toEqual({
      idempotencyKey: 'refund:ref1',
    });
  });

  it('missing provider refund keeps the reservation and alerts', async () => {
    const h = makeHarness({
      payments: [paidPayment()],
      refunds: [refundRow()],
      providerRefunds: {},
    });
    const out = await h.service.reconcileStalePayments(NOW);
    expect(out.refunds).toMatchObject({ resolved: 0, alerted: 1 });
    expect(h.store.refunds[0]!.status).toBe('PENDING');
  });
});

describe('round39b job registration', () => {
  it('registers payments.reconcile-stale once across re-init', () => {
    const h = makeHarness({});
    h.service.onModuleInit();
    h.service.onModuleInit();
    expect(h.jobs.register).toHaveBeenCalledTimes(1);
    expect(h.jobs.register.mock.calls[0]![0]).toBe('payments.reconcile-stale');
  });
});
