import { HttpStatus, Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import { AppError, ErrorCodes } from '../errors/app-error';
import { sendErrorEnvelope } from './error-response';
import type { RequestWithId } from './request-id.middleware';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isSupportedContentType(
  contentType: string | undefined,
): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  if (!mediaType) return false;
  return (
    mediaType === 'application/json' ||
    /^application\/[a-z0-9][a-z0-9!#$&^_.+-]*\+json$/.test(mediaType) ||
    mediaType === 'application/x-www-form-urlencoded' ||
    mediaType === 'multipart/form-data'
  );
}

export function requestHasBody(req: {
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const transferEncoding = req.headers['transfer-encoding'];
  if (typeof transferEncoding === 'string' && transferEncoding.trim() !== '') {
    return true;
  }
  const contentLength = req.headers['content-length'];
  if (typeof contentLength === 'string') {
    const length = Number(contentLength);
    return Number.isFinite(length) && length > 0;
  }
  return false;
}

@Injectable()
export class ContentTypeMiddleware implements NestMiddleware {
  use(req: RequestWithId, res: Response, next: NextFunction): void {
    if (
      BODY_METHODS.has(req.method) &&
      requestHasBody(req) &&
      !isSupportedContentType(req.headers['content-type'])
    ) {
      // Drain whatever the client is still sending so the socket can
      // close cleanly after the 415 instead of resetting mid-upload.
      req.resume();
      sendErrorEnvelope(
        req,
        res,
        new AppError(
          ErrorCodes.UNSUPPORTED_MEDIA_TYPE,
          'Unsupported Content-Type. Send application/json, ' +
            'application/x-www-form-urlencoded, or multipart/form-data ' +
            'for file uploads.',
          HttpStatus.UNSUPPORTED_MEDIA_TYPE,
        ),
      );
      return;
    }
    next();
  }
}
