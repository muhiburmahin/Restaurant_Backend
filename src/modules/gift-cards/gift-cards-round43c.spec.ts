/**
 * Round 43C: gift-card job stage-cap alignment + admin
 * synchronous-delivery cap.
 *
 * The scheduled-delivery (take:100) and delivery-resend
 * (take:50) jobs sent sequentially at the full 3-attempt SMTP
 * budget (~121s worst case each), outliving the 5m job stage
 * cap and monopolising the tick. Both now start a delivery
 * only inside GIFT_CARD_JOB_SEND_BUDGET_MS, keeping the full
 * attempt budget per send (they are the durable retry), and
 * leave unstarted rows untouched so they stay eligible next
 * tick. Admin synchronous paths (issue / resend / corporate)
 * are single-attempt, and the corporate loop additionally
 * defers past GIFT_CARD_ADMIN_DELIVERY_BUDGET_MS to the resend
 * job, so a ~121s send (or 500 of them) no longer outlives
 * the default 60s request timeout.
 */
import { Logger } from '@nestjs/common';
import { JOB_TIMEOUT_MS, TICK_BUDGET_MS } from '../../common/jobs/jobs.service';
import {
  EMAIL_SEND_WORST_CASE_MS, EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS,
} from '../../integrations/email/email.service';
import {
  DEFERRED_GIFT_DELIVERY_ERROR,
  GIFT_CARD_ADMIN_DELIVERY_BUDGET_MS,
  GIFT_CARD_JOB_DB_MARGIN_MS,
  GIFT_CARD_JOB_SEND_BUDGET_MS,
  GiftCardsIssueCommands,
} from './gift-cards-issue.commands';
import { GiftCardsAdminCommands } from './gift-cards-admin.commands';

type Rec = Record<string, unknown>;

/** REQUEST_TIMEOUT_MS default (src/config/env.schema.ts). */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

describe('round43C gift-card job budget arithmetic', () => {
  it('worst-case job run fits exactly inside the stage cap', () => {
    expect(GIFT_CARD_JOB_SEND_BUDGET_MS).toBe(148_750);
    expect(GIFT_CARD_JOB_SEND_BUDGET_MS).toBe(
      JOB_TIMEOUT_MS
      - EMAIL_SEND_WORST_CASE_MS
      - GIFT_CARD_JOB_DB_MARGIN_MS,
    );
    // A delivery starting just inside the budget, taking a
    // full-budget worst case, plus DB margin, ends at the cap.
    expect(
      GIFT_CARD_JOB_SEND_BUDGET_MS
      + EMAIL_SEND_WORST_CASE_MS
      + GIFT_CARD_JOB_DB_MARGIN_MS,
    ).toBe(JOB_TIMEOUT_MS);
    expect(JOB_TIMEOUT_MS).toBeLessThan(TICK_BUDGET_MS);
  });

  it('full 3-attempt budget per send is affordable', () => {
    // Budget is positive, so at least one worst-case send can
    // always start; in fact a second worst-case send still
    // starts inside the window and finishes inside the cap,
    // while a third cannot start. Hence no maxAttempts cut.
    expect(GIFT_CARD_JOB_SEND_BUDGET_MS).toBeGreaterThan(0);
    expect(EMAIL_SEND_WORST_CASE_MS)
      .toBeLessThan(GIFT_CARD_JOB_SEND_BUDGET_MS);
    expect(
      2 * EMAIL_SEND_WORST_CASE_MS + GIFT_CARD_JOB_DB_MARGIN_MS,
    ).toBeLessThanOrEqual(JOB_TIMEOUT_MS);
    expect(2 * EMAIL_SEND_WORST_CASE_MS)
      .toBeGreaterThanOrEqual(GIFT_CARD_JOB_SEND_BUDGET_MS);
  });

  it('admin delivery phase fits the default request timeout', () => {
    // One full-budget send alone outlives it; single-attempt
    // does not, and the corporate start-window + one
    // single-attempt overshoot stays inside it too.
    expect(EMAIL_SEND_WORST_CASE_MS)
      .toBeGreaterThan(DEFAULT_REQUEST_TIMEOUT_MS);
    expect(EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS)
      .toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MS);
    expect(
      GIFT_CARD_ADMIN_DELIVERY_BUDGET_MS
      + EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS,
    ).toBeLessThanOrEqual(DEFAULT_REQUEST_TIMEOUT_MS);
  });
});

// ---------------------------------------------------------- job rig
function jobRig(rows: Rec[]) {
  const updateMany = jest.fn(async (..._args: unknown[]) => ({
    count: 1,
  }));
  const prisma: Rec = {
    giftCardDelivery: {
      findMany: jest.fn(async () => rows),
      updateMany,
    },
  };
  const issue = new GiftCardsIssueCommands(
    prisma as never, {} as never, new Logger('test'),
    { hmacKey: () => 'k'.repeat(32) } as never,
  );
  return { issue, updateMany };
}

/** Run `fn` with Date.now() advancing `stepMs` per delivery. */
async function withAdvancingClock(
  stepMs: number,
  deliveries: jest.Mock,
  fn: () => Promise<void>,
): Promise<void> {
  let fakeNow = 1_000_000;
  const dateNow = jest.spyOn(Date, 'now')
    .mockImplementation(() => fakeNow);
  deliveries.mockImplementation(async () => {
    fakeNow += stepMs;
    return true;
  });
  try {
    await fn();
  } finally {
    dateNow.mockRestore();
  }
}

describe('round43C gift-card job deferral behaviour', () => {
  it('scheduled-delivery defers past the budget, rows stay SCHEDULED', async () => {
    const rows = [1, 2, 3].map((n) => ({
      id: `d${n}`, giftCardId: `gc${n}`,
      giftCard: {
        id: `gc${n}`, status: 'ACTIVE', balanceCents: 100,
        expiresAt: null,
      },
    }));
    const { issue, updateMany } = jobRig(rows);
    const deliver = jest.spyOn(issue, 'deliverWithFreshSecret');
    // 80s per send: starts at 0s and 80s are inside the
    // 148.75s budget; the third would start at 160s, past it.
    await withAdvancingClock(80_000, deliver as never, async () => {
      await expect(issue.deliverDue(new Date()))
        .resolves.toEqual({ delivered: 2 });
    });
    expect(deliver).toHaveBeenCalledTimes(2);
    // Jobs keep the full attempt budget: no maxAttempts cap.
    expect(deliver.mock.calls[0]).toEqual(['gc1', { now: expect.any(Date) }]);
    expect(deliver.mock.calls[1]).toEqual(['gc2', { now: expect.any(Date) }]);
    // Deferred row untouched: still SCHEDULED, due next tick.
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('delivery-resend defers past the budget, markers untouched', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const rows = [1, 2, 3].map((n) => ({
      id: `d${n}`, giftCardId: `gc${n}`,
      giftCard: { status: 'ACTIVE', balanceCents: 100, expiresAt: null },
      // Deferred rows are floor-exempt; a budget deferral must
      // not overwrite the marker or the attempt count.
      error: DEFERRED_GIFT_DELIVERY_ERROR,
      updatedAt: new Date(now.getTime() - 60_000),
    }));
    const { issue, updateMany } = jobRig(rows);
    const deliver = jest.spyOn(issue, 'deliverWithFreshSecret');
    await withAdvancingClock(80_000, deliver as never, async () => {
      await expect(issue.resendFailedDeliveries(now))
        .resolves.toEqual({ resent: 2 });
    });
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[0]).toEqual(['gc1', { now: expect.any(Date) }]);
    // No attempt-marker write for the deferred row.
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('fast sends are not deferred: whole window drains', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const rows = [1, 2, 3].map((n) => ({
      id: `d${n}`, giftCardId: `gc${n}`,
      giftCard: { status: 'ACTIVE', balanceCents: 100, expiresAt: null },
      error: DEFERRED_GIFT_DELIVERY_ERROR,
      updatedAt: new Date(now.getTime() - 60_000),
    }));
    const { issue } = jobRig(rows);
    const deliver = jest.spyOn(issue, 'deliverWithFreshSecret');
    await withAdvancingClock(1_000, deliver as never, async () => {
      await expect(issue.resendFailedDeliveries(now))
        .resolves.toEqual({ resent: 3 });
    });
    expect(deliver).toHaveBeenCalledTimes(3);
  });
});

describe('round43C admin synchronous delivery cap', () => {
  it('admin resend is single-attempt', async () => {
    const prisma: Rec = {
      giftCard: {
        findUnique: jest.fn(async () => ({
          id: 'gc1', code: 'GIFT-1000', status: 'ACTIVE',
        })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const issue = new GiftCardsIssueCommands(
      prisma as never, {} as never, new Logger('test'),
      { hmacKey: () => 'k'.repeat(32) } as never,
    );
    const deliver = jest.spyOn(issue, 'deliverWithFreshSecret')
      .mockResolvedValue(true);
    await expect(issue.adminResendDelivery('gc1', 'admin1'))
      .resolves.toEqual({ id: 'gc1', reference: 'GIFT-1000', sent: true });
    expect(deliver).toHaveBeenCalledWith('gc1', { maxAttempts: 1 });
  });

  it('corporate loop defers past the admin budget, batch-marked', async () => {
    const issued = [1, 2, 3].map((n) => ({
      card: { id: `gc${n}`, code: `GIFT-100${n}`, codeLast4: 'X7K2' },
      secret: `secret-${n}`,
      deliveryRequested: true,
    }));
    let fakeNow = 1_000_000;
    const dateNow = jest.spyOn(Date, 'now')
      .mockImplementation(() => fakeNow);
    const deliverBestEffort = jest.fn(async (..._args: unknown[]) => {
      // Each inline send burns 6s: starts at 0s and 6s are
      // inside the 10s budget; the third starts at 12s, past it.
      fakeNow += 6_000;
      return true;
    });
    const deferDeliveries = jest.fn(async (..._args: unknown[]) => undefined);
    const issue = {
      issueCardsBatch: jest.fn(async () => issued),
      deliverBestEffort,
      deferDeliveries,
    };
    const admin = new GiftCardsAdminCommands(
      {} as never, {} as never, issue as never,
    );
    let out: Rec;
    try {
      out = await admin.adminCorporateOrder({
        amountPerCardCents: 5000,
        companyName: 'Acme',
        buyerEmail: 'buyer@acme.example',
        reason: 'holiday',
        recipients: [1, 2, 3].map((n) => ({
          name: `R${n}`, email: `r${n}@acme.example`,
        })),
      } as never, 'admin1') as Rec;
    } finally {
      dateNow.mockRestore();
    }
    expect(deliverBestEffort).toHaveBeenCalledTimes(2);
    // Admin-path mail is single-attempt.
    expect(deliverBestEffort.mock.calls[0]![2])
      .toEqual({ maxAttempts: 1 });
    const cards = out.cards as Rec[];
    expect(cards[0]).not.toHaveProperty('deliveryDeferred');
    expect(cards[2]).toMatchObject({ deliveryDeferred: true });
    expect(cards[2]).not.toHaveProperty('deliveryFailed');
    // One batch mark for the deferred card, not one per card.
    expect(deferDeliveries).toHaveBeenCalledTimes(1);
    expect(
      (deferDeliveries.mock.calls[0]![0] as Rec[]).map((c) => c.id),
    ).toEqual(['gc3']);
  });

  it('deferDeliveries writes the floor-exempt deferred marker once', async () => {
    const updateMany = jest.fn(async (..._args: unknown[]) => ({
      count: 2,
    }));
    const prisma: Rec = { giftCardDelivery: { updateMany } };
    const issue = new GiftCardsIssueCommands(
      prisma as never, {} as never, new Logger('test'),
      { hmacKey: () => 'k'.repeat(32) } as never,
    );
    await issue.deferDeliveries([
      { id: 'gc1' }, { id: 'gc2' },
    ] as never);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0]![0]).toEqual({
      where: { giftCardId: { in: ['gc1', 'gc2'] }, status: 'PENDING' },
      data: { status: 'FAILED', error: DEFERRED_GIFT_DELIVERY_ERROR },
    });
    // Empty batch is a no-op (no query on the common path).
    await issue.deferDeliveries([]);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});
