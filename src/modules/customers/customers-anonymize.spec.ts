/**
 * Anonymize audit scrub (round-2 audit fix): the prior-snapshot redaction
 * used to be `take: 1000` inside the core transaction, so audit rows
 * beyond 1,000 kept PII. It now runs after the core commit in cursor
 * batches of AUDIT_SCRUB_BATCH_SIZE, each in its own transaction, and is
 * resumable by re-running anonymize. Mocked Prisma — no DB.
 */
import type { PrismaService } from '../../database/prisma.service';
import { AUDIT_SCRUB_BATCH_SIZE, CustomersService } from './customers.service';

const CUSTOMER_ID = 'cust-1';
const PII = { email: 'jane.doe@example.com', phone: '+12125550123', password: 'hunter2' };

interface AuditRow {
  id: string;
  before: unknown;
  after: unknown;
  ipAddress: string | null;
}

function auditRows(count: number): AuditRow[] {
  return Array.from({ length: count }, (_, i) => ({
    // Zero-padded so lexicographic id order == creation order, like cuid.
    id: `audit-${String(i).padStart(5, '0')}`,
    before: { ...PII },
    after: { ...PII },
    ipAddress: '203.0.113.7',
  }));
}

/** Minimal in-memory Prisma stand-in covering what adminAnonymize touches. */
function makePrisma(rows: AuditRow[]) {
  const state = {
    user: {
      id: CUSTOMER_ID, role: 'CUSTOMER', email: 'jane.doe@example.com',
      phone: '+12125550123', deletedAt: null as Date | null,
    },
    rows,
    updatedIds: [] as string[],
    findManyArgs: [] as Array<Record<string, unknown>>,
    auditCreates: [] as Array<{ data: Record<string, unknown> }>,
    transactions: 0,
    failOnFindManyCall: -1, // 1-based; -1 = never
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
      findMany: jest.fn(async (args: Record<string, unknown>) => {
        state.findManyArgs.push(args);
        if (state.findManyArgs.length === state.failOnFindManyCall) {
          throw new Error('simulated interruption');
        }
        const cursor = (args.cursor as { id: string } | undefined)?.id;
        const start = cursor
          ? state.rows.findIndex((r) => r.id === cursor) + ((args.skip as number) ?? 0)
          : 0;
        return state.rows
          .slice(start, start + (args.take as number))
          .map((r) => ({
          id: r.id, entityId: CUSTOMER_ID, actorId: 'admin-1',
          before: r.before, after: r.after,
        }));
      }),
      update: jest.fn(async ({ where, data }: {
        where: { id: string }; data: Partial<AuditRow>;
      }) => {
        const row = state.rows.find((r) => r.id === where.id)!;
        Object.assign(row, data);
        state.updatedIds.push(where.id);
        return row;
      }),
      create: jest.fn(async (args: { data: Record<string, unknown> }) => {
        state.auditCreates.push(args);
        return args.data;
      }),
    },
    // Round 56C: anonymize core takes the export/anonymize advisory lock.
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      state.transactions += 1;
      return cb(prisma);
    }),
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
    'idempotencyRecord', 'stripeEvent', 'payment', 'exportJob',
  ]) {
    prisma[model] = delegate();
  }
  const service = new CustomersService(prisma as unknown as PrismaService);
  return { service, state };
}

function expectAllScrubbed(rows: AuditRow[]) {
  for (const row of rows) {
    const json = JSON.stringify(row);
    expect(json).not.toContain('jane.doe');
    expect(json).not.toContain('5550123');
    expect(json).not.toContain('hunter2');
    expect(row.ipAddress).toBeNull();
  }
}

describe('adminAnonymize audit scrub (unbounded, batched)', () => {
  it('processes all 2300 audit rows across 5 cursor batches', async () => {
    const { service, state } = makePrisma(auditRows(2300));

    const result = await service.adminAnonymize(
      CUSTOMER_ID, 'Jane Doe jane.doe@example.com +12125550123 asked', 'admin-1',
    );

    // Round 18A: passwordChangedAt is bumped, not nulled, so a
    // pre-anonymize access token can never revive via pwdAt if the
    // row is ever un-deleted (sessions/refresh already revoked).
    expect(state.user).toMatchObject({ passwordChangedAt: expect.any(Date) });
    expect(result.resumed).toBe(false);
    expect(result.scrubbedCounts.auditLogs).toBe(2300);
    // 1 core transaction + 5 batch transactions (500+500+500+500+300).
    expect(state.transactions).toBe(6);
    expect(state.findManyArgs).toHaveLength(5);
    expect(state.findManyArgs.map((a) => a.take)).toEqual(
      Array(5).fill(AUDIT_SCRUB_BATCH_SIZE),
    );
    // Cursor = last id of the previous batch, skip 1; first page no cursor.
    expect(state.findManyArgs[0]).not.toHaveProperty('cursor');
    expect(state.findManyArgs.slice(1).map((a) => a.cursor)).toEqual([
      { id: 'audit-00499' }, { id: 'audit-00999' },
      { id: 'audit-01499' }, { id: 'audit-01999' },
    ]);
    expect(state.findManyArgs.slice(1).map((a) => a.skip)).toEqual([1, 1, 1, 1]);
    // Every row updated exactly once, PII gone.
    expect(state.updatedIds).toHaveLength(2300);
    expect(new Set(state.updatedIds).size).toBe(2300);
    expectAllScrubbed(state.rows);
    // Final audit row: counts recorded, raw reason/PII never reintroduced.
    expect(state.auditCreates).toHaveLength(1);
    const created = JSON.stringify(state.auditCreates[0]);
    expect(created).not.toContain('jane.doe');
    expect(created).not.toContain('5550123');
    expect(created).not.toContain('Jane Doe');
    expect(state.auditCreates[0]!.data.after).toMatchObject({
      scrubbedCounts: { auditLogs: 2300 },
    });
  });

  it('resumes after an interrupted scrub by re-running anonymize', async () => {
    const { service, state } = makePrisma(auditRows(1200));
    state.failOnFindManyCall = 2; // first batch commits, second blows up

    await expect(
      service.adminAnonymize(CUSTOMER_ID, 'gdpr request', 'admin-1'),
    ).rejects.toThrow('simulated interruption');
    // Core anonymize already committed; rows past batch 1 still hold PII.
    expect(state.user.deletedAt).not.toBeNull();
    expect(JSON.stringify(state.rows[1199])).toContain('jane.doe');
    expect(state.auditCreates).toHaveLength(0);

    state.failOnFindManyCall = -1;
    const result = await service.adminAnonymize(CUSTOMER_ID, 'gdpr request', 'admin-1');

    expect(result.resumed).toBe(true);
    expect(result.scrubbedCounts.auditLogs).toBe(1200);
    expectAllScrubbed(state.rows);
    expect(state.auditCreates).toHaveLength(1);
    expect(state.auditCreates[0]!.data.after).toMatchObject({ resumed: true });
  });

  it('still 404s for a customer deleted outside anonymize', async () => {
    const { service, state } = makePrisma(auditRows(0));
    state.user.deletedAt = new Date(); // email not the anonymous marker
    await expect(
      service.adminAnonymize(CUSTOMER_ID, 'gdpr request', 'admin-1'),
    ).rejects.toThrow(/not found/i);
  });
});
