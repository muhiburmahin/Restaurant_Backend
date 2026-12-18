/**
 * Round 42B: gift-card outbox handler timeout alignment.
 *
 * The paid handler emails up to quantity 20 cards sequentially;
 * at the full 3-attempt SMTP budget that worst case (~20 x 121s)
 * fits no handler timeout inside the outbox/tick budgets, so the
 * drainer abandoned it mid-loop at the 30s default. Now the
 * handler path is single-attempt (a failure lands on the
 * delivery row for the resend job), inline delivery is
 * time-boxed with overflow deferred to that job's next tick,
 * and both gift handlers register explicit timeouts derived
 * from the exported worst-case constants.
 */
import { Logger } from '@nestjs/common';
import {
  JOB_TIMEOUT_MS, TICK_BUDGET_MS,
} from '../../common/jobs/jobs.service';
import {
  OUTBOX_CLAIM_STALE_MS, OUTBOX_HANDLER_TIMEOUT_MS,
} from '../../common/outbox/outbox.service';
import {
  EMAIL_SEND_WORST_CASE_MS, EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS,
} from '../../integrations/email/email.service';
import {
  DEFERRED_GIFT_DELIVERY_ERROR,
  GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS,
  GIFT_CARD_PAID_HANDLER_TIMEOUT_MS,
  GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS,
  GIFT_CARD_TX_MAX_WAIT_MS, GIFT_CARD_TX_TIMEOUT_MS,
  GiftCardsIssueCommands, isDeferredGiftDelivery,
} from './gift-cards-issue.commands';
import { GiftCardsService } from './gift-cards.service';

type Rec = Record<string, unknown>;

describe('round42B gift-card handler timeout arithmetic', () => {
  it('paid timeout covers the bounded worst case and fits every budget', () => {
    // The old misalignment, stated: even ONE full-budget send
    // outlived the default, and quantity 20 (DTO @Max(20))
    // sequential sends fit no timeout at all — hence the inline
    // budget + deferral, not just a bigger timeout.
    expect(EMAIL_SEND_WORST_CASE_MS)
      .toBeGreaterThan(OUTBOX_HANDLER_TIMEOUT_MS);
    expect(20 * EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS)
      .toBeGreaterThan(OUTBOX_CLAIM_STALE_MS - 60_000);

    expect(GIFT_CARD_PAID_HANDLER_TIMEOUT_MS).toBe(160_000);
    expect(GIFT_CARD_PAID_HANDLER_TIMEOUT_MS).toBe(
      GIFT_CARD_TX_MAX_WAIT_MS
      + GIFT_CARD_TX_TIMEOUT_MS
      + GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS
      + EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS
      + 30_000,
    );
    // Inside the outbox deliver budget (claim stale - 1m) so the
    // event cannot be reclaimed mid-send; stage cap + overshoot
    // inside the tick; delivery claim lease (15m fresh-PENDING
    // fence in deliverWithFreshSecret) outlives the timeout.
    expect(GIFT_CARD_PAID_HANDLER_TIMEOUT_MS)
      .toBeLessThan(OUTBOX_CLAIM_STALE_MS - 60_000);
    expect(JOB_TIMEOUT_MS + GIFT_CARD_PAID_HANDLER_TIMEOUT_MS)
      .toBeLessThanOrEqual(TICK_BUDGET_MS);
    expect(15 * 60_000).toBeGreaterThan(GIFT_CARD_PAID_HANDLER_TIMEOUT_MS);
  });

  it('refunded (DB-only) timeout gives headroom over its transaction', () => {
    expect(GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS).toBe(60_000);
    expect(GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS).toBeGreaterThan(
      GIFT_CARD_TX_MAX_WAIT_MS + GIFT_CARD_TX_TIMEOUT_MS,
    );
    expect(GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS)
      .toBeLessThan(OUTBOX_CLAIM_STALE_MS - 60_000);
    expect(JOB_TIMEOUT_MS + GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS)
      .toBeLessThanOrEqual(TICK_BUDGET_MS);
  });

  it('both handlers register explicit timeouts', () => {
    const registerHandler = jest.fn();
    const service = new GiftCardsService(
      {} as never, { get: jest.fn() } as never, {} as never,
      {} as never, { registerHandler } as never,
      { register: jest.fn() } as never,
    );
    service.onModuleInit();
    const byEvent = new Map(
      registerHandler.mock.calls.map((call) => [call[0], call[2]]),
    );
    expect(byEvent.get('gift-card.purchase.paid')).toEqual({
      timeoutMs: GIFT_CARD_PAID_HANDLER_TIMEOUT_MS,
    });
    expect(byEvent.get('gift-card.purchase.refunded')).toEqual({
      timeoutMs: GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS,
    });
  });
});

// ---------------------------------------------------------- issue rig
function issueRig(quantity: number, metaOver: Rec = {}) {
  let cardSeq = 0;
  const tx: Rec = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async () => [{ next: 1000 }]),
    payment: {
      findUnique: jest.fn(async () => ({
        id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', status: 'PAID',
        amountCents: 5000 * quantity, refunds: [],
        providerMeta: {
          quantity, amountCents: 5000, deliveryMethod: 'EMAIL_NOW',
          recipientEmail: 'recipient@example.com',
          senderName: 'Ben', buyerEmail: 'buyer@example.com',
          ...metaOver,
        },
      })),
      update: jest.fn(async () => ({})),
    },
    giftCard: {
      create: jest.fn(async ({ data }: { data: Rec }) => ({
        id: `gc${++cardSeq}`, ...data,
      })),
      findMany: jest.fn(async () => [{ id: 'gc1', code: 'GIFT-1000' }]),
    },
    giftCardTransaction: { create: jest.fn(async () => ({})) },
    giftCardDelivery: { create: jest.fn(async () => ({})) },
  };
  const deliveryUpdateMany = jest.fn(async (..._args: unknown[]) => ({
    count: 1,
  }));
  const prisma: Rec = {
    $transaction: jest.fn(
      async (cb: (t: unknown) => unknown) => cb(tx),
    ),
    giftCardDelivery: {
      findFirst: jest.fn(async ({ where }: { where: Rec }) => ({
        id: `d-${String(where.giftCardId)}`,
        recipientEmail: 'recipient@example.com',
      })),
      update: jest.fn(async () => ({})),
      updateMany: deliveryUpdateMany,
    },
  };
  const email = {
    send: jest.fn(async (..._args: unknown[]) => ({
      delivered: true, stubbed: false, providerRef: 'ref-1',
    })),
  };
  const context = {
    getConfig: jest.fn(async () => ({ neverExpires: true })),
    hmacKey: () => 'k'.repeat(32),
  };
  const issue = new GiftCardsIssueCommands(
    prisma as never, email as never, new Logger('test'),
    context as never,
  );
  return { issue, email, deliveryUpdateMany };
}

describe('round42B gift-card handler delivery path', () => {
  it('handler path is single-attempt and defers past the inline budget', async () => {
    const { issue, email, deliveryUpdateMany } = issueRig(3);
    let fakeNow = 1_000_000;
    const dateNow = jest.spyOn(Date, 'now')
      .mockImplementation(() => fakeNow);
    // Each send burns 70s of the 60s inline budget: card 1 is
    // emailed inline, cards 2-3 defer to the resend job.
    email.send.mockImplementation(async () => {
      fakeNow += 70_000;
      return { delivered: true, stubbed: false, providerRef: 'ref-1' };
    });
    try {
      const result = await issue.issueFromPaidPayment('pay1', {
        inlineDeliveryBudgetMs:
          GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS,
        emailMaxAttempts: 1,
      });
      expect(result.giftCardCodes).toHaveLength(3);
    } finally {
      dateNow.mockRestore();
    }
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0]![1]).toEqual({ maxAttempts: 1 });
    const deferred = deliveryUpdateMany.mock.calls.filter(
      (call) => (call[0] as Rec).data
        && ((call[0] as Rec).data as Rec).error
          === DEFERRED_GIFT_DELIVERY_ERROR,
    );
    expect(deferred).toHaveLength(2);
    expect(isDeferredGiftDelivery(DEFERRED_GIFT_DELIVERY_ERROR))
      .toBe(true);
  });

  it('direct callers keep the full attempt budget and no inline cap', async () => {
    const { issue, email } = issueRig(1);
    await issue.issueFromPaidPayment('pay1');
    expect(email.send).toHaveBeenCalledTimes(1);
    // No maxAttempts cap passed: EmailService default (3).
    expect(email.send.mock.calls[0]![1]).toBeUndefined();
  });

  it('redelivery after issuance is a no-op (no duplicate email)', async () => {
    const { issue, email } = issueRig(1, {
      issuedGiftCardIds: ['gc1'],
    });
    const result = await issue.issueFromPaidPayment('pay1', {
      inlineDeliveryBudgetMs:
        GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS,
      emailMaxAttempts: 1,
    });
    expect(result.giftCardCodes).toEqual(['GIFT-1000']);
    expect(email.send).not.toHaveBeenCalled();
  });

  it('resend job picks deferred rows next tick, failures keep the floor', async () => {
    const now = new Date('2026-12-18T17:00:00Z');
    const row = (error: string): Rec => ({
      id: 'd1', giftCardId: 'gc1',
      giftCard: { status: 'ACTIVE', balanceCents: 100, expiresAt: null },
      error, updatedAt: new Date(now.getTime() - 60_000),
    });
    const findMany = jest.fn(async (..._args: unknown[]) => [
      row(DEFERRED_GIFT_DELIVERY_ERROR),
    ]);
    const prisma: Rec = {
      giftCardDelivery: {
        findMany, updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const issue = new GiftCardsIssueCommands(
      prisma as never, {} as never, new Logger('test'),
      { hmacKey: () => 'k'.repeat(32) } as never,
    );
    const deliver = jest.spyOn(issue, 'deliverWithFreshSecret')
      .mockResolvedValue(true);

    // Deferred 1m ago: eligible immediately (query exempts the
    // marker from the 15m floor, backoff check skips it).
    await expect(issue.resendFailedDeliveries(now))
      .resolves.toEqual({ resent: 1 });
    // Round 52C: resend threads the advancing anchored now.
    expect(deliver).toHaveBeenCalledWith('gc1', {
      now: expect.any(Date),
    });
    const where = (findMany.mock.calls[0]![0] as Rec).where as Rec;
    expect(JSON.stringify(where.AND)).toContain('deferred:');

    // A genuine failure 1m ago still waits out the backoff.
    deliver.mockClear();
    findMany.mockResolvedValue([row('smtp down')]);
    await expect(issue.resendFailedDeliveries(now))
      .resolves.toEqual({ resent: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });
});
