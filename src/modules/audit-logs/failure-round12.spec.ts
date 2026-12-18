/**
 * Round-12 failure-mode review: DB down, Stripe down, SMTP down, disk
 * full on uploads, clock skew, overlapping jobs, outbox poison events,
 * partial migrations. Each test pins the graceful error / retry /
 * no-data-loss path; defects found are marked DEFECT (round12).
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Prisma } from '@prisma/client';
import { lastValueFrom, of } from 'rxjs';
import Stripe from 'stripe';
import * as nodemailer from 'nodemailer';
import { toErrorEnvelope } from '../../common/filters/all-exceptions.filter';
import { AuthGuard } from '../../common/guards/auth.guard';
import {
  hashRequestBody,
  IdempotencyInterceptor,
} from '../../common/idempotency/idempotency';
import { JobsService } from '../../common/jobs/jobs.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { PrismaService } from '../../database/prisma.service';
import {
  EmailService,
  isTransientSmtpError,
} from '../../integrations/email/email.service';
import { isTransientDeliveryError } from '../../integrations/sms/sms.service';
import { StorageService } from '../../integrations/storage/storage.service';
import {
  isAmbiguousProviderError,
  StripeService,
} from '../../integrations/stripe/stripe.service';
import { AuthCredentials } from '../auth/auth-credentials';
import { AuthEmailTokens } from '../auth/auth-email-tokens';
import { ExportsService } from '../exports/exports.service';
import {
  evaluateMigrations,
  loadExpectedMigrations,
} from '../health/health.controller';
import { NotificationsDeliveryService } from '../notifications/notifications-delivery.service';
import { NotificationsOutboxService } from '../notifications/notifications-outbox.service';
import { PaymentsService } from '../payments/payments.service';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

type Rec = Record<string, unknown>;
const configFake = {
  get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
};
const stripeErr = (name: string, code?: string) =>
  Object.assign(new Error(`${name} boom`), { name, ...(code ? { code } : {}) });

// ---------------------------------------------------------------- DB down
describe('round12 DB down: graceful 503/409, never 500, never leak', () => {
  const known = (code: string) =>
    new Prisma.PrismaClientKnownRequestError(`db detail ${code} host=secret`, {
      code,
      clientVersion: 'test',
    });

  it.each([
    'P1000', 'P1001', 'P1002', 'P1003', 'P1008', 'P1010', 'P1011',
    'P1013', 'P1014', 'P1017', 'P2021', 'P2022', 'P2024', 'P2028', 'P2037',
  ])('%s (unreachable / pool / partial schema) -> 503 DATABASE_UNAVAILABLE', (code) => {
    const env = toErrorEnvelope(known(code), 'req1');
    expect(env.statusCode).toBe(503);
    expect(env.code).toBe('DATABASE_UNAVAILABLE');
    expect(env.message).not.toContain('secret');
  });

  it('DEFECT (round12): PrismaClientUnknownRequestError -> 503, not 500', () => {
    const err = new Prisma.PrismaClientUnknownRequestError('conn dropped', {
      clientVersion: 'test',
    });
    expect(toErrorEnvelope(err, 'r')).toMatchObject({
      statusCode: 503,
      code: 'DATABASE_UNAVAILABLE',
    });
  });

  it('DEFECT (round12): P2034 deadlock/write-conflict -> 409 retryable (tx rolled back whole)', () => {
    expect(toErrorEnvelope(known('P2034'), 'r')).toMatchObject({
      statusCode: 409,
      code: 'CONFLICT',
    });
  });

  it('readiness ping is bounded and false (not a hang/throw) when DB is down', async () => {
    const svc = Object.create(PrismaService.prototype) as PrismaService;
    (svc as unknown as Rec).$queryRaw = jest.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(svc.ping(50)).resolves.toBe(false);
    (svc as unknown as Rec).$queryRaw = jest.fn(
      () => new Promise((resolve) => setTimeout(resolve, 500)),
    );
    await expect(svc.ping(20)).resolves.toBe(false);
  });

  it('DEFECT (round12): crashed idempotency claim is reclaimable, not 409 for 24h', async () => {
    const updateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const prisma: Rec = {
      idempotencyRecord: {
        create: jest.fn(async () => {
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }),
        findUnique: jest.fn(async () => ({
          id: 'r1',
          requestHash: hashRequestBody({ a: 1 }),
          responseStatus: null,
          responseBody: null,
          expiresAt: new Date(Date.now() + 3_600_000),
          updatedAt: new Date(Date.now() - 11 * 60_000),
        })),
        updateMany,
        update: jest.fn(async () => ({})),
        delete: jest.fn(async () => ({})),
      },
    };
    const service = new IdempotencyInterceptor(
      { get: jest.fn(() => 'orders.create') } as never,
      prisma as never,
    );
    const ctx = {
      getHandler: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { 'idempotency-key': 'k1' },
          body: { a: 1 },
          user: { id: 'u1' },
          method: 'POST',
          path: '/orders',
        }),
        getResponse: () => ({ status: jest.fn(), statusCode: 201 }),
      }),
    } as never;
    const next = { handle: jest.fn(() => of({ ok: true })) };
    await expect(lastValueFrom(service.intercept(ctx, next as never)))
      .resolves.toEqual({ ok: true });
    expect(next.handle).toHaveBeenCalledTimes(1);
    // CAS fenced on the stale updatedAt: exactly one retry reclaims.
    expect((updateMany.mock.calls[0]![0] as Rec).where).toMatchObject({
      id: 'r1',
      responseStatus: null,
    });
  });
});

// ------------------------------------------------------------- Stripe down
describe('round12 Stripe down: ambiguous vs definitive, no double money', () => {
  it('classifies ambiguous (may have taken effect) vs definitive rejections', () => {
    expect(isAmbiguousProviderError(stripeErr('StripeConnectionError'))).toBe(true);
    expect(isAmbiguousProviderError(stripeErr('StripeAPIError'))).toBe(true);
    expect(isAmbiguousProviderError(new Error('db stamp failed'))).toBe(true);
    expect(isAmbiguousProviderError(stripeErr('StripeCardError'))).toBe(false);
    expect(isAmbiguousProviderError(stripeErr('StripeInvalidRequestError'))).toBe(false);
    expect(isAmbiguousProviderError(stripeErr('StripeRateLimitError'))).toBe(false);
    expect(isAmbiguousProviderError(stripeErr('StripeAuthenticationError'))).toBe(false);
  });

  it('filter: Stripe rate limit -> 429, connection -> 504', () => {
    expect(toErrorEnvelope(stripeErr('StripeRateLimitError'), 'r').statusCode).toBe(429);
    expect(toErrorEnvelope(stripeErr('StripeConnectionError'), 'r').statusCode).toBe(504);
  });

  function intentFakes(createPaymentIntent: jest.Mock) {
    const paymentUpdate = jest.fn(async (_arg: Rec) => ({}));
    const prisma: Rec = {
      payment: {
        create: jest.fn(async () => ({ id: 'pay1', attempts: [{ id: 'a1' }] })),
        update: paymentUpdate,
      },
      paymentAttempt: { update: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (arg: unknown) =>
        Array.isArray(arg) ? Promise.all(arg) : (arg as (t: Rec) => unknown)({}),
      ),
    };
    const service = new PaymentsService(
      prisma as never,
      { isConfigured: true, currency: 'usd', createPaymentIntent } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    return { service, paymentUpdate };
  }

  it('DEFECT (round12): ambiguous intent failure keeps row PENDING for idempotent reuse', async () => {
    const { service, paymentUpdate } = intentFakes(
      jest.fn(async () => {
        throw stripeErr('StripeConnectionError');
      }),
    );
    await expect(
      service.createIntent({ purpose: 'ORDER', amountCents: 5000, giftCardId: 'g1' }),
    ).rejects.toThrow(/did not confirm/);
    expect(paymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'PENDING' } }),
    );
  });

  it('definitive intent rejection marks FAILED (safe fresh retry)', async () => {
    const { service, paymentUpdate } = intentFakes(
      jest.fn(async () => {
        throw stripeErr('StripeInvalidRequestError');
      }),
    );
    await expect(
      service.createIntent({ purpose: 'ORDER', amountCents: 5000, giftCardId: 'g1' }),
    ).rejects.toThrow(/could not start/);
    expect(paymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } }),
    );
  });

  it('DEFECT (round12): retry recovers an unstamped intent via the original idempotency key', async () => {
    const pending = {
      id: 'pay1', purpose: 'ORDER', provider: 'STRIPE', status: 'PENDING',
      amountCents: 5000, currency: 'usd', providerRef: null, orderId: 'o1',
      reservationId: null, eventBookingId: null, giftCardId: null,
      providerMeta: { idempotencyKey: 'deposit-key-1' },
      attempts: [{ id: 'a1' }],
    };
    const tx: Rec = {
      $executeRaw: jest.fn(async () => 1),
      payment: {
        findMany: jest.fn(async () => [pending]),
        updateMany: jest.fn(async () => ({ count: 1 })),
        create: jest.fn(async () => {
          throw new Error('must reuse, not create a second payment');
        }),
      },
    };
    const prisma: Rec = {
      payment: {
        findUnique: jest.fn(async () => pending),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const createPaymentIntent = jest.fn(async () => ({
      id: 'pi_recovered', clientSecret: 'cs', status: 'requires_payment_method',
      amountCents: 5000, currency: 'usd', stub: false,
    }));
    const service = new PaymentsService(
      prisma as never,
      { isConfigured: true, currency: 'usd', createPaymentIntent } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const out = await service.createIntent({
      purpose: 'ORDER', amountCents: 5000, orderId: 'o1',
    });
    expect(out.providerRef).toBe('pi_recovered');
    expect(createPaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'deposit-key-1' }),
    );
  }, 15_000);

  it('DEFECT (round12): intent missing at provider is replaced, not 502 forever', async () => {
    const pending = {
      id: 'pay1', purpose: 'ORDER', provider: 'STRIPE', status: 'PENDING',
      amountCents: 5000, currency: 'usd', providerRef: 'pi_gone', orderId: 'o1',
      reservationId: null, eventBookingId: null, giftCardId: null,
      providerMeta: {}, attempts: [{ id: 'a1' }],
    };
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([pending])
      .mockResolvedValueOnce([]);
    const tx: Rec = {
      $executeRaw: jest.fn(async () => 1),
      payment: {
        findMany,
        findUnique: jest.fn(async () => pending),
        findFirst: jest.fn(async () => null),
        updateMany: jest.fn(async () => ({ count: 1 })),
        create: jest.fn(async () => ({
          id: 'pay2', attempts: [{ id: 'a2' }],
        })),
      },
      paymentAttempt: { updateMany: jest.fn(async () => ({ count: 1 })) },
      order: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma: Rec = {
      payment: { update: jest.fn(async () => ({})) },
      paymentAttempt: { update: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (arg: unknown) =>
        Array.isArray(arg)
          ? Promise.all(arg)
          : (arg as (t: Rec) => Promise<unknown>)(tx),
      ),
    };
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true,
        currency: 'usd',
        createPaymentIntent: jest.fn(async () => ({
          id: 'pi_new', clientSecret: 'cs', status: 'requires_payment_method',
          amountCents: 5000, currency: 'usd', stub: false,
        })),
        getClient: () => ({
          paymentIntents: {
            retrieve: jest.fn(async () => {
              throw stripeErr('StripeInvalidRequestError', 'resource_missing');
            }),
          },
        }),
      } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const out = await service.createIntent({
      purpose: 'ORDER', amountCents: 5000, orderId: 'o1',
    });
    expect(out.providerRef).toBe('pi_new');
    expect(out.paymentId).toBe('pay2');
  });

  function refundFakes(refundsCreate: jest.Mock) {
    const payment = {
      id: 'pay1', purpose: 'ORDER', provider: 'STRIPE', status: 'PAID',
      amountCents: 5000, currency: 'usd', providerRef: 'pi_1', orderId: 'o1',
      reservationId: null, giftCardId: null, refunds: [],
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'pay1' }]),
      payment: { findUnique: jest.fn(async () => payment) },
      refund: {
        create: jest.fn(async () => ({
          id: 'r1', paymentId: 'pay1', amountCents: 5000, status: 'PENDING',
        })),
      },
    };
    const refundUpdateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const prisma: Rec = {
      refund: {
        findUnique: jest.fn(async () => null),
        updateMany: refundUpdateMany,
      },
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
    };
    const service = new PaymentsService(
      prisma as never,
      {
        isConfigured: true, currency: 'usd',
        getClient: () => ({ refunds: { create: refundsCreate } }),
      } as never,
      configFake as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    return { service, refundUpdateMany };
  }

  it('DEFECT (round12): ambiguous refund failure stays PENDING/reserved, never frees balance for a second refund', async () => {
    const { service, refundUpdateMany } = refundFakes(
      jest.fn(async () => {
        throw stripeErr('StripeConnectionError');
      }),
    );
    await expect(
      service.refund('pay1', { amountCents: 5000, reason: 'cancel' }),
    ).rejects.toThrow(/outcome is unknown/);
    expect(refundUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } }),
    );
  });

  it('definitive refund rejection marks FAILED and says not refunded', async () => {
    const { service, refundUpdateMany } = refundFakes(
      jest.fn(async () => {
        throw stripeErr('StripeInvalidRequestError');
      }),
    );
    await expect(
      service.refund('pay1', { amountCents: 5000, reason: 'cancel' }),
    ).rejects.toThrow(/was not refunded/);
    expect(refundUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } }),
    );
  });
});

// --------------------------------------------------------------- SMTP down
describe('round12 SMTP down: bounded, retried, queued — not lost', () => {
  it('transient classification: transport/4xx retry, auth/5xx do not', () => {
    expect(isTransientSmtpError({ code: 'ECONNREFUSED' })).toBe(true);
    expect(isTransientSmtpError({ code: 'ETIMEDOUT' })).toBe(true);
    expect(isTransientSmtpError({ responseCode: 421 })).toBe(true);
    expect(isTransientSmtpError({ code: 'EAUTH', responseCode: 535 })).toBe(false);
    expect(isTransientSmtpError({ responseCode: 550 })).toBe(false);
    expect(isTransientDeliveryError({ name: 'TimeoutError' })).toBe(true);
    expect(
      isTransientDeliveryError(
        Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } }),
      ),
    ).toBe(true);
  });

  it('filter: SMTP auth/transport failures -> 502, fetch cause unwrapped', () => {
    expect(toErrorEnvelope({ code: 'EAUTH' }, 'r')).toMatchObject({
      statusCode: 502, code: 'THIRD_PARTY_ERROR',
    });
    const fetchErr = Object.assign(new Error('fetch failed'), {
      cause: { code: 'ECONNREFUSED' },
    });
    expect(toErrorEnvelope(fetchErr, 'r').statusCode).toBe(502);
  });

  function emailService(sendMail: jest.Mock) {
    (nodemailer.createTransport as jest.Mock).mockReturnValue({ sendMail });
    const values: Rec = {
      SMTP_HOST: 'smtp.example', SMTP_PORT: 587, SMTP_SECURE: false,
      SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'from@example',
      NODE_ENV: 'test',
    };
    return new EmailService({
      get: jest.fn((key: string) => values[key]),
    } as never);
  }

  it('retries transient SMTP failures with backoff, then delivers', async () => {
    const sendMail = jest
      .fn()
      .mockRejectedValueOnce({ code: 'ECONNREFUSED', message: 'refused' })
      .mockRejectedValueOnce({ responseCode: 421, message: 'try later' })
      .mockResolvedValueOnce({ messageId: 'm1' });
    const out = await emailService(sendMail).send({
      to: 'a@example', subject: 's', text: 't',
    });
    expect(out).toMatchObject({ delivered: true, providerRef: 'm1' });
    expect(sendMail).toHaveBeenCalledTimes(3);
    // Transporter timeouts are bounded (no multi-minute hang).
    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      }),
    );
  }, 15_000);

  it('definitive SMTP failure is not retried', async () => {
    const sendMail = jest.fn(async () => {
      throw Object.assign(new Error('auth failed'), { code: 'EAUTH' });
    });
    await expect(
      emailService(sendMail).send({ to: 'a@example', subject: 's', text: 't' }),
    ).rejects.toThrow(/auth failed/);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  function deliveryFakes(emailSend: jest.Mock) {
    const logCreate = jest.fn(async (arg: Rec) => ({
      id: 'l1',
      status: (arg.data as Rec).status,
    }));
    const prisma: Rec = {
      notificationTemplate: { findUnique: jest.fn(async () => null) },
      consentRecord: { findFirst: jest.fn(async () => null) },
      siteSetting: { findUnique: jest.fn(async () => null) },
      notificationLog: {
        create: logCreate,
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const delivery = new NotificationsDeliveryService(
      prisma as never,
      { send: emailSend } as never,
      { send: jest.fn() } as never,
    );
    return { delivery, prisma, logCreate };
  }

  it('DEFECT (round12): transient notification failure QUEUES for auto-retry, not terminal FAILED', async () => {
    const { delivery, logCreate } = deliveryFakes(
      jest.fn(async () => {
        throw Object.assign(new Error('smtp down'), { code: 'ECONNREFUSED' });
      }),
    );
    const out = await delivery.send({
      templateKey: 'booking.confirm', channel: 'EMAIL', to: 'g@example',
      variables: { name: 'G', guests: 2, date: '2026-12-20', time: '19:00', code: 'R1' },
    });
    expect(out.status).toBe('QUEUED');
    const data = (logCreate.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.error).toMatch(/^retry:1:/);
    expect(data.body).toContain('R1'); // stored body: exact re-send
  });

  it('definitive notification failure still logs FAILED for admin retry', async () => {
    const { delivery } = deliveryFakes(
      jest.fn(async () => {
        throw Object.assign(new Error('bad mailbox'), { responseCode: 550 });
      }),
    );
    const out = await delivery.send({
      templateKey: 'booking.confirm', channel: 'EMAIL', to: 'g@example',
      variables: { name: 'G', guests: 2, date: 'd', time: 't', code: 'R1' },
    });
    expect(out.status).toBe('FAILED');
  });

  it('flush re-sends a retry-queued row; attempts cap ends in FAILED', async () => {
    const entry = {
      id: 'l1', channel: 'EMAIL', templateKey: 'booking.confirm',
      toAddress: 'g@example', subject: 's', body: 'b',
      status: 'QUEUED', error: 'retry:7:smtp down',
    };
    const { delivery, prisma } = deliveryFakes(
      jest.fn(async () => {
        throw Object.assign(new Error('still down'), { code: 'ECONNREFUSED' });
      }),
    );
    (prisma.notificationLog as Rec).findMany = jest.fn(async () => [entry]);
    const updateMany = (prisma.notificationLog as Rec).updateMany as jest.Mock;
    await delivery.flushQueued(new Date());
    const last = updateMany.mock.calls.at(-1)![0] as Rec;
    expect(last.data).toMatchObject({ status: 'FAILED' });
  });

  it('DEFECT (round12): registration succeeds when verification SMTP is down', async () => {
    const prisma: Rec = {
      user: { findUnique: jest.fn(async () => null) },
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) =>
        cb({
          role: { upsert: jest.fn(async () => ({ id: 'role1' })) },
          user: {
            create: jest.fn(async () => ({
              id: 'u1', email: 'a@example', firstName: 'A', lastName: 'B',
            })),
          },
        }),
      ),
    };
    const credentials = new AuthCredentials(
      prisma as never,
      {
        issueTokens: jest.fn(async () => ({ accessToken: 'at' })),
        toPublicUser: jest.fn(async () => ({ id: 'u1' })),
      } as never,
      {
        sendVerificationEmail: jest.fn(async () => {
          throw Object.assign(new Error('smtp down'), { code: 'ECONNREFUSED' });
        }),
      } as never,
      { warn: jest.fn() } as never,
    );
    await expect(
      credentials.register({
        email: 'a@example', password: 'long-password-1',
        firstName: 'A', lastName: 'B',
      } as never),
    ).resolves.toMatchObject({ tokens: { accessToken: 'at' } });
  });

  it('DEFECT (round12): undelivered reset token is invalidated so cooldown does not block retry', async () => {
    const updateMany = jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const prisma: Rec = {
      user: {
        findFirst: jest.fn(async () => ({
          id: 'u1', email: 'a@example', firstName: 'A',
        })),
      },
      passwordResetToken: {
        findFirst: jest.fn(async () => null),
        updateMany,
      },
      $transaction: jest.fn(async (arg: unknown[]) => Promise.all(arg)),
    };
    const tokens = new AuthEmailTokens(
      prisma as never,
      { get: jest.fn(() => 'https://example') } as never,
      {
        send: jest.fn(async () => {
          throw Object.assign(new Error('smtp down'), { code: 'ECONNREFUSED' });
        }),
      } as never,
      { warn: jest.fn() } as never,
    );
    // passwordResetToken.create/updateMany inside the array transaction
    (prisma.passwordResetToken as Rec).create = jest.fn(async () => ({}));
    await tokens.forgotPassword('a@example');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const invalidations = updateMany.mock.calls.filter(
      (call) =>
        typeof ((call[0] as Rec).where as Rec).tokenHash === 'string' &&
        ((call[0] as Rec).data as Rec).usedAt instanceof Date,
    );
    expect(invalidations.length).toBe(1);
  });
});

// ---------------------------------------------------------- disk full
describe('round12 disk full uploads: atomic writes, 503, no orphans', () => {
  it('filter: ENOSPC/EDQUOT/EROFS -> 503 SERVICE_UNAVAILABLE, not 500', () => {
    for (const code of ['ENOSPC', 'EDQUOT', 'EROFS', 'EIO']) {
      expect(toErrorEnvelope({ code }, 'r')).toMatchObject({
        statusCode: 503,
        code: 'SERVICE_UNAVAILABLE',
      });
    }
  });

  function storageIn(dir: string) {
    const values: Rec = {
      STORAGE_DRIVER: 'local', UPLOAD_DIR: dir, MAX_UPLOAD_MB: 5,
    };
    return new StorageService({
      get: jest.fn((key: string) => values[key]),
    } as never);
  }

  it('put/get roundtrip; overwrite is atomic with no temp litter', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r12-storage-'));
    try {
      const storage = storageIn(dir);
      await storage.put('media/2026/12/a.jpg', Buffer.from('one'));
      await storage.put('media/2026/12/a.jpg', Buffer.from('two-two'));
      await expect(storage.get('media/2026/12/a.jpg')).resolves.toEqual(
        Buffer.from('two-two'),
      );
      const files = readdirSync(join(dir, 'media', '2026', '12'));
      expect(files).toEqual(['a.jpg']); // no .tmp-* left behind
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('DEFECT (round12): failed write leaves previous file intact and errors 503', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r12-storage-'));
    try {
      const storage = storageIn(dir);
      await storage.put('keep.jpg', Buffer.from('original'));
      // A path whose parent is a regular file: mkdir/open fails the
      // same way a full/read-only disk does at the fs layer.
      writeFileSync(join(dir, 'blocker'), 'x');
      await expect(
        storage.put('blocker/inner.jpg', Buffer.from('data')),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      await expect(storage.get('keep.jpg')).resolves.toEqual(
        Buffer.from('original'),
      );
      expect(readdirSync(dir).some((f) => f.includes('.tmp-'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('get: missing file is 404, storage failure is 503 (not masked as 404)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r12-storage-'));
    try {
      const storage = storageIn(dir);
      await expect(storage.get('nope.jpg')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      mkdirSync(join(dir, 'adir'));
      await expect(storage.get('adir')).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('DEFECT (round12): export file is deleted when DB finalize fails (no PII orphan)', async () => {
    const storage = {
      put: jest.fn(async (key: string) => ({ key, url: `/uploads/${key}`, sizeBytes: 1 })),
      delete: jest.fn(async () => undefined),
      get: jest.fn(),
    };
    let lockTaken = false;
    const prisma: Rec = {
      exportJob: {
        create: jest.fn(async () => ({ id: 'job1' })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      order: { findMany: jest.fn(async () => []) },
      // Round 56C: first $transaction is the advisory-lock
      // wrapper; the finalize transaction is the one that fails.
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        if (!lockTaken) {
          lockTaken = true;
          return fn({ $executeRaw: jest.fn(async () => 1) });
        }
        throw Object.assign(new Error('db down'), { code: 'P1001' });
      }),
    };
    const service = new ExportsService(prisma as never, storage as never);
    await expect(
      service.create(
        { type: 'orders', format: 'CSV', range: '7d' } as never,
        { id: 'u1', permissions: ['orders.read'] },
      ),
    ).rejects.toThrow(/db down/);
    expect(storage.delete).toHaveBeenCalledWith('exports/job1.csv');
  });
});

// ------------------------------------------------------------- clock skew
describe('round12 clock skew: JWT tolerance, webhook tolerance, DB clock', () => {
  it('DEFECT (round12): JWT verify allows 30s skew between instances', async () => {
    const verifyAsync = jest.fn(async () => ({
      sub: 'u1', email: 'a@example', role: 'CUSTOMER', type: 'access',
      iat: 1, exp: 2,
    }));
    const guard = new AuthGuard(
      { getAllAndOverride: jest.fn(() => false) } as never,
      { verifyAsync } as never,
      { get: jest.fn(() => 'secret') } as never,
      {
        user: {
          findFirst: jest.fn(async () => ({
            id: 'u1', email: 'a@example', firstName: 'A', role: 'CUSTOMER',
            status: 'ACTIVE', suspendedAt: null, passwordChangedAt: null,
            userRoles: [],
          })),
        },
      } as never,
    );
    const request: Rec = { headers: { authorization: 'Bearer tok' } };
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => request }),
    } as never;
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(verifyAsync).toHaveBeenCalledWith(
      'tok',
      expect.objectContaining({ clockTolerance: 30 }),
    );
  });

  it('Stripe webhook signature: 4-minute skew verifies, 10-minute is rejected', () => {
    const secret = 'whsec_test_round12';
    const values: Rec = {
      STRIPE_SECRET_KEY: 'sk_test_round12',
      STRIPE_WEBHOOK_SECRET: secret,
      STRIPE_CURRENCY: 'usd',
    };
    const service = new StripeService({
      get: jest.fn((key: string) => values[key]),
    } as never);
    const payload = JSON.stringify({
      id: 'evt_1', type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_1' } },
    });
    const signer = new Stripe('sk_test_round12');
    const nowSec = Math.floor(Date.now() / 1000);
    const okHeader = signer.webhooks.generateTestHeaderString({
      payload, secret, timestamp: nowSec - 240,
    });
    expect(
      service.verifyWebhookSignature(Buffer.from(payload), okHeader).id,
    ).toBe('evt_1');
    const staleHeader = signer.webhooks.generateTestHeaderString({
      payload, secret, timestamp: nowSec - 600,
    });
    expect(() =>
      service.verifyWebhookSignature(Buffer.from(payload), staleHeader),
    ).toThrow(/signature verification failed/);
  });
});

// -------------------------------------------------------- jobs overlapping
describe('round12 jobs overlapping: abandoned invocation never overlaps itself', () => {
  function jobsHarness() {
    const drain = jest.fn(async () => ({ sent: 0, failed: 0, dead: 0 }));
    const deleteMany = jest.fn(async () => ({ count: 0 }));
    const prisma: Rec = {
      $transaction: jest.fn(async (arg: unknown) => {
        if (Array.isArray(arg)) return Promise.all(arg);
        return (arg as (tx: Rec) => Promise<void>)({
          $queryRaw: async () => [{ locked: true }],
        });
      }),
      passwordResetToken: { deleteMany, findMany: async () => [] },
      emailVerificationToken: { deleteMany, findMany: async () => [] },
      idempotencyRecord: { deleteMany, findMany: async () => [] },
      authSession: { deleteMany, findMany: async () => [] },
      exportJob: {
        updateMany: jest.fn(async () => ({ count: 0 })),
        findMany: async () => [],
      },
      codeVerificationAttempt: { deleteMany, findMany: async () => [] },
      refreshToken: { deleteMany, findMany: async () => [] },
      invitation: {
        updateMany: jest.fn(async () => ({ count: 0 })),
        findMany: async () => [],
      },
      staffInvite: { deleteMany, findMany: async () => [] },
      outboxEvent: { deleteMany, findMany: async () => [] },
    };
    const jobs = new JobsService(
      { get: jest.fn(() => true) } as never,
      prisma as never,
      { drain } as never,
    );
    (jobs as unknown as Rec).jobTimeoutMs = 20;
    return { jobs, drain };
  }

  it('DEFECT (round12): timed-out job still running is skipped next tick, runs again after settling', async () => {
    const { jobs } = jobsHarness();
    let release!: () => void;
    const job = jest.fn(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    jobs.register('slow-sweep', job);
    await expect(jobs.tick()).resolves.toBe('ran'); // job timed out, abandoned
    expect(job).toHaveBeenCalledTimes(1);
    await expect(jobs.tick()).resolves.toBe('ran'); // skipped: still running
    expect(job).toHaveBeenCalledTimes(1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const third = jobs.tick();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(job).toHaveBeenCalledTimes(2);
    release();
    await expect(third).resolves.toBe('ran');
  }, 15_000);

  it('DB down tick: outcome error, no crash, next tick can run', async () => {
    const { jobs, drain } = jobsHarness();
    drain.mockRejectedValueOnce(new Error('db down'));
    const job = jest.fn(async () => undefined);
    jobs.register('domain', job);
    await expect(jobs.tick()).resolves.toBe('ran'); // drain isolated
    expect(job).toHaveBeenCalledTimes(1);
    expect(jobs.status().ticksRan).toBe(1);
  });
});

// ---------------------------------------------------------- outbox poison
describe('round12 outbox poison: backoff, dead-letter, isolation, DB clock', () => {
  function outboxHarness(
    events: Rec[],
    completion?: jest.Mock,
  ) {
    const queue = [...events];
    const claimSql: string[] = [];
    const tx: Rec = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        claimSql.push(strings.join(''));
        const event = queue.shift();
        return event ? [{ id: event.id, dbNow: new Date() }] : [];
      }),
      outboxEvent: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => {
          const event = events.find((e) => e.id === lastClaimedId);
          return event ? [event] : [];
        }),
      },
    };
    let lastClaimedId = '';
    const origQuery = tx.$queryRaw as jest.Mock;
    tx.$queryRaw = jest.fn(async (strings: TemplateStringsArray) => {
      const rows = await origQuery(strings);
      if (rows[0]) lastClaimedId = rows[0].id;
      return rows;
    });
    const updateMany =
      completion ?? jest.fn(async (_arg: Rec) => ({ count: 1 }));
    const prisma: Rec = {
      $transaction: jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx)),
      outboxEvent: { updateMany },
    };
    return { service: new OutboxService(prisma as never), updateMany, claimSql };
  }

  const event = (over: Rec = {}): Rec => ({
    id: 'e1', eventType: 'x.y', aggregateType: 'A', aggregateId: 'a1',
    payload: {}, attempts: 0, updatedAt: new Date(), ...over,
  });

  it('poison handler: exponential backoff then dead-letter at max attempts', async () => {
    const first = outboxHarness([event()]);
    first.service.registerHandler('x.y', async () => {
      throw new Error('poison');
    });
    const before = Date.now();
    await expect(first.service.drain(1)).resolves.toEqual({
      sent: 0, failed: 1, dead: 0,
    });
    const data = (first.updateMany.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.status).toBe('PENDING');
    expect(data.attempts).toBe(1);
    const delay = (data.availableAt as Date).getTime() - before;
    expect(delay).toBeGreaterThanOrEqual(55_000);
    expect(delay).toBeLessThanOrEqual(70_000);

    const last = outboxHarness([event({ attempts: 4 })]);
    last.service.registerHandler('x.y', async () => {
      throw new Error('poison');
    });
    await expect(last.service.drain(1)).resolves.toEqual({
      sent: 0, failed: 0, dead: 1,
    });
    expect(
      ((last.updateMany.mock.calls[0]![0] as Rec).data as Rec).status,
    ).toBe('DEAD_LETTER');
  });

  it('unknown event type dead-letters visibly instead of vanishing', async () => {
    const { service, updateMany } = outboxHarness([
      event({ eventType: 'from.newer.build', attempts: 4 }),
    ]);
    await expect(service.drain(1)).resolves.toMatchObject({ dead: 1 });
    const data = (updateMany.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.lastError).toMatch(/No outbox handler/);
  });

  it('DEFECT (round12): bookkeeping failure does not abort the rest of the batch', async () => {
    const completion = jest
      .fn()
      .mockRejectedValueOnce(new Error('db blip'))
      .mockResolvedValue({ count: 1 });
    const { service } = outboxHarness(
      [event({ id: 'e1' }), event({ id: 'e2' })],
      completion,
    );
    const handler = jest.fn(async () => undefined);
    service.registerHandler('x.y', handler);
    await expect(service.drain(2)).resolves.toEqual({
      sent: 1, failed: 0, dead: 0,
    });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('DEFECT (round12): same handler registered twice delivers once', async () => {
    const { service } = outboxHarness([event()]);
    const handler = jest.fn(async () => undefined);
    service.registerHandler('x.y', handler);
    service.registerHandler('x.y', handler);
    await service.drain(1);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('DEFECT (round12): claim due/stale checks use the DB clock, not instance clock', async () => {
    const { service, claimSql } = outboxHarness([event()]);
    service.registerHandler('x.y', async () => undefined);
    await service.drain(1);
    const sql = claimSql.join(' ');
    expect(sql).toContain('"availableAt" <= now()');
    expect(sql).toContain('now() -');
    expect(sql).toContain('SKIP LOCKED');
  });

  it('DEFECT (round12): non-object notification payload throws (dead-letters), never silently SENT', async () => {
    const outbox = new NotificationsOutboxService(
      {} as never,
      {} as never,
    );
    await expect(
      outbox.handleOutboxEvent('order.created', 'Order', 'o1', 'poison'),
    ).rejects.toThrow(/non-object payload/);
    await expect(
      outbox.handleOutboxEvent('order.created', 'Order', 'o1', null),
    ).rejects.toThrow(/non-object payload/);
  });
});

// ------------------------------------------------------- migration partial
describe('round12 migration partial: readiness fails closed', () => {
  const expected = [
    { name: '0001_init', checksum: 'aaa' },
    { name: '0002_next', checksum: 'bbb' },
  ];
  const row = (over: Rec): never =>
    ({
      migration_name: '0001_init', checksum: 'aaa',
      finished_at: new Date(), rolled_back_at: null, ...over,
    }) as never;

  it('DEFECT (round12): empty expected set (lost migrations dir) is NOT ready', () => {
    expect(evaluateMigrations([], []).ok).toBe(false);
  });

  it('half-applied migration (started, never finished) is unready + pending', () => {
    const state = evaluateMigrations(expected, [
      row({}),
      row({ migration_name: '0002_next', checksum: 'bbb', finished_at: null }),
    ]);
    expect(state.ok).toBe(false);
    expect(state.failed).toEqual(['0002_next']);
    expect(state.pending).toEqual(['0002_next']);
  });

  it('failed attempt + successful re-apply after rollback is ready', () => {
    const state = evaluateMigrations(expected, [
      row({}),
      row({
        migration_name: '0002_next', checksum: 'bbb',
        finished_at: null, rolled_back_at: new Date(),
      }),
      row({ migration_name: '0002_next', checksum: 'bbb' }),
    ]);
    expect(state.ok).toBe(true);
  });

  it('drifted checksum and unknown newer migration are unready', () => {
    expect(
      evaluateMigrations(expected, [
        row({ checksum: 'tampered' }),
        row({ migration_name: '0002_next', checksum: 'bbb' }),
      ]).drifted,
    ).toEqual(['0001_init']);
    expect(
      evaluateMigrations(expected, [
        row({}),
        row({ migration_name: '0002_next', checksum: 'bbb' }),
        row({ migration_name: '0003_future', checksum: 'ccc' }),
      ]).unknown,
    ).toEqual(['0003_future']);
  });

  it('real migrations on disk load with sha256 checksums, sorted', () => {
    const migrations = loadExpectedMigrations();
    expect(migrations.length).toBeGreaterThanOrEqual(7);
    expect(migrations[0]!.name).toBe('0001_init');
    for (const m of migrations) {
      expect(m.checksum).toMatch(/^[0-9a-f]{64}$/);
    }
    const names = migrations.map((m) => m.name);
    expect(names).toEqual([...names].sort());
  });
});
