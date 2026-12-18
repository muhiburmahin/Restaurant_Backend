/**
 * Round 49C: order-refund backfill sweep fairness.
 *
 * Pre-49C the candidate cap (50) was the whole scan window: if
 * the 50 oldest cancelled/refund-flagged orders were all blocked
 * (live or DEAD_LETTER refund event) or provider-PENDING-covered,
 * newer eligible orders were never reached (47C residual). The
 * sweep now keyset-pages oldest-first in 50-row pages until the
 * enqueue cap (10) fills, the pool is exhausted, or the scan cap
 * (500 candidates) is reached. The fake below implements the
 * where/keyset/take semantics the service relies on, so paging
 * past blocked rows is proven, not mocked into existence.
 */
import { Logger } from '@nestjs/common';
import {
  ORDER_REFUND_BACKFILL_CANDIDATE_CAP,
  ORDER_REFUND_BACKFILL_ENQUEUE_CAP,
  ORDER_REFUND_BACKFILL_MIN_AGE_MS,
  ORDER_REFUND_BACKFILL_SCAN_CAP,
  OrderRefundService,
} from './order-refund.service';

type Rec = Record<string, unknown>;

const NOW = new Date('2026-12-18T10:00:00.000Z');
const MIN = 60_000;

interface PaymentRow extends Rec {
  id: string;
  purpose: string;
  status: string;
  amountCents: number;
  refunds: Array<{ amountCents: number; status: string }>;
}
interface OrderRow {
  id: string;
  cancelledAt: Date;
  payments: PaymentRow[];
}

const paid = (id: string, refunds: PaymentRow['refunds'] = []): PaymentRow => ({
  id,
  purpose: 'ORDER',
  status: 'PAID',
  amountCents: 3000,
  refunds,
});

/** Order cancelled `ageMinutes` before NOW, refundable unless told otherwise. */
function order(
  id: string,
  ageMinutes: number,
  payments: PaymentRow[] = [paid(`p-${id}`)],
): OrderRow {
  return { id, cancelledAt: new Date(NOW.getTime() - ageMinutes * MIN), payments };
}

function rig(rows: OrderRow[], blockedIds: string[] = []) {
  const blocked = new Set(blockedIds);
  const enqueuedIds: string[] = [];
  const candidateQueries: Rec[] = [];

  const orderFindMany = jest.fn(async (args: Rec) => {
    candidateQueries.push(args);
    const where = args.where as Rec;
    const cancelledBefore = (where.cancelledAt as Rec).lt as Date;
    const some = (where.payments as Rec | undefined)?.some as Rec | undefined;
    const or = where.OR as Rec[] | undefined;
    let out = rows.filter((r) => {
      if (r.cancelledAt.getTime() >= cancelledBefore.getTime()) return false;
      if (some) {
        const statuses = (some.status as Rec).in as string[];
        const hit = r.payments.some(
          (p) => p.purpose === some.purpose && statuses.includes(p.status),
        );
        if (!hit) return false;
      }
      if (or) {
        const keysetHit = or.some((term) => {
          const c = term.cancelledAt as Rec | Date;
          if (c instanceof Date) {
            return (
              r.cancelledAt.getTime() === c.getTime() &&
              r.id > ((term.id as Rec).gt as string)
            );
          }
          return r.cancelledAt.getTime() > (c.gt as Date).getTime();
        });
        if (!keysetHit) return false;
      }
      return true;
    });
    out = [...out].sort(
      (a, b) =>
        a.cancelledAt.getTime() - b.cancelledAt.getTime() ||
        a.id.localeCompare(b.id),
    );
    return out.slice(0, args.take as number);
  });

  const prisma: Rec = {
    order: { findMany: orderFindMany },
    outboxEvent: {
      findMany: jest.fn(async (args: Rec) => {
        const ids = ((args.where as Rec).aggregateId as Rec).in as string[];
        return ids.filter((id) => blocked.has(id)).map((aggregateId) => ({ aggregateId }));
      }),
      create: jest.fn(async (args: Rec) => {
        enqueuedIds.push((args.data as Rec).aggregateId as string);
        return {};
      }),
    },
  };
  const service = new OrderRefundService(
    prisma as never,
    { refund: jest.fn() } as never,
    new Logger('round49c-backfill'),
  );
  return { service, enqueuedIds, candidateQueries };
}

/** `count` blocked orders, oldest first, ids b0000... */
function blockedOrders(count: number, oldestAge = 10_000): OrderRow[] {
  return Array.from({ length: count }, (_, i) =>
    order(`b${String(i).padStart(4, '0')}`, oldestAge - i),
  );
}
const blockedIdsOf = (rows: OrderRow[]) => rows.map((r) => r.id);

describe('round49C backfill bounds', () => {
  it('pins page size, scan cap and enqueue cap', () => {
    expect(ORDER_REFUND_BACKFILL_CANDIDATE_CAP).toBe(50);
    expect(ORDER_REFUND_BACKFILL_SCAN_CAP).toBe(500);
    expect(ORDER_REFUND_BACKFILL_ENQUEUE_CAP).toBe(10);
    expect(ORDER_REFUND_BACKFILL_SCAN_CAP % ORDER_REFUND_BACKFILL_CANDIDATE_CAP).toBe(0);
  });
});

describe('round49C backfill pages past blocked rows', () => {
  it('50 blocked oldest + eligible newer: eligible are enqueued, oldest first', async () => {
    const blocked = blockedOrders(50);
    const eligible = [order('e1', 100), order('e2', 90), order('e3', 80)];
    const { service, enqueuedIds, candidateQueries } = rig(
      [...blocked, ...eligible],
      blockedIdsOf(blocked),
    );
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(3);
    expect(enqueuedIds).toEqual(['e1', 'e2', 'e3']);
    expect(candidateQueries.length).toBeGreaterThan(1);
  });

  it('50 provider-PENDING-covered oldest do not starve newer eligible orders', async () => {
    const covered = Array.from({ length: 50 }, (_, i) =>
      order(`c${String(i).padStart(4, '0')}`, 10_000 - i, [
        paid(`p-c${i}`, [{ amountCents: 3000, status: 'PENDING' }]),
      ]),
    );
    const { service, enqueuedIds } = rig([...covered, order('e1', 100)]);
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(1);
    expect(enqueuedIds).toEqual(['e1']);
  });

  it('enqueue cap still binds across pages, oldest eligible first', async () => {
    const blocked = blockedOrders(45);
    const eligible = Array.from({ length: 20 }, (_, i) =>
      order(`e${String(i).padStart(2, '0')}`, 1_000 - i),
    );
    const { service, enqueuedIds } = rig(
      [...blocked, ...eligible],
      blockedIdsOf(blocked),
    );
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(ORDER_REFUND_BACKFILL_ENQUEUE_CAP);
    expect(enqueuedIds).toEqual(eligible.slice(0, 10).map((r) => r.id));
  });

  it('keyset tie-break: blocked and eligible sharing one cancelledAt', async () => {
    const sameAge = 5_000;
    const blocked = Array.from({ length: 50 }, (_, i) =>
      order(`b${String(i).padStart(4, '0')}`, sameAge),
    );
    const eligible = [order('z1', sameAge), order('z2', sameAge)];
    const { service, enqueuedIds } = rig(
      [...blocked, ...eligible],
      blockedIdsOf(blocked),
    );
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(2);
    expect(enqueuedIds).toEqual(['z1', 'z2']);
  });

  it('no-captured-payment orders are excluded in-query and eat no scan budget', async () => {
    const noPayments = Array.from({ length: 60 }, (_, i) =>
      order(`n${String(i).padStart(4, '0')}`, 10_000 - i, []),
    );
    const { service, enqueuedIds, candidateQueries } = rig([
      ...noPayments,
      order('e1', 100),
    ]);
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(1);
    expect(enqueuedIds).toEqual(['e1']);
    const where = candidateQueries[0]!.where as Rec;
    expect(where.payments).toEqual({
      some: {
        purpose: 'ORDER',
        status: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
      },
    });
  });

  it('age gate preserved while paging: too-recent orders are not enqueued', async () => {
    const blocked = blockedOrders(50);
    const tooRecent = order('recent', ORDER_REFUND_BACKFILL_MIN_AGE_MS / MIN - 1);
    const { service, enqueuedIds } = rig(
      [...blocked, order('e1', 100), tooRecent],
      blockedIdsOf(blocked),
    );
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(1);
    expect(enqueuedIds).toEqual(['e1']);
  });
});

describe('round49C backfill scan bound', () => {
  it('490 blocked + 10 eligible fills the enqueue cap exactly at the scan bound', async () => {
    const blocked = blockedOrders(490);
    const eligible = Array.from({ length: 10 }, (_, i) =>
      order(`e${String(i).padStart(2, '0')}`, 1_000 - i),
    );
    const { service, enqueuedIds, candidateQueries } = rig(
      [...blocked, ...eligible],
      blockedIdsOf(blocked),
    );
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(10);
    expect(enqueuedIds).toEqual(eligible.map((r) => r.id));
    expect(candidateQueries).toHaveLength(
      ORDER_REFUND_BACKFILL_SCAN_CAP / ORDER_REFUND_BACKFILL_CANDIDATE_CAP,
    );
  });

  it('500 blocked oldest: scan stops at the cap, eligible beyond it waits (documented residual)', async () => {
    const blocked = blockedOrders(500);
    const { service, enqueuedIds, candidateQueries } = rig(
      [...blocked, order('e1', 100)],
      blockedIdsOf(blocked),
    );
    const result = await service.backfillOrderRefunds(NOW);
    expect(result.enqueued).toBe(0);
    expect(enqueuedIds).toEqual([]);
    expect(candidateQueries).toHaveLength(
      ORDER_REFUND_BACKFILL_SCAN_CAP / ORDER_REFUND_BACKFILL_CANDIDATE_CAP,
    );
    for (const q of candidateQueries) {
      expect(q.take).toBe(ORDER_REFUND_BACKFILL_CANDIDATE_CAP);
    }
  });
});
