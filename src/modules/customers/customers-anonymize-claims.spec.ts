/**
 * Anonymize vs in-flight claim race (round 39C). The scrub used to
 * update collected outbox/notification ids unconditionally, fencing
 * workers that had already claimed the row and held the payload in
 * memory: a PROCESSING outbox event was dead-lettered under its
 * handler (completion CAS failed, delivered event recorded
 * DEAD_LETTER), an event delivered after the collect scan was flipped
 * SENT -> DEAD_LETTER, and a claimed QUEUED notification was recorded
 * SKIPPED even when the flusher delivered it.
 *
 * Now: core scrub is conditional on current claim state, PROCESSING
 * payloads are scrubbed claim-preservingly in a bounded settle sweep,
 * claimed notifications are scrubbed once settled (fenced only if
 * they outlive the settle budget). Mocked Prisma — no DB. The fake
 * implements just enough where-matching (id/status/error/toAddress,
 * AND/OR, startsWith-not, insensitive equals) to exercise the CAS
 * predicates for real.
 */
import type { PrismaService } from '../../database/prisma.service';
import { CustomersPrivacy } from './customers-privacy';

const CUSTOMER_ID = 'cust-1';
const EMAIL = 'jane.doe@example.com';

type Row = Record<string, unknown> & { id: string };

function matchValue(actual: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
    return actual instanceof Date && cond instanceof Date
      ? actual.getTime() === cond.getTime()
      : actual === cond;
  }
  const c = cond as Record<string, unknown>;
  if ('in' in c) return (c.in as unknown[]).includes(actual);
  if ('equals' in c) {
    return c.mode === 'insensitive'
      ? String(actual).toLowerCase() === String(c.equals).toLowerCase()
      : actual === c.equals;
  }
  if ('not' in c) {
    const not = c.not as Record<string, unknown>;
    if ('startsWith' in not) {
      return typeof actual === 'string'
        && !actual.startsWith(not.startsWith as string);
    }
    return actual !== not;
  }
  if ('startsWith' in c) {
    return typeof actual === 'string'
      && actual.startsWith(c.startsWith as string);
  }
  return actual === cond;
}

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'AND') {
      if (!(cond as Array<Record<string, unknown>>).every((w) => matches(row, w))) {
        return false;
      }
    } else if (key === 'OR') {
      if (!(cond as Array<Record<string, unknown>>).some((w) => matches(row, w))) {
        return false;
      }
    } else if (!matchValue(row[key], cond)) {
      return false;
    }
  }
  return true;
}

function makePrisma() {
  const state = {
    user: {
      id: CUSTOMER_ID, role: 'CUSTOMER', email: EMAIL,
      phone: '+12125550123', firstName: 'Jane', lastName: 'Doe',
      deletedAt: null as Date | null,
    },
    outbox: [] as Row[],
    notifications: [] as Row[],
    auditCreates: [] as Array<Record<string, unknown>>,
    /** Runs inside the core transaction, before the scrub updates. */
    onCoreStart: null as null | (() => void),
  };
  const table = (rows: Row[]) => ({
    findMany: jest.fn(async (args: Record<string, unknown> = {}) => {
      let found = rows.filter((r) =>
        matches(r, args.where as Record<string, unknown> | undefined));
      const cursor = (args.cursor as { id: string } | undefined)?.id;
      if (cursor) {
        found = found.slice(found.findIndex((r) => r.id === cursor) + 1);
      }
      if (typeof args.take === 'number') found = found.slice(0, args.take);
      return found.map((r) => ({ ...r }));
    }),
    updateMany: jest.fn(async (args: {
      where: Record<string, unknown>; data: Record<string, unknown>;
    }) => {
      let count = 0;
      for (const row of rows) {
        if (matches(row, args.where)) {
          Object.assign(row, args.data);
          // Prisma @updatedAt: bumped unless explicitly provided.
          if (args.data.updatedAt === undefined && 'updatedAt' in row) {
            row.updatedAt = new Date();
          }
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: jest.fn(async () => ({ count: 0 })),
    update: jest.fn(async () => ({})),
  });
  const generic = () => ({
    updateMany: jest.fn(async () => ({ count: 0 })),
    deleteMany: jest.fn(async () => ({ count: 0 })),
    update: jest.fn(async () => ({})),
    findMany: jest.fn(async () => []),
  });

  const prisma: Record<string, unknown> = {
    user: {
      findFirst: jest.fn(async () => ({ ...state.user })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.onCoreStart?.();
        Object.assign(state.user, data);
        return { ...state.user };
      }),
    },
    outboxEvent: table(state.outbox),
    notificationLog: table(state.notifications),
    auditLog: {
      findMany: jest.fn(async () => []),
      create: jest.fn(async (args: { data: Record<string, unknown> }) => {
        state.auditCreates.push(args.data);
        return args.data;
      }),
      update: jest.fn(async () => ({})),
    },
    $executeRaw: jest.fn(async () => 1), // round 56C advisory lock
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(prisma)),
  };
  for (const model of [
    'customerProfile', 'authSession', 'refreshToken', 'passwordResetToken',
    'emailVerificationToken', 'order', 'reservation', 'reservationGuest',
    'eventBooking', 'waitlistEntry', 'enquiry', 'contactMessage', 'review',
    'giftCard', 'newsletterSubscriber', 'jobApplication', 'consentRecord',
    'orderItem', 'reservationNote', 'reservationStatusHistory',
    'reviewHelpfulVote', 'giftCardDelivery', 'giftCardTransaction',
    'loyaltyTransaction', 'paymentAttempt', 'refund', 'uploadAsset',
    'invitation', 'staffInvite', 'idempotencyRecord', 'stripeEvent',
    'payment', 'exportJob',
  ]) {
    prisma[model] = generic();
  }
  const privacy = (opts?: { settleBudgetMs?: number; settlePollMs?: number }) =>
    new CustomersPrivacy(prisma as unknown as PrismaService, {
      settleBudgetMs: 2_000, settlePollMs: 5, ...opts,
    });
  return { state, prisma, privacy };
}

function outboxRow(id: string, status: string, extra: Partial<Row> = {}): Row {
  return {
    id, status, attempts: 0, lastError: null,
    payload: { to: EMAIL, name: 'Jane Doe' },
    updatedAt: new Date('2026-12-18T10:00:00Z'),
    ...extra,
  };
}

function notificationRow(id: string, status: string, extra: Partial<Row> = {}): Row {
  return {
    id, status, toAddress: EMAIL, subject: 'Hi Jane',
    body: 'Hello Jane Doe', error: null, providerRef: null, sentAt: null,
    ...extra,
  };
}

const claimToken = (ageMs = 0) =>
  `claimed:${new Date(Date.now() - ageMs).toISOString()}:a0::test-uuid`;

describe('adminAnonymize vs in-flight claims (round 39C)', () => {
  it('PROCESSING outbox: payload scrubbed, claim stamp preserved, handler completion CAS still lands', async () => {
    const { state, prisma, privacy } = makePrisma();
    const claimStamp = new Date('2026-12-18T10:00:00Z');
    state.outbox.push(outboxRow('ob-1', 'PROCESSING', { updatedAt: claimStamp }));
    // Handler finishes mid-sweep: its completion CAS must match.
    const completing = (async () => {
      await new Promise((r) => setTimeout(r, 30));
      const done = await (prisma.outboxEvent as {
        updateMany: (a: unknown) => Promise<{ count: number }>;
      }).updateMany({
        where: { id: 'ob-1', status: 'PROCESSING', updatedAt: claimStamp },
        data: { status: 'SENT', attempts: 1, processedAt: new Date() },
      });
      expect(done.count).toBe(1);
      // Direct send() logs after sending: a fresh PII log created
      // after the core commit must be caught by the sweep.
      state.notifications.push(notificationRow('nl-late', 'SENT'));
    })();

    const result = await privacy().adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');
    await completing;

    const row = state.outbox[0]!;
    expect(row.status).toBe('SENT'); // not fenced to DEAD_LETTER
    expect(row.attempts).toBe(1);
    expect(row.payload).toEqual({ anonymized: true });
    expect(result.scrubbedCounts.outboxInFlight).toBeUndefined();
    const late = state.notifications.find((n) => n.id === 'nl-late')!;
    expect(late.status).toBe('SENT');
    expect(late.toAddress).not.toContain('jane.doe');
    expect(late.body).toBe('[anonymized]');
  });

  it('PROCESSING outbox that never settles: left claimed, payload scrubbed, counted in-flight', async () => {
    const { state, privacy } = makePrisma();
    const claimStamp = new Date('2026-12-18T10:00:00Z');
    state.outbox.push(outboxRow('ob-1', 'PROCESSING', { updatedAt: claimStamp }));

    const result = await privacy({ settleBudgetMs: 60 })
      .adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    const row = state.outbox[0]!;
    expect(row.status).toBe('PROCESSING'); // claim not fenced
    expect(row.updatedAt).toEqual(claimStamp); // CAS token intact
    expect(row.payload).toEqual({ anonymized: true }); // retry/reclaim carries no PII
    expect(result.scrubbedCounts.outboxInFlight).toBe(1);
  });

  it('handler failure re-queues PENDING during sweep: retry cancelled before it can send', async () => {
    const { state, privacy } = makePrisma();
    state.outbox.push(outboxRow('ob-1', 'PROCESSING'));
    setTimeout(() => {
      // Failure CAS lands (stamp was preserved), retry queued with
      // whatever payload is stored — already anonymized — and the
      // sweep then dead-letters it outright.
      Object.assign(state.outbox[0]!, {
        status: 'PENDING', attempts: 1, lastError: 'smtp down',
      });
    }, 30);

    await privacy().adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    expect(state.outbox[0]!.status).toBe('DEAD_LETTER');
    expect(state.outbox[0]!.payload).toEqual({ anonymized: true });
  });

  it('PENDING outbox cancelled, SENT payload scrubbed in place, DEAD_LETTER payload scrubbed', async () => {
    const { state, privacy } = makePrisma();
    state.outbox.push(
      outboxRow('ob-pending', 'PENDING'),
      outboxRow('ob-sent', 'SENT'),
      outboxRow('ob-dead', 'DEAD_LETTER'),
    );

    const result = await privacy().adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    const byId = Object.fromEntries(state.outbox.map((r) => [r.id, r]));
    expect(byId['ob-pending']!.status).toBe('DEAD_LETTER');
    expect(byId['ob-sent']!.status).toBe('SENT');
    expect(byId['ob-dead']!.status).toBe('DEAD_LETTER');
    for (const row of state.outbox) {
      expect(row.payload).toEqual({ anonymized: true });
    }
    expect(result.scrubbedCounts.outboxEvents).toBe(3);
  });

  it('concurrent claim between collect and core: not dead-lettered, claim preserved', async () => {
    const { state, privacy } = makePrisma();
    state.outbox.push(outboxRow('ob-1', 'PENDING'));
    const claimStamp = new Date('2026-12-18T10:05:00Z');
    state.onCoreStart = () => {
      Object.assign(state.outbox[0]!, {
        status: 'PROCESSING', updatedAt: claimStamp,
      });
      setTimeout(() => {
        Object.assign(state.outbox[0]!, { status: 'SENT', attempts: 1 });
      }, 30);
    };

    await privacy().adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    expect(state.outbox[0]!.status).toBe('SENT');
    expect(state.outbox[0]!.payload).toEqual({ anonymized: true });
  });

  it('delivered between collect and core: SENT is not flipped to DEAD_LETTER', async () => {
    const { state, privacy } = makePrisma();
    state.outbox.push(outboxRow('ob-1', 'PENDING'));
    state.onCoreStart = () => {
      Object.assign(state.outbox[0]!, { status: 'SENT', attempts: 1 });
    };

    await privacy().adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    expect(state.outbox[0]!.status).toBe('SENT');
    expect(state.outbox[0]!.payload).toEqual({ anonymized: true });
  });

  it('claimed QUEUED notification: scrubbed after settle, SENT bookkeeping survives', async () => {
    const { state, privacy } = makePrisma();
    const token = claimToken();
    state.notifications.push(notificationRow('nl-1', 'QUEUED', { error: token }));
    setTimeout(() => {
      // Flusher completion CAS (QUEUED + token) lands, then sweep scrubs.
      const row = state.notifications[0]!;
      if (row.status === 'QUEUED' && row.error === token) {
        Object.assign(row, {
          status: 'SENT', error: null, providerRef: 'msg-1',
          sentAt: new Date(), toAddress: EMAIL,
        });
      }
    }, 30);

    const result = await privacy().adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    const row = state.notifications[0]!;
    expect(row.status).toBe('SENT'); // not recorded SKIPPED
    expect(row.providerRef).toBe('msg-1');
    expect(row.toAddress).not.toContain('jane.doe');
    expect(row.body).toBe('[anonymized]');
    expect(result.scrubbedCounts.notificationLogsFencedInFlight).toBeUndefined();
  });

  it('claimed QUEUED notification that never settles: fenced after budget so no stale-lease re-send', async () => {
    const { state, privacy } = makePrisma();
    state.notifications.push(
      notificationRow('nl-1', 'QUEUED', { error: claimToken() }),
    );

    const result = await privacy({ settleBudgetMs: 60 })
      .adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    const row = state.notifications[0]!;
    expect(row.status).toBe('SKIPPED_NO_CONSENT');
    expect(row.toAddress).not.toContain('jane.doe');
    expect(row.body).toBe('[anonymized]');
    expect(result.scrubbedCounts.notificationLogsFencedInFlight).toBe(1);
  });

  it('unclaimed QUEUED cancelled in core; stale claim scrubbed in sweep; SENT/FAILED scrubbed', async () => {
    const { state, privacy } = makePrisma();
    state.notifications.push(
      notificationRow('nl-queued', 'QUEUED'),
      notificationRow('nl-retry', 'QUEUED', {
        error: 'retry:1:marketing:9999999999999:smtp down',
      }),
      notificationRow('nl-stale', 'QUEUED', {
        error: claimToken(11 * 60_000), // lease expired: reclaimable
      }),
      notificationRow('nl-sent', 'SENT'),
      notificationRow('nl-failed', 'FAILED', { error: 'smtp down' }),
    );

    const result = await privacy().adminAnonymize(CUSTOMER_ID, 'gdpr', 'admin-1');

    const byId = Object.fromEntries(state.notifications.map((r) => [r.id, r]));
    expect(byId['nl-queued']!.status).toBe('SKIPPED_NO_CONSENT');
    expect(byId['nl-retry']!.status).toBe('SKIPPED_NO_CONSENT');
    expect(byId['nl-stale']!.status).toBe('SKIPPED_NO_CONSENT');
    expect(byId['nl-sent']!.status).toBe('SENT');
    expect(byId['nl-failed']!.status).toBe('FAILED');
    for (const row of state.notifications) {
      expect(String(row.toAddress)).not.toContain('jane.doe');
      expect(row.body).toBe('[anonymized]');
    }
    expect(result.scrubbedCounts.notificationLogs).toBe(5);
    expect(result.scrubbedCounts.notificationLogsFencedInFlight).toBeUndefined();
  });
});
