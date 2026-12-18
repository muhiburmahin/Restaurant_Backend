/**
 * Round 48C: exports create rollback orphan logging.
 * create is row-first (ExportJob RUNNING -> storage.put -> finalize
 * transaction writes fileUrl), so when finalize failed the rollback
 * storage.delete was silent on failure and orphaned a guest-PII file
 * no row points at (expiry purge could never reclaim it). Mirror
 * media round 47B: log export job id + storage key (never contents),
 * original error still throws. The best-effort FAILED bookkeeping
 * update and the download lazy-purge delete are likewise no longer
 * silent. Mocked Prisma/storage.
 */
import { Logger } from '@nestjs/common';
import { ExportsService } from './exports.service';

function makeCreateService(opts: {
  deleteImpl: () => Promise<void>;
  failedUpdateImpl?: () => Promise<unknown>;
}) {
  let lockTaken = false;
  const prisma = {
    exportJob: {
      create: jest.fn(async () => ({ id: 'job1' })),
      // Round 56C: FAILED bookkeeping is a RUNNING-only CAS.
      updateMany: jest.fn(
        opts.failedUpdateImpl ?? (async () => ({ count: 1 })),
      ),
    },
    order: {
      findMany: jest.fn(async () => [
        {
          code: 'EO-ORD-1', placedAt: new Date('2026-12-17T00:00:00Z'),
          type: 'PICKUP', status: 'DELIVERED', guestName: 'Jane Doe',
          guestPhone: '555', guestEmail: null, subtotalCents: 1000,
          discountCents: 0, taxCents: 80, deliveryFeeCents: 0, tipCents: 0,
          giftCardAppliedCents: 0, pointsValueCents: 0, totalCents: 1080,
          paymentStatus: 'PAID',
        },
      ]),
    },
    // Round 56C: first $transaction is the advisory-lock wrapper
    // (succeeds); the finalize transaction then fails after the
    // file landed.
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      if (!lockTaken) {
        lockTaken = true;
        return fn({ $executeRaw: jest.fn(async () => 1) });
      }
      throw new Error('finalize failed');
    }),
  };
  const storage = {
    put: jest.fn(async (key: string) => ({ key })),
    get: jest.fn(),
    delete: jest.fn(opts.deleteImpl),
  };
  const service = new ExportsService(prisma as never, storage as never);
  return { service, prisma, storage };
}

const createOrders = (service: ExportsService) =>
  service.create(
    { type: 'orders', format: 'CSV', range: '7d' } as never,
    { id: 'user1', permissions: ['orders.read'] },
  );

describe('round48C exports create rollback', () => {
  it('rollback delete failure logs job id + storage key, original error throws', async () => {
    const { service, storage } = makeCreateService({
      deleteImpl: async () => {
        throw new Error('disk gone');
      },
    });
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(createOrders(service)).rejects.toThrow('finalize failed');
      expect(storage.delete).toHaveBeenCalledWith('exports/job1.csv');
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'exports.create_rollback_delete_failed',
          exportJobId: 'job1',
          storageKey: 'exports/job1.csv',
          error: 'disk gone',
        }),
      );
      // No guest PII from the export contents in the log payload.
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('Jane Doe');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('failed FAILED-status update is logged too, original error still throws', async () => {
    const { service } = makeCreateService({
      deleteImpl: async () => undefined,
      failedUpdateImpl: async () => {
        throw new Error('db down');
      },
    });
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(createOrders(service)).rejects.toThrow('finalize failed');
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'exports.create_failed_status_update_failed',
          exportJobId: 'job1',
          storageKey: 'exports/job1.csv',
          error: 'db down',
        }),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('successful rollback + bookkeeping logs nothing', async () => {
    const { service, prisma } = makeCreateService({
      deleteImpl: async () => undefined,
    });
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(createOrders(service)).rejects.toThrow('finalize failed');
      expect(prisma.exportJob.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'job1', status: 'RUNNING' },
          data: expect.objectContaining({ status: 'FAILED' }),
        }),
      );
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('download lazy-purge delete failure logs and keeps the fileUrl pointer', async () => {
    const updateMany = jest.fn(
      async (_args: { where: unknown; data: Record<string, unknown> }) => ({
        count: 1,
      }),
    );
    const prisma = {
      exportJob: {
        findUnique: jest.fn(async () => ({
          id: 'job1', type: 'orders', format: 'CSV', status: 'COMPLETED',
          fileUrl: 'exports/job1.csv', rowCount: 1, requestedById: 'user1',
          expiresAt: new Date(Date.now() - 60_000),
        })),
        updateMany,
      },
    };
    const storage = {
      get: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(async () => {
        throw new Error('disk gone');
      }),
    };
    const service = new ExportsService(prisma as never, storage as never);
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      await expect(
        service.download('job1', { id: 'user1', permissions: ['orders.read'] }),
      ).rejects.toThrow(/expired/);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'exports.expired_file_delete_failed',
          exportJobId: 'job1',
          storageKey: 'exports/job1.csv',
          error: 'disk gone',
        }),
      );
      // Pointer retained so exports.purge-expired retries the delete.
      expect(updateMany.mock.calls[0]![0].data).toEqual({ status: 'EXPIRED' });
    } finally {
      warnSpy.mockRestore();
    }
  });
});
