/**
 * Round 56C: anonymize vs export files.
 *
 * The scrub previously touched ExportJob only to clear
 * identity-mentioning filters: a COMPLETED export file containing
 * the anonymized person's rows stayed downloadable for its full
 * 7-day life, and a RUNNING export holding pre-scrub rows
 * finalized a fresh downloadable file afterwards. An ExportJob
 * has no subject linkage, so which files contain the person is
 * unknowable without reading them (PDF text is
 * transliterated/truncated, a content search can miss) — the
 * core transaction now invalidates every not-yet-purged
 * PII-bearing export (EXPIRED + expiry now, fileUrl kept for the
 * purge) under an advisory lock shared with PII export
 * generation, and the files are deleted best-effort once the
 * core commits (failures keep the pointer for
 * exports.purge-expired). Payments exports carry no identity
 * columns and are excluded by the type predicate. Mocked
 * Prisma/storage — no DB.
 */
import type { PrismaService } from '../../database/prisma.service';
import { CustomersService } from './customers.service';

const CUSTOMER_ID = 'cust-1';

interface ExportRow {
  id: string;
  fileUrl: string | null;
  format: string;
  status: string;
}

function makeRig(opts: {
  exportRows: ExportRow[];
  deleteImpl?: (key: string) => Promise<void>;
}) {
  const state = {
    user: {
      id: CUSTOMER_ID, role: 'CUSTOMER', email: 'jane.doe@example.com',
      phone: '+12125550123', firstName: 'Jane', lastName: 'Doe',
      deletedAt: null as Date | null,
    },
    exportUpdateManyCalls: [] as Array<{
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }>,
  };
  const bulk = () => jest.fn(async () => ({ count: 1 }));
  const delegate = () => ({
    updateMany: bulk(), deleteMany: bulk(),
    update: jest.fn(async () => ({})),
    findMany: jest.fn(async () => []),
  });
  const prisma: Record<string, unknown> = {
    user: {
      findFirst: jest.fn(async () => ({ ...state.user })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(state.user, data);
        return { ...state.user };
      }),
    },
    auditLog: {
      findMany: jest.fn(async () => []),
      update: jest.fn(async () => ({})),
      create: jest.fn(async (args: { data: Record<string, unknown> }) =>
        args.data),
    },
    exportJob: {
      // Collect scan (select id/filters) sees nothing; the
      // invalidation query (select id/fileUrl/format/status)
      // sees the rows under test.
      findMany: jest.fn(async (args: { select?: Record<string, boolean> }) =>
        args.select?.fileUrl ? opts.exportRows : []),
      updateMany: jest.fn(async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        state.exportUpdateManyCalls.push(args);
        return { count: opts.exportRows.length };
      }),
      update: jest.fn(async () => ({})),
      deleteMany: bulk(),
    },
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(prisma)),
  };
  for (const model of [
    'customerProfile', 'authSession', 'refreshToken', 'passwordResetToken',
    'emailVerificationToken', 'order', 'reservation', 'reservationGuest',
    'eventBooking', 'waitlistEntry', 'enquiry', 'contactMessage', 'review',
    'giftCard', 'newsletterSubscriber', 'jobApplication', 'consentRecord',
    'notificationLog', 'orderItem', 'reservationNote',
    'reservationStatusHistory', 'reviewHelpfulVote', 'giftCardDelivery',
    'giftCardTransaction', 'loyaltyTransaction', 'paymentAttempt',
    'refund', 'uploadAsset', 'invitation', 'staffInvite', 'outboxEvent',
    'idempotencyRecord', 'stripeEvent', 'payment',
  ]) {
    prisma[model] = delegate();
  }
  const storage = {
    delete: jest.fn(opts.deleteImpl ?? (async () => undefined)),
  };
  const service = new CustomersService(
    prisma as unknown as PrismaService,
    storage as never,
  );
  return { service, state, storage };
}

const ROWS: ExportRow[] = [
  // COMPLETED with a downloadable file.
  { id: 'exp-done', fileUrl: 'exports/exp-done.csv', format: 'CSV', status: 'COMPLETED' },
  // RUNNING, no file pointer yet (deterministic key may exist).
  { id: 'exp-running', fileUrl: null, format: 'PDF', status: 'RUNNING' },
  // FAILED but a file pointer remains.
  { id: 'exp-failed', fileUrl: 'exports/exp-failed.csv', format: 'CSV', status: 'FAILED' },
];

describe('round56C anonymize invalidates PII export files', () => {
  it('invalidates in the core transaction and deletes the files after commit', async () => {
    const { service, state, storage } = makeRig({ exportRows: ROWS });

    const result = await service.adminAnonymize(
      CUSTOMER_ID, 'gdpr request', 'admin-1',
    );

    expect(result.scrubbedCounts.exportFilesInvalidated).toBe(3);
    expect(result.scrubbedCounts.exportFileDeleteFailures).toBeUndefined();

    // Invalidation predicate: PII types only (payments excluded),
    // live statuses or a remaining file pointer; fileUrl kept.
    const invalidation = state.exportUpdateManyCalls.find(
      (c) => c.data.status === 'EXPIRED',
    )!;
    expect(invalidation).toBeDefined();
    const where = invalidation.where as {
      type: { in: string[] };
      OR: unknown[];
    };
    expect(where.type.in).toContain('customers');
    expect(where.type.in).toContain('orders');
    expect(where.type.in).not.toContain('payments');
    expect(where.OR).toEqual([
      { status: { in: ['PENDING', 'RUNNING', 'COMPLETED'] } },
      { fileUrl: { not: null } },
    ]);
    expect(invalidation.data.expiresAt).toBeInstanceOf(Date);
    expect(invalidation.data).not.toHaveProperty('fileUrl');

    // Files deleted immediately, including the RUNNING job's
    // deterministic key; pointers nulled only where one existed.
    expect(storage.delete.mock.calls.map((c) => c[0]).sort()).toEqual([
      'exports/exp-done.csv',
      'exports/exp-failed.csv',
      'exports/exp-running.pdf',
    ]);
    const nulled = state.exportUpdateManyCalls
      .filter((c) => c.data.fileUrl === null)
      .map((c) => (c.where as { id: string }).id)
      .sort();
    expect(nulled).toEqual(['exp-done', 'exp-failed']);
  });

  it('a failed file delete keeps the pointer for the purge job and does not fail anonymize', async () => {
    const { service, state } = makeRig({
      exportRows: ROWS,
      deleteImpl: async (key: string) => {
        if (key === 'exports/exp-done.csv') throw new Error('disk gone');
      },
    });

    const result = await service.adminAnonymize(
      CUSTOMER_ID, 'gdpr request', 'admin-1',
    );

    expect(result.anonymized).toBe(true);
    expect(result.scrubbedCounts.exportFilesInvalidated).toBe(3);
    expect(result.scrubbedCounts.exportFileDeleteFailures).toBe(1);
    const nulled = state.exportUpdateManyCalls
      .filter((c) => c.data.fileUrl === null)
      .map((c) => (c.where as { id: string }).id);
    expect(nulled).not.toContain('exp-done');
    expect(nulled).toContain('exp-failed');
  });

  it('no export rows: no invalidation count, no deletes', async () => {
    const { service, storage } = makeRig({ exportRows: [] });
    const result = await service.adminAnonymize(
      CUSTOMER_ID, 'gdpr request', 'admin-1',
    );
    expect(result.scrubbedCounts.exportFilesInvalidated).toBeUndefined();
    expect(storage.delete).not.toHaveBeenCalled();
  });
});
