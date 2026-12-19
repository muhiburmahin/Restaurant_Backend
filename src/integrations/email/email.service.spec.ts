import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type { Env } from '../../config/env.schema';
import { EmailService } from './email.service';

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

function makeConfig(overrides: Partial<Env> = {}): ConfigService<Env, true> {
  const values: Record<string, unknown> = {
    NODE_ENV: 'production',
    EMAIL_HOST: 'smtp.gmail.com',
    EMAIL_PORT: 587,
    EMAIL_SECURE: false,
    EMAIL_USER: 'restaurant@gmail.com',
    EMAIL_PASS: 'app-password-16ch',
    EMAIL_FROM: 'Ember & Oak <restaurant@gmail.com>',
    ...overrides,
  };
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService<Env, true>;
}

describe('EmailService (Gmail SMTP)', () => {
  const mockedCreateTransport = nodemailer.createTransport as jest.Mock;

  beforeEach(() => {
    mockedCreateTransport.mockReset();
  });

  it('returns stubbed=true and delivered=false when EMAIL_HOST/SMTP_HOST is unset', async () => {
    const service = new EmailService(
      makeConfig({ EMAIL_HOST: undefined, SMTP_HOST: undefined }),
    );
    expect(service.isConfigured).toBe(false);
    const res = await service.send({
      to: 'guest@example.com',
      subject: 'Reservation confirmed',
      text: 'See you at 7pm.',
    });
    expect(res).toEqual({ delivered: false, stubbed: true });
  });

  it('creates Gmail SMTP transport with EMAIL_* credentials and sends mail', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: '<msg-1@gmail.com>' });
    mockedCreateTransport.mockReturnValue({ sendMail });

    const service = new EmailService(makeConfig());
    expect(service.isConfigured).toBe(true);

    const res = await service.send({
      to: 'guest@example.com',
      subject: 'Booking confirmed',
      text: 'Table for 2 at 19:00.',
    });

    expect(mockedCreateTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        auth: { user: 'restaurant@gmail.com', pass: 'app-password-16ch' },
      }),
    );
    expect(sendMail).toHaveBeenCalledWith({
      from: 'Ember & Oak <restaurant@gmail.com>',
      to: 'guest@example.com',
      subject: 'Booking confirmed',
      text: 'Table for 2 at 19:00.',
      html: undefined,
    });
    expect(res).toEqual({
      delivered: true,
      stubbed: false,
      providerRef: '<msg-1@gmail.com>',
    });
  });

  it('throws on permanent SMTP auth failure instead of claiming delivery', async () => {
    const sendMail = jest.fn().mockRejectedValue(
      Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'), {
        code: 'EAUTH',
        responseCode: 535,
      }),
    );
    mockedCreateTransport.mockReturnValue({ sendMail });

    const service = new EmailService(makeConfig());
    await expect(
      service.send({
        to: 'guest@example.com',
        subject: 'Password reset',
        text: 'Reset link',
      }),
    ).rejects.toThrow('Invalid login');
  });
});
