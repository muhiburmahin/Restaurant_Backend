/**
 * Round 54B: gift-card handler anchored-now adoption + corporate
 * enquiry payload strip.
 *
 * 53B gave outbox handlers an advancing DB-anchored `event.nowAt`,
 * but the gift-card.purchase.paid handler never forwarded it:
 * issueFromPaidPayment judged scheduled-delivery deliverNow and
 * the expiry base on the instance clock, so an instance ahead of
 * the DB emailed a scheduled card early (secret minted and
 * spendable before its date) and one behind deferred a due card
 * while stamping expiry from its lagging clock. The handler now
 * forwards event.nowAt; direct/stub callers omit it and keep the
 * instance fallback.
 *
 * 53C residual: corporateEnquiry still enqueued enquiry.received
 * with {code, email, name}. It now carries {enquiryId, type}
 * only — the enquiries creation shape — and the notifications
 * handler derives recipient/name/code from the Enquiry row
 * (render pin below).
 */
import { Logger } from '@nestjs/common';
import { NotificationsOutboxService } from '../notifications/notifications-outbox.service';
import {
  DEFAULT_TEMPLATES, renderTemplate,
} from '../notifications/notifications.types';
import { giftCardExpiryDate } from './gift-card-money';
import { GiftCardsIssueCommands } from './gift-cards-issue.commands';
import { GiftCardsPurchaseCommands } from './gift-cards-purchase.commands';
import { GiftCardsService } from './gift-cards.service';

type Rec = Record<string, unknown>;

const HOUR = 3600_000;

// ---------------------------------------------------------- issue rig
function issueRig(metaOver: Rec = {}, onPaymentRead?: () => void) {
  const createdCards: Rec[] = [];
  const createdDeliveries: Rec[] = [];
  const tx: Rec = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async () => [{ next: 1000 }]),
    payment: {
      findUnique: jest.fn(async () => {
        onPaymentRead?.();
        return {
          id: 'pay1', purpose: 'GIFT_CARD_PURCHASE', status: 'PAID',
          amountCents: 5000, refunds: [],
          providerMeta: {
            quantity: 1, amountCents: 5000,
            deliveryMethod: 'EMAIL_SCHEDULED',
            recipientEmail: 'recipient@example.com',
            senderName: 'Ben', buyerEmail: 'buyer@example.com',
            ...metaOver,
          },
        };
      }),
      update: jest.fn(async () => ({})),
    },
    giftCard: {
      create: jest.fn(async ({ data }: { data: Rec }) => {
        createdCards.push(data);
        return { id: 'gc1', ...data };
      }),
      findMany: jest.fn(async () => []),
    },
    giftCardTransaction: { create: jest.fn(async () => ({})) },
    giftCardDelivery: {
      create: jest.fn(async ({ data }: { data: Rec }) => {
        createdDeliveries.push(data);
        return {};
      }),
    },
  };
  const prisma: Rec = {
    $transaction: jest.fn(
      async (cb: (t: unknown) => unknown) => cb(tx),
    ),
    giftCardDelivery: {
      findFirst: jest.fn(async () => ({
        id: 'd1', recipientEmail: 'recipient@example.com',
      })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const email = {
    send: jest.fn(async (..._args: unknown[]) => ({
      delivered: true, stubbed: false, providerRef: 'ref-1',
    })),
  };
  const context = {
    getConfig: jest.fn(async () => ({
      neverExpires: false, expiryMonths: 12,
    })),
    hmacKey: () => 'k'.repeat(32),
  };
  const issue = new GiftCardsIssueCommands(
    prisma as never, email as never, new Logger('test'),
    context as never,
  );
  return { issue, email, createdCards, createdDeliveries };
}

describe('round54B gift paid handler anchored now', () => {
  it('lagging anchor: scheduled card not emailed early, expiry from scheduled date', async () => {
    // Scheduled an hour ago on the instance clock (old code:
    // deliverNow, secret minted), still an hour ahead on the
    // anchored DB clock.
    const scheduled = new Date(Date.now() - HOUR);
    const anchor = new Date(scheduled.getTime() - HOUR);
    const r = issueRig({ scheduledAt: scheduled.toISOString() });
    await r.issue.issueFromPaidPayment('pay1', { nowAt: () => anchor });
    expect(r.email.send).not.toHaveBeenCalled();
    expect(r.createdCards[0]!.codeHash).toBeNull();
    expect(r.createdDeliveries[0]!.status).toBe('SCHEDULED');
    // Expiry base is the scheduled instant (full validity from
    // delivery), not the anchor or the instance clock.
    expect(r.createdCards[0]!.expiresAt).toEqual(
      giftCardExpiryDate(scheduled, 12),
    );
  });

  it('anchor past scheduled date: delivers now, expiry base is the anchor', async () => {
    // Scheduled an hour ahead on the instance clock (old code:
    // deferred), already due on the anchored DB clock.
    const scheduled = new Date(Date.now() + HOUR);
    const anchor = new Date(scheduled.getTime() + HOUR);
    const r = issueRig({ scheduledAt: scheduled.toISOString() });
    await r.issue.issueFromPaidPayment('pay1', { nowAt: () => anchor });
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.createdCards[0]!.codeHash).not.toBeNull();
    expect(r.createdDeliveries[0]!.status).toBe('PENDING');
    expect(r.createdCards[0]!.expiresAt).toEqual(
      giftCardExpiryDate(anchor, 12),
    );
  });

  it('unscheduled card: expiry base is the lagging anchor, not instance now', async () => {
    const anchor = new Date('2026-01-15T12:00:00.000Z');
    const r = issueRig({ deliveryMethod: 'EMAIL_NOW' });
    await r.issue.issueFromPaidPayment('pay1', { nowAt: () => anchor });
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.createdCards[0]!.expiresAt).toEqual(
      giftCardExpiryDate(anchor, 12),
    );
  });

  it('anchor is read at the decision point, not snapshotted at entry', async () => {
    // Advancing anchor: before the scheduled date when the
    // handler starts, past it by the time the payment row has
    // been read inside the transaction.
    const scheduled = new Date(Date.now() + HOUR);
    let anchor = new Date(scheduled.getTime() - HOUR);
    const r = issueRig(
      { scheduledAt: scheduled.toISOString() },
      () => { anchor = new Date(scheduled.getTime() + HOUR); },
    );
    await r.issue.issueFromPaidPayment('pay1', { nowAt: () => anchor });
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.createdDeliveries[0]!.status).toBe('PENDING');
  });

  it('direct/stub caller without nowAt keeps the instance-clock fallback', async () => {
    const scheduled = new Date(Date.now() - HOUR);
    const r = issueRig({ scheduledAt: scheduled.toISOString() });
    await r.issue.issueFromPaidPayment('pay1');
    expect(r.email.send).toHaveBeenCalledTimes(1);
    expect(r.createdDeliveries[0]!.status).toBe('PENDING');
  });

  it('paid handler forwards event.nowAt into issuance', async () => {
    const registerHandler = jest.fn();
    const service = new GiftCardsService(
      {} as never, { get: jest.fn() } as never, {} as never,
      {} as never, { registerHandler } as never,
      { register: jest.fn() } as never,
    );
    const issueSpy = jest.spyOn(service, 'issueFromPaidPayment')
      .mockResolvedValue({ giftCardCodes: [] });
    service.onModuleInit();
    const handler = registerHandler.mock.calls
      .find((call) => call[0] === 'gift-card.purchase.paid')![1] as
      (event: Rec) => Promise<void>;
    const nowAt = () => new Date('2026-12-18T12:00:00.000Z');
    await handler({
      id: 'evt-1', aggregateType: 'Payment', aggregateId: 'pay1',
      eventType: 'gift-card.purchase.paid',
      payload: { paymentId: 'pay1' }, nowAt,
    });
    expect(issueSpy).toHaveBeenCalledTimes(1);
    const opts = issueSpy.mock.calls[0]![1] as Rec;
    expect(opts.nowAt).toBe(nowAt);
    expect(opts.emailMaxAttempts).toBe(1);
  });
});

// ------------------------------------------- corporate enquiry strip
describe('round54B corporate enquiry payload strip', () => {
  async function corporateEnquiry() {
    const outboxCreates: Rec[] = [];
    const tx: Rec = {
      enquiry: {
        create: jest.fn(async ({ data }: { data: Rec }) => ({
          id: 'enq1', code: data.code, status: 'NEW',
        })),
      },
      outboxEvent: {
        create: jest.fn(async ({ data }: { data: Rec }) => {
          outboxCreates.push(data);
          return {};
        }),
      },
    };
    const prisma: Rec = {
      enquiry: { count: jest.fn(async () => 999) },
      $transaction: jest.fn(
        async (cb: (t: unknown) => unknown) => cb(tx),
      ),
    };
    const purchase = new GiftCardsPurchaseCommands(
      prisma as never, {} as never, {} as never, {} as never,
      {} as never,
    );
    const result = await purchase.corporateEnquiry({
      contactName: 'Ada Lovelace',
      contactEmail: 'ada@example.com',
      companyName: 'Analytical Engines Ltd',
      quantity: 10,
      amountPerCardCents: 5000,
    } as never);
    return { result, outboxCreates };
  }

  it('enqueues ids/enums only, matching the 53C enquiry shape', async () => {
    const { result, outboxCreates } = await corporateEnquiry();
    expect(result.reference).toBeTruthy();
    expect(outboxCreates).toHaveLength(1);
    expect(outboxCreates[0]!.aggregateType).toBe('Enquiry');
    expect(outboxCreates[0]!.aggregateId).toBe('enq1');
    expect(outboxCreates[0]!.eventType).toBe('enquiry.received');
    // Exact payload: no code/email/name identity snapshot.
    expect(outboxCreates[0]!.payload).toEqual({
      enquiryId: 'enq1', type: 'CORPORATE_GIFT',
    });
  });

  it('stripped payload renders from Enquiry-row derivation', async () => {
    const { outboxCreates } = await corporateEnquiry();
    const payload = outboxCreates[0]!.payload as Rec;
    const send = jest.fn(async (_params: Rec) => ({ status: 'SENT' }));
    const delivery = {
      send,
      log: jest.fn(async (..._args: unknown[]) => undefined),
      getConfig: jest.fn(async () => ({
        staffEmail: 'staff@example.com',
        quietHours: { startHour: 22, endHour: 8, timezone: 'UTC' },
      })),
    };
    const prisma: Rec = {
      enquiry: {
        findUnique: jest.fn(async () => ({
          id: 'enq1', code: 'EO-CORP-1000',
          guestName: 'Ada Lovelace', guestEmail: 'ada@example.com',
          guestPhone: null, quoteTotalCents: null,
          depositDueCents: null,
        })),
      },
    };
    const handler = new NotificationsOutboxService(
      prisma as never, delivery as never,
    );
    await handler.handleOutboxEvent(
      'enquiry.received', 'Enquiry', 'enq1', payload, 'evt-1',
    );
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0]![0] as Rec;
    expect(sent.to).toBe('ada@example.com');
    const template = DEFAULT_TEMPLATES['enquiry.received']!;
    const rendered = `${renderTemplate(
      template.subject ?? '', sent.variables as Rec,
    )} ${renderTemplate(template.body, sent.variables as Rec)}`;
    expect(rendered).toContain('Ada Lovelace');
    expect(rendered).toContain('EO-CORP-1000');
  });
});
