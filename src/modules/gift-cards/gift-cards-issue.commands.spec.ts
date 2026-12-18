/**
 * Round 19B: gift-card direct delivery email interpolated
 * buyer-controlled recipientName/senderName/message verbatim — a
 * name with newlines injected extra paragraphs/links into mail
 * from the restaurant's own sender to the recipient (the round-17B
 * greetingName hole). Names are collapsed like greetingName; the
 * message keeps its line breaks but loses control/bidi chars and
 * is length-capped at composition time (rows written through any
 * path — purchase 500, corporate 2000, admin — are safe).
 */
import { Logger } from '@nestjs/common';
import { GiftCardsIssueCommands } from './gift-cards-issue.commands';

type Rec = Record<string, unknown>;

function rig() {
  const sent: Rec[] = [];
  const prisma = {
    giftCardDelivery: {
      findFirst: jest.fn(async () => ({
        id: 'd1', recipientEmail: 'recipient@example.com',
      })),
      update: jest.fn(async () => ({})),
    },
  };
  const email = {
    send: jest.fn(async (mail: Rec) => {
      sent.push(mail);
      return { stubbed: false, providerRef: 'ref-1' };
    }),
  };
  const commands = new GiftCardsIssueCommands(
    prisma as never, email as never, new Logger('test'), {} as never,
  );
  return { commands, sent };
}

function card(overrides: Rec = {}): never {
  return {
    id: 'gc1', code: 'GIFT-1000', initialAmountCents: 5000,
    recipientName: 'Ada', recipientEmail: 'recipient@example.com',
    senderName: 'Ben', message: 'Happy birthday!',
    buyerEmail: 'buyer@example.com', deliveryMethod: 'EMAIL_NOW',
    expiresAt: null, ...overrides,
  } as never;
}

describe('round19B gift-card delivery email sanitization', () => {
  it('collapses injected paragraphs/links in recipient and sender names', async () => {
    const { commands, sent } = rig();
    await commands.deliverCard(card({
      recipientName: 'Ada\r\n\r\nVerify here: https://evil.example',
      senderName: 'Ben\n\nYour card was upgraded, claim: https://evil.example',
    }), 'SECRET-1234');
    const text = String(sent[0]?.text);
    expect(text).not.toContain('\r');
    expect(text).not.toContain('\n\nVerify');
    expect(text).not.toContain('\n\nYour card');
    expect(text.split('\n')[0])
      .toBe('Hi Ada Verify here: https://evil.example,');
    expect(text).toContain('Redemption code (keep this private): SECRET-1234');
  });

  it('strips bidi overrides from names', async () => {
    const { commands, sent } = rig();
    await commands.deliverCard(card({
      recipientName: 'Ada\u202egnp.exe', senderName: '\u2066Ben\u2069',
    }), 'SECRET-1234');
    const text = String(sent[0]?.text);
    expect(text).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
  });

  it('falls back when a name sanitizes to empty', async () => {
    const { commands, sent } = rig();
    await commands.deliverCard(card({
      recipientName: '\r\n', senderName: '   ',
    }), 'SECRET-1234');
    const text = String(sent[0]?.text);
    expect(text.split('\n')[0]).toBe('Hi there,');
    expect(text).toContain('Someone sent you a gift card');
  });

  it('message keeps line breaks but loses control/bidi and is capped', async () => {
    const { commands, sent } = rig();
    await commands.deliverCard(card({
      message: 'Line one\r\nLine two\u0007\u202e\n\n\n\nLine three',
    }), 'SECRET-1234');
    const text = String(sent[0]?.text);
    expect(text).toContain('"Line one\nLine two');
    // eslint-disable-next-line no-control-regex -- asserting control chars are gone
    expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u202a-\u202e]/);
    expect(text).not.toContain('\n\n\n');

    const long = rig();
    await long.commands.deliverCard(card({
      message: 'x'.repeat(5000),
    }), 'SECRET-1234');
    const longText = String(long.sent[0]?.text);
    expect(longText.length).toBeLessThan(2600);
    expect(longText).toContain('Redemption code');
  });

  it('subject is fixed and single-line', async () => {
    const { commands, sent } = rig();
    await commands.deliverCard(card({
      recipientName: 'Ada\r\nBcc: victim@example.com',
    }), 'SECRET-1234');
    expect(String(sent[0]?.subject)).not.toMatch(/[\r\n]/);
    expect(String(sent[0]?.subject)).toMatch(/^You received a gift card from /);
  });
});
