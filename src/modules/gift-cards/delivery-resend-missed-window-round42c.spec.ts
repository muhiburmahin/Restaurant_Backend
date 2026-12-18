/**
 * Round 42C missed-window audit: gift-cards.delivery-resend.
 *
 * The resend selection used to require updatedAt >= now - 7d, so a
 * delivery whose last attempt was over 7 days ago — exactly what
 * an outage longer than a week leaves behind — was silently
 * dropped forever: paid card FAILED, recipient never emailed,
 * nothing logged. The attempt cap / backoff / terminal marker /
 * card-state checks are the real bounds; there is now no lower
 * age bound, only the 15-minute floor since the last attempt.
 *
 * The findMany fake honours the where.updatedAt bounds the service
 * actually sends, so re-adding a lower bound fails these tests.
 */
import { GiftCardsIssueCommands } from './gift-cards-issue.commands';

type Rec = Record<string, unknown>;

interface DeliveryRow {
  id: string;
  giftCardId: string;
  status: string;
  error: string | null;
  updatedAt: Date;
  giftCard: { status: string; balanceCents: number; expiresAt: Date | null };
}

/** Every updatedAt bound anywhere in the where tree (42B nests it). */
function updatedAtBounds(where: unknown): Array<{ gte?: Date; lte?: Date }> {
  if (!where || typeof where !== 'object') return [];
  const rec = where as Rec;
  const own = rec.updatedAt && typeof rec.updatedAt === 'object'
    ? [rec.updatedAt as { gte?: Date; lte?: Date }]
    : [];
  return [
    ...own,
    ...Object.values(rec).flatMap((value) =>
      Array.isArray(value)
        ? value.flatMap((item) => updatedAtBounds(item))
        : updatedAtBounds(value)),
  ];
}

function rig(rows: DeliveryRow[]) {
  const wheres: Rec[] = [];
  const findMany = jest.fn(async (arg: Rec) => {
    const where = arg.where as Rec;
    wheres.push(where);
    const bounds = updatedAtBounds(where);
    return rows.filter((row) => {
      if (!(where.status as { in: string[] }).in.includes(row.status)) {
        return false;
      }
      if (row.error?.startsWith('not-deliverable:')) return false;
      // Round 42B: deferred (never-attempted) rows are exempt from
      // the 15-minute floor; every other row must satisfy it. A
      // lower age bound (gte), if re-added, applies to all rows.
      const deferred = row.error?.startsWith('deferred:') ?? false;
      for (const bound of bounds) {
        if (bound.gte && row.updatedAt < bound.gte) return false;
        if (!deferred && bound.lte && row.updatedAt > bound.lte) {
          return false;
        }
      }
      return true;
    });
  });
  const prisma: Rec = {
    giftCardDelivery: {
      findMany,
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const issue = new GiftCardsIssueCommands(
    prisma as never,
    {} as never,
    {
      log: jest.fn(), warn: jest.fn(), error: jest.fn(),
    } as never,
    { hmacKey: () => 'k'.repeat(32) } as never,
  );
  const deliver = jest.fn(async (_giftCardId: string) => true);
  (issue as unknown as Rec).deliverWithFreshSecret = deliver;
  return { issue, wheres, deliver };
}

const NOW = new Date('2026-12-18T17:00:00.000Z');
const DAY_MS = 24 * 3600_000;

function row(
  id: string,
  updatedAt: Date,
  error: string | null = 'resend-attempts:2:smtp down',
): DeliveryRow {
  return {
    id,
    giftCardId: `gc-${id}`,
    status: 'FAILED',
    error,
    updatedAt,
    giftCard: { status: 'ACTIVE', balanceCents: 100, expiresAt: null },
  };
}

describe('round42C gift delivery resend missed window', () => {
  it('a delivery last attempted 30 days ago (long outage) is still resent', async () => {
    const { issue, wheres, deliver } = rig([
      row('old', new Date(NOW.getTime() - 30 * DAY_MS)),
    ]);
    await expect(issue.resendFailedDeliveries(NOW))
      .resolves.toEqual({ resent: 1 });
    expect(deliver).toHaveBeenCalledWith('gc-old', { now: expect.any(Date) });
    // No lower age bound is sent anywhere in the where tree; only
    // the 15-minute floor.
    const bounds = updatedAtBounds(wheres[0]);
    expect(bounds.length).toBeGreaterThan(0);
    for (const bound of bounds) expect(bound.gte).toBeUndefined();
    expect(bounds.map((bound) => bound.lte))
      .toContainEqual(new Date(NOW.getTime() - 15 * 60_000));
  });

  it('stale PENDING from a crashed sender over 7 days ago is recovered too', async () => {
    const pending = row('pending', new Date(NOW.getTime() - 10 * DAY_MS), null);
    pending.status = 'PENDING';
    const { issue, deliver } = rig([pending]);
    await expect(issue.resendFailedDeliveries(NOW))
      .resolves.toEqual({ resent: 1 });
    expect(deliver).toHaveBeenCalledWith('gc-pending', { now: expect.any(Date) });
  });

  it('the 15-minute floor and terminal exclusion still apply at any age', async () => {
    const { issue, deliver } = rig([
      // Attempted 5 minutes ago: backoff floor, not yet due.
      row('fresh', new Date(NOW.getTime() - 5 * 60_000)),
      // Terminally undeliverable long ago: never resent.
      row(
        'terminal',
        new Date(NOW.getTime() - 30 * DAY_MS),
        'not-deliverable: card disabled, expired, or has no balance',
      ),
    ]);
    await expect(issue.resendFailedDeliveries(NOW))
      .resolves.toEqual({ resent: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });
});
