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

export const EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS =
  SMTP_CONNECTION_TIMEOUT_MS
  + SMTP_GREETING_TIMEOUT_MS
  + SMTP_SOCKET_TIMEOUT_MS;

/** Worst case for a full send() with all in-process retries. */
export const EMAIL_SEND_WORST_CASE_MS =
  SMTP_MAX_ATTEMPTS * EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS
  + SMTP_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {}

  get isConfigured(): boolean {
    return Boolean(
      this.config.get('EMAIL_HOST', { infer: true }) ||
        this.config.get('SMTP_HOST', { infer: true }),
    );
  }

  async send(
    message: EmailMessage,
    opts: { maxAttempts?: number } = {},
  ): Promise<EmailResult> {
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
      const host =
        this.config.get('EMAIL_HOST', { infer: true }) ??
        this.config.get('SMTP_HOST', { infer: true });
      const port =
        this.config.get('EMAIL_PORT', { infer: true }) ??
        this.config.get('SMTP_PORT', { infer: true }) ??
        587;
      const secure =
        this.config.get('EMAIL_SECURE', { infer: true }) ??
        this.config.get('SMTP_SECURE', { infer: true }) ??
        false;
      const user =
        this.config.get('EMAIL_USER', { infer: true }) ??
        this.config.get('SMTP_USER', { infer: true });
      const pass =
        this.config.get('EMAIL_PASS', { infer: true }) ??
        this.config.get('SMTP_PASS', { infer: true });
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: user && pass ? { user, pass } : undefined,
        connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
        greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
        socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      });
    }
    const fromAddress =
      this.config.get('EMAIL_FROM', { infer: true }) ??
      this.config.get('MAIL_FROM', { infer: true });
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const info = await this.transporter.sendMail({
          from: fromAddress,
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
