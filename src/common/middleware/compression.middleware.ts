import compression from 'compression';
import type { NextFunction, Request, Response } from 'express';

/**
 * Response compression (round 8): gzip/deflate via the `compression`
 * middleware, only when the client sends Accept-Encoding. Applied in
 * main.ts ahead of the body parsers/routes/Swagger so it wraps every
 * response (Nest middleware would miss the Swagger route).
 *
 * - Threshold: responses smaller than COMPRESSION_THRESHOLD_BYTES
 *   (default 1024) are sent as-is — compressing tiny JSON envelopes
 *   costs CPU and can grow the payload. (The threshold compares
 *   against Content-Length, which Express res.json()/res.send()
 *   always sets for this API's JSON responses.)
 * - Streams/downloads are excluded: `text/event-stream` (SSE must
 *   flush incrementally), anything with `Content-Disposition:
 *   attachment` (CSV/PDF exports, resumes — keeps Content-Length and
 *   download progress honest), and already-compressed media
 *   (images except SVG, video, PDF, zip/gzip, octet-stream).
 * - A client may opt out per request with `x-no-compression: 1`.
 * - `Cache-Control: no-transform` and an existing Content-Encoding
 *   are honoured by the compression package itself; it also sets
 *   `Vary: Accept-Encoding`.
 *
 * BREACH note (round 11, tightened): credentialed responses
 * (Authorization/Cookie present) and private/no-store responses are
 * NEVER compressed. Admin list/search responses reflect
 * attacker-chosen input (search terms, filters) in the same body as
 * customer PII, which is exactly the BREACH oracle shape; the CPU/
 * bandwidth saving is not worth it. Anonymous public JSON (menu,
 * content, theme) still compresses. COMPRESSION_ENABLED=false turns
 * it off entirely (e.g. when a reverse proxy already compresses).
 */
const NON_COMPRESSIBLE = [
  /^text\/event-stream\b/i,
  /^image\/(?!svg\+xml\b)/i,
  /^video\//i,
  /^audio\//i,
  /^application\/(pdf|zip|x-gzip|gzip|octet-stream)\b/i,
];

export function shouldCompress(req: Request, res: Response): boolean {
  if (req.headers['x-no-compression'] !== undefined) return false;
  // Round 19C: 204/304 have no body to compress (a Content-Encoding
  // on a 304 is invalid), and compressing a 206 range response
  // invalidates its Content-Range byte offsets.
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

