import type { Response } from 'express';
import { toErrorEnvelope } from '../filters/all-exceptions.filter';
import { safePath } from '../logging/json-logger';
import type { RequestWithId } from './request-id.middleware';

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
