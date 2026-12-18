/**
 * Round 18A cross-cutting residuals:
 * 1. orders optional-auth lacked AuthGuard's INVITED check.
 * 3. Notification templates interpolated guest-controlled names
 *    verbatim (greeting/paragraph injection in bodies; an admin
 *    template putting {name} in the subject allowed CRLF header
 *    injection).
 */
import { createHmac } from 'crypto';
import { resolveOptionalAuthUserId } from '../orders/optional-auth';
import { renderTemplate } from './notifications.types';
import { NotificationsDeliveryService } from './notifications-delivery.service';

const SECRET = 'round18a-secret';

function bearer(pwdAt: number): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const payload = b64({
    sub: 'user-1', type: 'access', pwdAt,
    exp: Math.floor(Date.now() / 1000) + 900,
  });
  const sig = createHmac('sha256', SECRET)
    .update(`${head}.${payload}`).digest('base64url');
  return `Bearer ${head}.${payload}.${sig}`;
}

describe('round18A: optional-auth mirrors AuthGuard INVITED check', () => {
  const stamp = new Date('2026-12-18T00:00:00.000Z');
  const account = (status: string) => async () => ({
    status, suspendedAt: null, deletedAt: null, passwordChangedAt: stamp,
  });

  it('INVITED account resolves to guest even with a current token', async () => {
    await expect(
      resolveOptionalAuthUserId(bearer(stamp.getTime()), SECRET, account('INVITED')),
    ).resolves.toBeNull();
  });

  it('ACTIVE account still resolves', async () => {
    await expect(
      resolveOptionalAuthUserId(bearer(stamp.getTime()), SECRET, account('ACTIVE')),
    ).resolves.toBe('user-1');
  });
});

describe('round18A: template variable injection', () => {
  const evil = 'Evil\r\n\r\nVerify here: https://evil.example\u0007';

  it('collapses control chars/newlines in interpolated values, keeps template newlines', () => {
    const out = renderTemplate('Hi {name},\n\nYour code is {code}.', {
      name: evil, code: 'EO-1',
    });
    expect(out).toBe(
      'Hi Evil Verify here: https://evil.example,'
      + '\n\nYour code is EO-1.',
    );
    expect(out).not.toContain('\r');
  });

  it('delivery: subject is single-line even if template/name carry CRLF', async () => {
    const sent: Array<{ subject: string; text: string }> = [];
    const prisma = {
      notificationTemplate: {
        findUnique: jest.fn(async () => ({
          subject: 'Hi {name}\r\nBcc: victim@example.com',
          body: 'Hi {name}, welcome.',
          isEnabled: true,
        })),
      },
      notificationLog: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'log-1', ...data,
        })),
      },
      consentRecord: { findFirst: jest.fn(async () => null) },
    };
    const email = {
      send: jest.fn(async (m: { subject: string; text: string }) => {
        sent.push(m);
        return { stubbed: false, providerRef: 'ref-1' };
      }),
    };
    const delivery = new NotificationsDeliveryService(
      prisma as never, email as never, { send: jest.fn() } as never,
    );
    await delivery.send({
      templateKey: 'booking.confirm', channel: 'EMAIL',
      to: 'guest@example.com', variables: { name: evil },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).not.toMatch(/[\r\n]/);
    expect(sent[0]!.subject).toBe(
      'Hi Evil Verify here: https://evil.example Bcc: victim@example.com',
    );
    expect(sent[0]!.text).toBe(
      'Hi Evil Verify here: https://evil.example, welcome.',
    );
  });
});
