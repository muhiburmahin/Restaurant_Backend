import { HttpStatus, Injectable, NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Response } from 'express';
import type { Env } from '../../config/env.schema';
import { AppError, ErrorCodes } from '../errors/app-error';
import { sendErrorEnvelope } from './error-response';
import type { RequestWithId } from './request-id.middleware';

/**
 * Per-request handler timeout (round 8).
 *
 * Two different clocks bound a request:
 *   - the HTTP server's headersTimeout/requestTimeout (main.ts) bound
 *     slow clients: how long headers and the whole request (upload
 *     included) may take before Node destroys the socket. Those kill
 *     the connection without any response body.
 *   - this middleware bounds handler execution: if no response has
 *     started within REQUEST_TIMEOUT_MS (default 60s), the client gets
 *     a proper 504 GATEWAY_TIMEOUT error envelope instead of hanging
 *     until a proxy gives up with its own HTML error page.
 *
 * The handler itself is NOT cancelled (Node cannot cancel it); it may
 * still complete its side effects after the 504 is sent. Its late
 * response write is discarded (AllExceptionsFilter guards
 * headersSent). Clients retrying a timed-out write should send an
 * Idempotency-Key so the retry replays instead of double-executing.
 *
 * The timer starts after body parsing (middleware order in
 * AppModule), so a slow upload is bounded by the server's
 * requestTimeout, not by this clock. Responses that have already
 * started streaming (headers sent) are never cut off here.
 */
export function createRequestTimeoutMiddleware(timeoutMs: number) {
  return (req: RequestWithId, res: Response, next: NextFunction): void => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      next();
      return;
    }
    const timer = setTimeout(() => {
      if (!res.headersSent && !res.writableEnded) {
        sendErrorEnvelope(
          req,
          res,
          new AppError(
            ErrorCodes.GATEWAY_TIMEOUT,
            'The request timed out. Please try again.',
            HttpStatus.GATEWAY_TIMEOUT,
          ),
        );
      }
    }, timeoutMs);
    // Never keep the process alive just for a request timer.
    timer.unref?.();
    const clear = (): void => clearTimeout(timer);
    res.once('finish', clear);
    res.once('close', clear);
    next();
  };
}

@Injectable()
export class RequestTimeoutMiddleware implements NestMiddleware {
  private readonly handler: ReturnType<typeof createRequestTimeoutMiddleware>;

  constructor(config: ConfigService<Env, true>) {
    this.handler = createRequestTimeoutMiddleware(
      config.get('REQUEST_TIMEOUT_MS', { infer: true }),
    );
  }

  use(req: RequestWithId, res: Response, next: NextFunction): void {
    this.handler(req, res, next);
  }
}
