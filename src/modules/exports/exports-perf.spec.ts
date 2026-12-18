import { buildPdf, ExportsService } from './exports.service';

/**
 * Round-3 perf: export fetchRows selects only exported columns, the
 * expired-export purge batches its status flip into one updateMany,
 * and buildPdf paginates without materialising line copies.
 */
interface OrderExportArgs {
  select: Record<string, boolean | undefined>;
  take: number;
}
interface ExportJobUpdateManyArgs {
  where: { id: { in: string[] } };
  data: { status: string; fileUrl: string | null };
}

describe('ExportsService (round-3 perf)', () => {
  it('orders export selects only exported columns', async () => {
    const orderFindMany = jest.fn(async (_args: OrderExportArgs) => [
      {
        code: 'EO-ORD-1', placedAt: new Date('2026-12-17T00:00:00Z'),
        type: 'PICKUP', status: 'DELIVERED', guestName: 'Ann',
        guestPhone: '555', guestEmail: null, subtotalCents: 1000,
        discountCents: 0, taxCents: 80, deliveryFeeCents: 0, tipCents: 0,
        giftCardAppliedCents: 0, pointsValueCents: 0, totalCents: 1080,
        paymentStatus: 'PAID',
      },
    ]);
    const prisma = {
      exportJob: {
        create: jest.fn(async () => ({ id: 'job1' })),
        update: jest.fn(async () => ({
          id: 'job1', fileUrl: 'exports/job1.csv', rowCount: 1,
        })),
      },
      order: { findMany: orderFindMany },
      auditLog: { create: jest.fn(async () => ({})) },
      // Round 56C: first $transaction is the export/anonymize
      // advisory-lock wrapper, second is the finalize CAS.
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $executeRaw: jest.fn(async () => 1),
          exportJob: {
            updateMany: jest.fn(async () => ({ count: 1 })),
            findUnique: jest.fn(async () => ({
              id: 'job1', fileUrl: 'exports/job1.csv', rowCount: 1,
            })),
          },
          auditLog: { create: jest.fn(async () => ({})) },
        }),
      ),
    };
    const storage = {
      put: jest.fn(async (key: string, _body: Buffer) => ({ key })),
      get: jest.fn(),
      delete: jest.fn(),
    };
    const service = new ExportsService(prisma as never, storage as never);
    const result = await service.create(
      { type: 'orders', format: 'CSV', range: '7d' } as never,
      { id: 'user1', permissions: ['orders.read'] },
    ) as unknown as { rowCount: number };

    const args = orderFindMany.mock.calls[0]![0];
    expect(args.select).toBeDefined();
    expect(args.select.deliveryAddress).toBeUndefined();
    expect(args.select.customerNote).toBeUndefined();
    expect(args.select.code).toBe(true);
    expect(args.take).toBe(5001);
    expect(result.rowCount).toBe(1);
    const csv = storage.put.mock.calls[0]![1].toString('utf8');
    expect(csv).toContain('EO-ORD-1');
  });

  it('purge deletes with bounded concurrency and one updateMany', async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({
      id: `job${i}`, fileUrl: `exports/job${i}.csv`,
    }));
    const prisma = {
      exportJob: {
        findMany: jest.fn(async () => jobs),
        updateMany: jest.fn(async (_args: ExportJobUpdateManyArgs) => ({ count: jobs.length })),
      },
    };
    const storage = {
      delete: jest.fn(async () => undefined),
      put: jest.fn(),
      get: jest.fn(),
    };
    const service = new ExportsService(prisma as never, storage as never);
    const purged = await service.purgeExpiredExports(new Date());
    expect(purged).toBe(25);
    expect(storage.delete).toHaveBeenCalledTimes(25);
    expect(prisma.exportJob.updateMany).toHaveBeenCalledTimes(1);
    const args = prisma.exportJob.updateMany.mock.calls[0]![0];
    expect(args.where.id.in).toHaveLength(25);
    expect(args.data).toEqual({ status: 'EXPIRED', fileUrl: null });
  });

  it('buildPdf paginates large exports (45 lines/page)', () => {
    const rows = Array.from({ length: 100 }, (_, i) => [`row${i}`, i]);
    const pdf = buildPdf('Orders', ['a', 'b'], rows).toString('utf8');
    // 5 header lines + 100 rows = 105 lines -> 3 pages.
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(3);
    expect(pdf).toContain('row99');
    expect(pdf).toContain('%%EOF');
  });
});
