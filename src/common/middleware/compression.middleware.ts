import compression from 'compression';
import type { NextFunction, Request, Response } from 'express';

const NON_COMPRESSIBLE = [
  /^text\/event-stream\b/i,
  /^image\/(?!svg\+xml\b)/i,
  /^video\//i,
  /^audio\//i,
  /^application\/(pdf|zip|x-gzip|gzip|octet-stream)\b/i,
];

export function shouldCompress(req: Request, res: Response): boolean {
  if (req.headers['x-no-compression'] !== undefined) return false;
  if (res.statusCode === 204 || res.statusCode === 304) return false;
  if (res.statusCode === 206 || req.headers.range !== undefined) return false;
  if (
    req.headers.authorization !== undefined ||
    req.headers.cookie !== undefined
  ) {
    return false;
  }
  const cacheControl = res.getHeader('Cache-Control');
  if (
    typeof cacheControl === 'string' &&
    /\b(private|no-store)\b/i.test(cacheControl)
  ) {
    return false;
  }
  const disposition = res.getHeader('Content-Disposition');
  if (
    typeof disposition === 'string' &&
    disposition.trim().toLowerCase().startsWith('attachment')
  ) {
    return false;
  }
  const contentType = res.getHeader('Content-Type');
  if (
    typeof contentType === 'string' &&
    NON_COMPRESSIBLE.some((pattern) => pattern.test(contentType))
  ) {
    return false;
  }
  return compression.filter(req, res);
}

export function createCompressionMiddleware(options: {
  enabled: boolean;
  thresholdBytes: number;
}) {
  if (!options.enabled) {
    return (_req: Request, _res: Response, next: NextFunction): void =>
      next();
  }
  return compression({
    threshold: options.thresholdBytes,
    filter: shouldCompress,
  });
}

