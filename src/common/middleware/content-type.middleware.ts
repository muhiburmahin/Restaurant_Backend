import { HttpStatus, Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import { AppError, ErrorCodes } from '../errors/app-error';
import { sendErrorEnvelope } from './error-response';
import type { RequestWithId } from './request-id.middleware';

/**
 * 415 Unsupported Media Type enforcement (round 8).
 *
 * This API accepts exactly three request-body media types:
 *   - application/json (and any application/*+json suffix type)
 *   - application/x-www-form-urlencoded
 *   - multipart/form-data (file uploads)
 * Parameters such as `; charset=utf-8` are allowed on all of them.
 *
 * A request that actually carries a body (Content-Length > 0 or a
 * chunked Transfer-Encoding) with any other Content-Type — or with no
 * Content-Type at all — is rejected with the standard error envelope
 * (415 UNSUPPORTED_MEDIA_TYPE) instead of silently reaching a handler
 * with an empty/unparsed body and failing later as a confusing 400.
 *
 * Requests without a body are never rejected for their Content-Type:
 * action POSTs (cancel/claim/…) and every GET/HEAD/DELETE may send no
 * body and no (or a stray) Content-Type. That keeps existing clients
 * working; only a real body in a format we cannot parse is an error.
 */
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isSupportedContentType(
  contentType: string | undefined,
): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  if (!mediaType) return false;
  return (
    mediaType === 'application/json' ||
    // Round 19C: only application/*+json vendor types; a bare
    // "+json" or "text/foo+json" previously passed this gate while
    // not being a type the JSON parser is configured for.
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
