/**
 * Round 18B money residuals (gift cards):
 *  - admin issue / corporate batch had no idempotency and issued
 *    card-by-card with delivery interleaved: a partial failure plus a
 *    retry re-issued the whole batch (duplicate spendable liability).
 *    Issuance must be atomic (all cards or none, delivery after
 *    commit, best-effort) and an Idempotency-Key must replay the
 *    original batch instead of issuing a second one — without ever
 *    persisting the one-time redemption secret in the replay record.
 */
import { Logger } from '@nestjs/common';
import { GiftCardsAdminCommands } from './gift-cards-admin.commands';
import { GiftCardsIssueCommands } from './gift-cards-issue.commands';

type Rec = Record<string, unknown>;

function giftFakes() {
  const state = {
    cardSeq: 0,
    createCalls: 0,
    failOnCreateCall: -1,
    deliveries: [] as Rec[],
    idem: new Map<string, Rec>(),
  };
  const emailSend = jest.fn(async (_arg: Rec) => ({
    providerRef: 'email_1', stubbed: false,
  }));
  const auditCreate = jest.fn(async (_arg: Rec) => ({}));

  const giftCardCreate = jest.fn(async (arg: Rec) => {
    state.createCalls++;
    if (state.createCalls === state.failOnCreateCall) {
      throw new Error('db exploded mid-batch');
    }
    const data = arg.data as Rec;
    state.cardSeq++;
    return {
      id: `card${state.cardSeq}`,
      code: data.code ?? `EO-GIFT-${1000 + state.cardSeq}`,
      codeLast4: data.codeLast4 ?? '1234',
      balanceCents: data.balanceCents,
      initialAmountCents: data.initialAmountCents,
      recipientName: data.recipientName ?? null,
      recipientEmail: data.recipientEmail ?? null,
      buyerEmail: data.buyerEmail ?? null,
      senderName: data.senderName ?? null,
      message: data.message ?? null,
      deliveryMethod: data.deliveryMethod ?? 'EMAIL_NOW',
      expiresAt: data.expiresAt ?? null,
      status: 'ACTIVE',
    };
  });
  const deliveryCreate = jest.fn(async (arg: Rec) => {
    const row = { id: `del${state.deliveries.length + 1}`, ...(arg.data as Rec) };
    state.deliveries.push(row);
    return row;
  });
  const idemCreate = jest.fn(async (arg: Rec) => {
    const data = arg.data as Rec;
    const k = `${data.scope as string}\n${data.key as string}`;
    if (state.idem.has(k)) {
      throw Object.assign(new Error('unique'), { code: 'P2002' });
    }
    const row: Rec = {
      id: `idem${state.idem.size + 1}`,
      responseStatus: null, responseBody: null,
      createdAt: new Date(), updatedAt: new Date(),
      ...data,
    };
    state.idem.set(k, row);
    return row;
  });
  const idemFindUnique = jest.fn(async (arg: Rec) => {
    const where = (arg.where as Rec).scope_key as Rec;
    return state.idem.get(`${where.scope as string}\n${where.key as string}`) ?? null;
  });
  const applyIdemUpdate = (row: Rec, data: Rec) => {
    Object.assign(row, data, { updatedAt: new Date() });
    return row;
  };
  const idemUpdate = jest.fn(async (arg: Rec) => {
    const row = [...state.idem.values()].find(
      (r) => r.id === (arg.where as Rec).id,
    );
    if (!row) throw new Error('idem row missing');
    return applyIdemUpdate(row, arg.data as Rec);
  });
  const idemUpdateMany = jest.fn(async (arg: Rec) => {
    const where = arg.where as Rec;
    let count = 0;
    for (const row of state.idem.values()) {
      if (where.id && row.id !== where.id) continue;
      if ('responseStatus' in where && row.responseStatus !== where.responseStatus) continue;
      applyIdemUpdate(row, arg.data as Rec);
      count++;
    }
    return { count };
  });
  const idemDeleteMany = jest.fn(async (arg: Rec) => {
    const where = arg.where as Rec;
    let count = 0;
    for (const [k, row] of state.idem.entries()) {
      if (where.id && row.id !== where.id) continue;
      if ('responseStatus' in where && row.responseStatus !== where.responseStatus) continue;
      state.idem.delete(k);
      count++;
    }
    return { count };
  });

  const tx: Rec = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async () => [{ next: 1000 }]),
    giftCard: { create: giftCardCreate },
    giftCardTransaction: { create: jest.fn(async () => ({})) },
    giftCardDelivery: { create: deliveryCreate },
    auditLog: { create: auditCreate },
    idempotencyRecord: {
      create: idemCreate, findUnique: idemFindUnique, update: idemUpdate,
      updateMany: idemUpdateMany, deleteMany: idemDeleteMany,
    },
  };
  const prisma: Rec = {
    $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    giftCard: {
      create: giftCardCreate,
      count: jest.fn(async () => state.cardSeq),
    },
    giftCardDelivery: {
      create: deliveryCreate,
      findFirst: jest.fn(async (arg: Rec) => {
        const giftCardId = (arg.where as Rec).giftCardId;
        return state.deliveries.find(
          (d) => d.giftCardId === giftCardId && d.status === 'PENDING',
        ) ?? null;
      }),
      update: jest.fn(async (arg: Rec) => {
        const row = state.deliveries.find((d) => d.id === (arg.where as Rec).id);
        if (row) Object.assign(row, arg.data as Rec);
        return row ?? {};
      }),
    },
    auditLog: { create: auditCreate },
    idempotencyRecord: {
      create: idemCreate, findUnique: idemFindUnique, update: idemUpdate,
      updateMany: idemUpdateMany, deleteMany: idemDeleteMany,
      delete: jest.fn(async () => ({})),
    },
  };
  const context = {
    getConfig: jest.fn(async () => ({
      amountOptionsCents: [5000], customMinCents: 1000,
      customMaxCents: 100000, neverExpires: true,
    })),
    hmacKey: jest.fn(() => 'test-hmac-key'),
  };
  const issue = new GiftCardsIssueCommands(
    prisma as never, { send: emailSend } as never,
    new Logger('test'), context as never,
  );
  const admin = new GiftCardsAdminCommands(
    prisma as never, context as never, issue,
  );
  return { admin, state, emailSend, auditCreate, giftCardCreate };
}

const corpDto = {
  amountPerCardCents: 5000,
  companyName: 'Acme',
  buyerEmail: 'buyer@acme.example',
  reason: 'holiday',
  recipients: [
    { name: 'Sam', email: 'sam@acme.example' },
    { name: 'Jo', email: 'jo@acme.example' },
  ],
};

describe('round18 corporate batch atomicity + idempotency', () => {
  it('mid-batch failure emails nobody and writes no audit (all-or-none)', async () => {
    const { admin, state, emailSend, auditCreate } = giftFakes();
    state.failOnCreateCall = 2;
    await expect(
      admin.adminCorporateOrder(corpDto as never, 'admin1', 'key-atomic-1'),
    ).rejects.toThrow(/db exploded/);
    expect(emailSend).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it('retry with the same key after a partial failure issues one batch, not two', async () => {
    const { admin, state, emailSend } = giftFakes();
    state.failOnCreateCall = 2;
    await expect(
      admin.adminCorporateOrder(corpDto as never, 'admin1', 'key-retry-1'),
    ).rejects.toThrow(/db exploded/);
    state.failOnCreateCall = -1;
    const out = await admin.adminCorporateOrder(
      corpDto as never, 'admin1', 'key-retry-1',
    ) as Rec;
    expect(out.quantity).toBe(2);
    expect((out.cards as Rec[])).toHaveLength(2);
    expect(emailSend).toHaveBeenCalledTimes(2);
  });

  it('same key + same body replays the original batch without re-issuing', async () => {
    const { admin, state } = giftFakes();
    const dto = { ...corpDto, recipients: undefined, quantity: 2 };
    const first = await admin.adminCorporateOrder(
      dto as never, 'admin1', 'key-replay-1',
    ) as Rec;
    const callsAfterFirst = state.createCalls;
    const second = await admin.adminCorporateOrder(
      dto as never, 'admin1', 'key-replay-1',
    ) as Rec;
    expect(state.createCalls).toBe(callsAfterFirst);
    expect(second.idempotentReplay).toBe(true);
    expect((second.cards as Rec[]).map((c) => c.reference))
      .toEqual((first.cards as Rec[]).map((c) => c.reference));
    // Secrets are shown once: neither the stored replay record nor the
    // replay response may carry the redemption codes.
    const stored = [...state.idem.values()][0]!;
    const firstSecrets = (first.cards as Rec[])
      .map((c) => c.redemptionCode as string);
    expect(firstSecrets.every(Boolean)).toBe(true);
    for (const secret of firstSecrets) {
      expect(JSON.stringify(stored.responseBody)).not.toContain(secret);
      expect(JSON.stringify(second)).not.toContain(secret);
    }
  });

  it('same key + different body is a 409 conflict', async () => {
    const { admin } = giftFakes();
    await admin.adminCorporateOrder(corpDto as never, 'admin1', 'key-conflict-1');
    await expect(admin.adminCorporateOrder(
      { ...corpDto, amountPerCardCents: 6000 } as never,
      'admin1', 'key-conflict-1',
    )).rejects.toThrow(/different request body|already used/i);
  });

  it('delivery failure after issuance does not fail the batch (resend job owns it)', async () => {
    const { admin, emailSend } = giftFakes();
    emailSend.mockRejectedValueOnce(new Error('smtp down'));
    const out = await admin.adminCorporateOrder(
      corpDto as never, 'admin1', 'key-delivery-1',
    ) as Rec;
    expect(out.quantity).toBe(2);
    expect((out.cards as Rec[])[0]).toMatchObject({ deliveryFailed: true });
  });
});

describe('round18 admin single issue idempotency', () => {
  const dto = {
    amountCents: 5000, recipientName: 'Sam',
    recipientEmail: 'sam@example.com', reason: 'goodwill', sendEmail: true,
  };

  it('same key replays without a second card or a stored secret', async () => {
    const { admin, state } = giftFakes();
    const first = await admin.adminIssue(dto as never, 'admin1', 'key-issue-1') as Rec;
    expect(first.redemptionCode).toBeTruthy();
    const second = await admin.adminIssue(dto as never, 'admin1', 'key-issue-1') as Rec;
    expect(state.createCalls).toBe(1);
    expect(second.idempotentReplay).toBe(true);
    expect(second.reference).toBe(first.reference);
    expect(second.redemptionCode ?? null).toBeNull();
    const stored = [...state.idem.values()][0]!;
    expect(JSON.stringify(stored.responseBody))
      .not.toContain(first.redemptionCode as string);
  });

  it('delivery email failure still returns the issued card', async () => {
    const { admin, emailSend } = giftFakes();
    emailSend.mockRejectedValueOnce(new Error('smtp down'));
    const out = await admin.adminIssue(dto as never, 'admin1') as Rec;
    expect(out.reference).toBeTruthy();
    expect(out.deliveryFailed).toBe(true);
  });
});
