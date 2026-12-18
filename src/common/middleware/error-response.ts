import type { Response } from 'express';
import { toErrorEnvelope } from '../filters/all-exceptions.filter';
import { safePath } from '../logging/json-logger';
import type { RequestWithId } from './request-id.middleware';

/**
 * Write the standard error envelope from Express-style middleware.
 * Middleware runs outside Nest's exception-filter pipeline, so a thrown
 * error there would bypass AllExceptionsFilter and leak Express's
 * default HTML error page; middleware that rejects a request writes
 * the envelope itself through this helper instead.
 */
export function sendErrorEnvelope(
  req: RequestWithId,
  res: Response,
  exception: unknown,
): void {
  if (res.headersSent || res.writableEnded) return;
  const envelope = toErrorEnvelope(exception, req.requestId ?? 'unknown', {
    path: safePath(req.url),
  });
  res.status(envelope.statusCode).json(envelope);
}
