import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { runWithRequestId } from '../utils/request-context.util';

export type RequestWithId = Request & { requestId?: string };

/**
 * Attach/propagate x-request-id so logs and error envelopes correlate.
 * Exported as a plain Express handler so main.ts can run it BEFORE the
 * body parsers (round 8): a malformed/oversized body is rejected by
 * the parser before Nest middleware runs, and that 400/413 envelope
 * must still carry a real requestId instead of "unknown". The Nest
 * middleware below then reuses the id already assigned.
 */
export function requestIdHandler(
  req: RequestWithId,
  res: Response,
  next: NextFunction,
): void {
  if (!req.requestId) {
    const incoming = req.headers['x-request-id'];
    // Charset-validate: a client-supplied id lands in logs/headers, so only
    // a conservative token charset is propagated (no log/header injection).
    req.requestId =
      typeof incoming === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(incoming.trim())
        ? incoming.trim()
        : randomUUID();
  }
  res.setHeader('x-request-id', req.requestId);
  // API versioning: /api/v1 today; deprecated versions will also send
  // `Deprecation: true` + `Sunset: <date>` headers (see README).
  res.setHeader('x-api-version', 'v1');
  // Open the AsyncLocalStorage scope around the whole downstream chain
  // so logs/outbox/audit written anywhere in this request correlate.
  runWithRequestId(req.requestId, () => next());
}

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: RequestWithId, res: Response, next: NextFunction): void {
    requestIdHandler(req, res, next);
  }
}
