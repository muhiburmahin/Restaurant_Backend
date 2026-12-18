/**
 * Round 17D money adversarial regressions (gift cards):
 *  - purchase-refund clawback records only what it actually clawed:
 *    marking the full refund "applied" when the balance was already
 *    redeemed leaves restored balance spendable with no clawback left;
 *  - an untouched card in a multi-card clawback keeps ACTIVE status;
 *  - admin top-up back to face value restores ACTIVE, not
 *    PARTIALLY_REDEEMED;
 *  - the pending-order meta is passed to createIntent atomically
 *    instead of a post-create update a fast paid webhook can beat.
 */
import { GiftCardsPurchaseCommands } from './gift-cards-purchase.commands';
import { GiftCardsAdminCommands } from './gift-cards-admin.commands';

type Rec = Record<string, unknown>;

function purchaseFakes(cards: Rec[], refundedCents: number, paymentCents: number) {
  const cardUpdates: Rec[] = [];
  const paymentUpdates: Rec[] = [];
  const byId = new Map(cards.map((c) => [c.id as string, c]));
  const tx: Rec = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async () => []),
    payment: {
      findUnique: jest.fn(async () => ({
        id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', amountCents: paymentCents,
        giftCardId: cards[0]?.id ?? null,
        providerMeta: {
          issuedGiftCardIds: cards.map((c) => c.id),
          giftRefundAppliedCents: 0,
        },
        refunds: [{ amountCents: refundedCents, status: 'SUCCEEDED' }],
      })),
      update: jest.fn(async (arg: Rec) => {
        paymentUpdates.push(arg.data as Rec);
        return {};
      }),
    },
    giftCard: {
      findUnique: jest.fn(async (arg: Rec) =>
        byId.get((arg.where as Rec).id as string) ?? null),
      update: jest.fn(async (arg: Rec) => {
        cardUpdates.push({ id: (arg.where as Rec).id, ...(arg.data as Rec) });
        return {};
      }),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    giftCardTransaction: { create: jest.fn(async () => ({})) },
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (cb: (t: Rec) => Promise<void>) => cb(tx)),
  };
  const purchase = new GiftCardsPurchaseCommands(
    prisma as never, {} as never, {} as never, {} as never, {} as never,
  );
  return { purchase, cardUpdates, paymentUpdates };
}

describe('round17 purchase-refund clawback applied marker', () => {
  it('records only the balance actually clawed back', async () => {
    // $100 card, $80 already redeemed, $50 purchase refund: only the
    // $20 remaining balance can be clawed now. The other $30 must stay
    // outstanding so a later balance restore is clawed too.
    const { purchase, paymentUpdates } = purchaseFakes(
      [{ id: 'c1', balanceCents: 2000, initialAmountCents: 10000, status: 'PARTIALLY_REDEEMED' }],
      5000, 10000,
    );
    await purchase.handlePurchaseRefunded('pay1');
    expect(paymentUpdates).toHaveLength(1);
    expect(
      (paymentUpdates[0]!.providerMeta as Rec).giftRefundAppliedCents,
    ).toBe(2000);
  });

  it('an untouched card in a multi-card clawback stays ACTIVE', async () => {
    const { purchase, cardUpdates } = purchaseFakes(
      [
        { id: 'c1', balanceCents: 5000, initialAmountCents: 5000, status: 'ACTIVE' },
        { id: 'c2', balanceCents: 5000, initialAmountCents: 5000, status: 'ACTIVE' },
      ],
      3000, 10000,
    );
    await purchase.handlePurchaseRefunded('pay1');
    const c2 = cardUpdates.find((u) => u.id === 'c2');
    expect(c2).toMatchObject({ balanceCents: 5000, status: 'ACTIVE' });
  });
});

describe('round17 admin adjust status derivation', () => {
  it('top-up back to face value is ACTIVE again', async () => {
    const cardUpdates: Rec[] = [];
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      giftCard: {
        findUnique: jest.fn(async () => ({
          id: 'c1', code: 'EO-GIFT-1000', codeLast4: '1234',
          balanceCents: 2000, initialAmountCents: 5000,
          status: 'PARTIALLY_REDEEMED',
        })),
        update: jest.fn(async (arg: Rec) => {
          cardUpdates.push(arg.data as Rec);
          return {
            id: 'c1', code: 'EO-GIFT-1000', codeLast4: '1234',
            balanceCents: (arg.data as Rec).balanceCents,
            status: (arg.data as Rec).status,
          };
        }),
      },
      giftCardTransaction: { create: jest.fn(async () => ({})) },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const admin = new GiftCardsAdminCommands(
      prisma as never, {} as never, {} as never,
    );
    const out = await admin.adminAdjust('c1', 3000, 'goodwill top-up', 'admin1');
    expect(out).toMatchObject({ balanceCents: 5000, status: 'ACTIVE' });
    expect(cardUpdates[0]).toMatchObject({ status: 'ACTIVE' });
  });
});

describe('round17 gift order meta is atomic with payment creation', () => {
  it('passes providerMeta into createIntent and never patches it after', async () => {
    const paymentUpdate = jest.fn(async () => ({ id: 'pay1' }));
    const createIntent = jest.fn(async (_arg: Rec) => ({
      paymentId: 'pay1', clientSecret: 's', providerRef: 'pi_1', stub: false,
    }));
    const prisma: Rec = { payment: { update: paymentUpdate } };
    const context = {
      getConfig: jest.fn(async () => ({
        amountOptionsCents: [5000], customMinCents: 1000,
        customMaxCents: 100000, neverExpires: true,
      })),
    };
    const purchase = new GiftCardsPurchaseCommands(
      prisma as never,
      { get: jest.fn(() => 'test') } as never,
      { createIntent } as never,
      context as never,
      {} as never,
    );
    const out = await purchase.createOrder({
      amountCents: 5000, quantity: 1, deliveryMethod: 'EMAIL_NOW',
      recipientEmail: 'r@example.com', senderName: 'Sam',
      buyerEmail: 'b@example.com',
    } as never);
    expect(out.orderId).toBe('pay1');
    expect(createIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        providerMeta: expect.objectContaining({
          amountCents: 5000, quantity: 1, buyerEmail: 'b@example.com',
        }),
      }),
    );
    expect(paymentUpdate).not.toHaveBeenCalled();
  });
});
