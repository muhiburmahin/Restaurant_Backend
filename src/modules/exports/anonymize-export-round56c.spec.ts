/**
 * Round 56C: export generation vs customer anonymize.
 *
 * Before this round the anonymize scrub only cleared
 * identity-mentioning ExportJob.filters: a COMPLETED export file
 * holding the person's rows stayed downloadable for its 7-day
 * life, and a RUNNING export that had read pre-scrub rows
 * finalized unconditionally to COMPLETED with a fresh expiry.
 * Now: PII-bearing generation runs under an advisory lock shared
 * with the anonymize core transaction, finalize is a RUNNING-only
 * CAS (miss -> stored file deleted, conflict to the creator),
 * FAILED bookkeeping is likewise CAS-guarded, and download
 * re-checks the row after fetching bytes. The anonymize side
 * (invalidation + file deletion) is covered in
 * customers-anonymize-exports-round56c.spec.ts. Mocked
 * Prisma/storage — no DB.
 */
import {
  EXPORT_TYPES, ExportsService, PII_EXPORT_TYPES,
} from './exports.service';

describe('round56C PII export types', () => {
  it('is every export type except payments (no identity columns)', () => {
    expect([...PII_EXPORT_TYPES].sort()).toEqual(
      EXPORT_TYPES.filter((t) => t !== 'payments').sort(),
    );
  });
});

describe('round56C export finalize CAS', () => {
  it('a RUNNING export invalidated mid-generation does not resurrect', async () => {
    let txCalls = 0;
    const prisma = {
      exportJob: {
        create: jest.fn(async () => ({ id: 'job1' })),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      order: {
        findMany: jest.fn(async () => [
          {
            code: 'EO-ORD-1', placedAt: new Date('2026-12-17T00:00:00Z'),
            type: 'PICKUP', status: 'DELIVERED', guestName: 'Jane Doe',
            guestPhone: '555', guestEmail: 'jane@example.com',
            subtotalCents: 1000, discountCents: 0, taxCents: 80,
            deliveryFeeCents: 0, tipCents: 0, giftCardAppliedCents: 0,
            pointsValueCents: 0, totalCents: 1080, paymentStatus: 'PAID',
          },
        ]),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        txCalls += 1;
        if (txCalls === 1) {
          // Advisory-lock wrapper.
          return fn({ $executeRaw: jest.fn(async () => 1) });
        }
        // Finalize: the row is no longer RUNNING (anonymize
        // invalidated it), so the CAS matches nothing.
        return fn({
          exportJob: {
            updateMany: jest.fn(async () => ({ count: 0 })),
            findUnique: jest.fn(async () => null),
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

    await expect(
      service.create(
        { type: 'orders', format: 'CSV', range: '7d' } as never,
        { id: 'user1', permissions: ['orders.read'] },
      ),
    ).rejects.toThrow(/invalidated/);
    // The stored pre-scrub file is deleted, not left downloadable
    // or orphaned.
    expect(storage.delete).toHaveBeenCalledWith('exports/job1.csv');
    // FAILED bookkeeping must not overwrite the invalidation.
    expect(prisma.exportJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'job1', status: 'RUNNING' },
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });

  it('payments exports do not take the anonymize lock', async () => {
    const prisma = {
      exportJob: {
        create: jest.fn(async () => ({ id: 'job2' })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      payment: { findMany: jest.fn(async () => []) },
      // Only the finalize transaction: no lock wrapper.
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          exportJob: {
            updateMany: jest.fn(async () => ({ count: 1 })),
            findUnique: jest.fn(async () => ({
              id: 'job2', type: 'payments', format: 'CSV',
              status: 'COMPLETED', fileUrl: 'exports/job2.csv',
              rowCount: 0,
            })),
          },
          auditLog: { create: jest.fn(async () => ({})) },
        }),
      ),
    };
    const storage = {
      put: jest.fn(async (key: string) => ({ key })),
      get: jest.fn(),
      delete: jest.fn(async () => undefined),
    };
    const service = new ExportsService(prisma as never, storage as never);
    const result = await service.create(
      { type: 'payments', format: 'CSV', range: '7d' } as never,
      { id: 'user1', permissions: ['payments.read'] },
    ) as unknown as { status: string };
    expect(result.status).toBe('COMPLETED');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe('round56C download re-check', () => {
  it('invalidation landing during storage.get blocks the download', async () => {
    const completed = {
      id: 'job1', type: 'customers', format: 'CSV', status: 'COMPLETED',
      fileUrl: 'exports/job1.csv', rowCount: 1, requestedById: 'user1',
      expiresAt: new Date(Date.now() + 60_000),
    };
    const findUnique = jest.fn()
      .mockResolvedValueOnce(completed)
      // Re-check after the bytes were fetched: anonymize flipped it.
      .mockResolvedValueOnce({
        status: 'EXPIRED', fileUrl: 'exports/job1.csv',
        expiresAt: new Date(Date.now() - 1000),
      });
    const auditCreate = jest.fn(async () => ({}));
    const prisma = {
      exportJob: { findUnique, updateMany: jest.fn(async () => ({ count: 1 })) },
      auditLog: { create: auditCreate },
    };
    const storage = {
      get: jest.fn(async () => Buffer.from('email\r\njane@example.com\r\n')),
      put: jest.fn(),
      delete: jest.fn(async () => undefined),
    };
    const service = new ExportsService(prisma as never, storage as never);
    await expect(
      service.download('job1', {
        id: 'user1', permissions: ['customers.export'],
      }),
    ).rejects.toThrow(/no longer available/);
    expect(auditCreate).not.toHaveBeenCalled();
  });
});
