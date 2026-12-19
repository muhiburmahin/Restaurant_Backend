import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';

export interface SmsResult {
  delivered: boolean;
  stubbed: boolean;
  providerRef?: string;
}

export function isTransientDeliveryError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  const details = e.details as Record<string, unknown> | undefined;
  if (details?.transient === true) return true;
  const code = typeof e.code === 'string' ? e.code : undefined;
  if (
    code &&
    ['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE'].includes(code)
  ) {
    return true;
  }
  const responseCode = typeof e.responseCode === 'number' ? e.responseCode : undefined;
  if (responseCode !== undefined && [421, 450, 451, 452].includes(responseCode)) {
    return true;
  }
  // fetch() network failure / AbortSignal.timeout: TypeError with a
  // coded cause, or a TimeoutError DOMException.
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return true;
  const cause = e.cause as Record<string, unknown> | undefined;
  return typeof cause?.code === 'string';
}

export const SMS_SEND_WORST_CASE_MS = 10_000;

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  get isConfigured(): boolean {
    return Boolean(
      this.config.get('TWILIO_ACCOUNT_SID', { infer: true }) &&
        this.config.get('TWILIO_AUTH_TOKEN', { infer: true }) &&
        this.config.get('TWILIO_FROM_NUMBER', { infer: true }),
    );
  }

  async send(to: string, body: string): Promise<SmsResult> {
    if (!this.isConfigured) {
      // Never log the recipient or body: messages carry guest phone
      // numbers and reservation/order codes, and logs outlive the stub.
      this.logger.warn(
        `SMS stubbed (Twilio not configured); message not sent (bodyLength=${body.length})`,
      );
      return { delivered: false, stubbed: true };
    }
    const sid = this.config.get('TWILIO_ACCOUNT_SID', { infer: true }) as string;
    const token = this.config.get('TWILIO_AUTH_TOKEN', { infer: true }) as string;
    const from = this.config.get('TWILIO_FROM_NUMBER', { infer: true }) as string;
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: from, Body: body }),
      // Bounded (round 12): an unbounded fetch outlived the 30s outbox
      // handler timeout, so the abandoned send could still deliver
      // after a retry had already sent a duplicate.
      signal: AbortSignal.timeout(SMS_SEND_WORST_CASE_MS),
    });
    if (!res.ok) {
      const transient = res.status === 429 || res.status >= 500;
      throw new AppError(
        ErrorCodes.THIRD_PARTY_ERROR,
        `SMS provider rejected the message (HTTP ${res.status}).`,
        HttpStatus.BAD_GATEWAY,
        { transient, providerStatus: res.status },
      );
    }
    const data = (await res.json()) as { sid?: string };
    return { delivered: true, stubbed: false, providerRef: data.sid };
  }
}
