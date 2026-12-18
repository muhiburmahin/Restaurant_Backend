import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';

export interface SmsResult {
  delivered: boolean;
  stubbed: boolean;
  providerRef?: string;
}

/**
 * Transient delivery failure (round 12): provider 429/5xx, network
 * error or timeout — the message may succeed on a later retry, so
 * callers queue it instead of recording a terminal failure. Definitive
 * 4xx rejections (bad number etc.) are not transient.
 */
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

/**
 * Provider worst case for one SMS send (round 41B): a single
 * attempt, hard-aborted at this bound (the signal also covers
 * reading the response body). No in-process retries — callers'
 * queues own retry — so unlike SMTP this is a true total cap,
 * and it already fits inside the default 30s outbox handler
 * timeout on its own.
 */
export const SMS_SEND_WORST_CASE_MS = 10_000;

/**
 * SMS sender: log-only by default; real Twilio REST call when
 * TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM_NUMBER are set.
 * Callers must check consent (ConsentRecord / profile) before sending.
 */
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
