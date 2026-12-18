import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type { Env } from '../../config/env.schema';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailResult {
  delivered: boolean;
  /** true when SMTP is not configured and the mail was only logged. */
  stubbed: boolean;
  providerRef?: string;
}

/**
 * Transient SMTP failures worth an immediate retry (round 12): transport
 * errors and 4xx "try again later" replies (421 service not available,
 * 450/451/452 mailbox/queue temporary). Auth (EAUTH / 535), envelope and
 * 5xx rejections are definitive — retrying them only delays the error.
 */
export function isTransientSmtpError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  const code = typeof e.code === 'string' ? e.code : undefined;
  if (
    code &&
    ['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE'].includes(code)
  ) {
    return true;
  }
  const responseCode = typeof e.responseCode === 'number' ? e.responseCode : undefined;
  return responseCode !== undefined && [421, 450, 451, 452].includes(responseCode);
}

export const SMTP_MAX_ATTEMPTS = 3;
const SMTP_RETRY_DELAYS_MS = [250, 1_000];
export const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
export const SMTP_GREETING_TIMEOUT_MS = 10_000;
export const SMTP_SOCKET_TIMEOUT_MS = 20_000;

/**
 * Provider worst case for ONE SMTP attempt (round 41B): connect +
 * greeting + socket inactivity, summed — the same accounting round
 * 40B used for the dedupe/lease margins. `socketTimeout` is
 * inactivity-based, not a total cap, so a server trickling bytes
 * can exceed this; it is the bound every timeout alignment in the
 * codebase is pinned against, not a hard guarantee.
 */
export const EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS =
  SMTP_CONNECTION_TIMEOUT_MS
  + SMTP_GREETING_TIMEOUT_MS
  + SMTP_SOCKET_TIMEOUT_MS;

/** Worst case for a full send() with all in-process retries. */
export const EMAIL_SEND_WORST_CASE_MS =
  SMTP_MAX_ATTEMPTS * EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS
  + SMTP_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);

/**
 * Email sender: real SMTP via nodemailer when SMTP_HOST is set,
 * otherwise log-only (stub) so auth flows work in the demo.
 * The body is never logged in production mode beyond subject/recipient.
 *
 * Failure behaviour (round 12): connection/greeting/socket timeouts are
 * bounded (nodemailer's defaults run to minutes — a hung SMTP server
 * outlived both the HTTP request timeout and the 30s outbox handler
 * timeout, so the abandoned send could still deliver after the retry
 * had already sent a duplicate). Transient failures retry up to
 * SMTP_MAX_ATTEMPTS with backoff; longer outages surface to the caller,
 * whose queue (outbox / notification QUEUED retry / gift-card resend
 * job) owns the durable retry.
 *
 * Round 41B: callers whose own deadline is shorter than
 * EMAIL_SEND_WORST_CASE_MS (~121s) pass `maxAttempts: 1` and let
 * their durable queue retry instead — the notification outbox
 * handler does this (its transient failure logs a QUEUED retry row
 * the flush job re-sends with the full attempt budget). Callers
 * with no queue behind them (flush itself, admin retry, auth,
 * gift-card/staff direct mail) keep the default 3 attempts.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {}

  get isConfigured(): boolean {
    return Boolean(this.config.get('SMTP_HOST', { infer: true }));
  }

  async send(
    message: EmailMessage,
    opts: { maxAttempts?: number } = {},
  ): Promise<EmailResult> {
    // Round 41B: per-call attempt budget, clamped to the service
    // ceiling — a caller can only ever shorten its worst case.
    const requested = opts.maxAttempts ?? SMTP_MAX_ATTEMPTS;
    const maxAttempts = Number.isFinite(requested)
      ? Math.min(SMTP_MAX_ATTEMPTS, Math.max(1, Math.floor(requested)))
      : SMTP_MAX_ATTEMPTS;
    if (!this.isConfigured) {
      const isProd =
        this.config.get('NODE_ENV', { infer: true }) === 'production';
      this.logger.warn(
        isProd
          ? `Email stubbed (SMTP not configured): to=${message.to} subject="${message.subject}"`
          : `Email stubbed (SMTP not configured): to=${message.to} subject="${message.subject}"\n${message.text}`,
      );
      return { delivered: false, stubbed: true };
    }
    if (!this.transporter) {
      const user = this.config.get('SMTP_USER', { infer: true });
      const pass = this.config.get('SMTP_PASS', { infer: true });
      this.transporter = nodemailer.createTransport({
        host: this.config.get('SMTP_HOST', { infer: true }),
        port: this.config.get('SMTP_PORT', { infer: true }),
        secure: this.config.get('SMTP_SECURE', { infer: true }),
        auth: user && pass ? { user, pass } : undefined,
        connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
        greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
        socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      });
    }
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const info = await this.transporter.sendMail({
          from: this.config.get('MAIL_FROM', { infer: true }),
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
        return { delivered: true, stubbed: false, providerRef: info.messageId };
      } catch (err) {
        lastErr = err;
        if (attempt >= maxAttempts || !isTransientSmtpError(err)) {
          throw err;
        }
        this.logger.warn({
          event: 'email.smtp_retry',
          attempt,
          error: err instanceof Error ? err.message : String(err),
        });
        await new Promise((resolve) =>
          setTimeout(resolve, SMTP_RETRY_DELAYS_MS[attempt - 1] ?? 1_000).unref(),
        );
      }
    }
    throw lastErr;
  }
}
