import { applyDecorators, HttpStatus, SetMetadata } from '@nestjs/common';
import { ApiHeader, ApiResponse } from '@nestjs/swagger';

// Metadata only: PublicCacheInterceptor is registered globally in
// AppModule (APP_INTERCEPTOR) so it shares the single
// PublicCacheService instance and sits inside the envelope
// interceptor. These decorators just mark routes.
//
// Round 21A: PublicCache also declares its header contract in
// OpenAPI (If-None-Match request header; ETag/X-Cache/Cache-Control
// on 200 and 304) — previously zero responses declared headers, so
// generated clients could not revalidate. Decorator order matters:
// keep @PublicCache BELOW @ApiOkEnvelopeResponse in source (closer
// to the method) so it applies first and the envelope response
// merges over it, keeping both content and headers. A class-level
// @PublicCache would lose its 200 headers to each method's 200
// (Swagger replaces per-status), so apply it per method.

export const PUBLIC_CACHE_KEY = 'public-cache';
export const PUBLIC_CACHE_INVALIDATE_KEY = 'public-cache-invalidate';

export interface PublicCacheOptions {
  /** Cache namespace, invalidated as a unit on admin writes. */
  namespace: string;
  /**
   * Hard cap for this route, in seconds. The effective TTL is
   * min(PUBLIC_CACHE_TTL_SECONDS, maxTtlSeconds) so an operator can
   * shorten caching globally but never lengthen a route past what
   * its payload tolerates (menu availability is time-based: 30s).
   */
  maxTtlSeconds: number;
}

function cacheResponseHeaders() {
  return {
    ETag: {
      description:
        'Strong validator over the response data payload (anonymous ' +
        'requests only; credentialed requests bypass the cache and get ' +
        'Cache-Control: private, no-store with no ETag/X-Cache). Send ' +
        'it back as If-None-Match to revalidate.',
      schema: { type: 'string', example: '"9f2c1ab4e5d60718293a4b5c6d7e8f90a1b2c3d4e5"' },
    },
    'X-Cache': {
      description:
        'Whether the payload came from the in-memory public cache ' +
        '(anonymous requests only; absent on credentialed bypass).',
      schema: { type: 'string', enum: ['HIT', 'MISS'] },
    },
    'Cache-Control': {
      description:
        'public, max-age=<ttl>, must-revalidate on anonymous responses ' +
        '(ttl is route-capped: menu/restaurant 30s, others 60s); ' +
        'private, no-store when the request carries Authorization/Cookie.',
      schema: {
        type: 'string',
        example: 'public, max-age=60, must-revalidate',
      },
    },
  };
}

/**
 * Cache a public anonymous GET in memory with ETag/304 support.
 * Only ever put this on @Public() read routes whose payload is
 * identical for every anonymous caller.
 */
export function PublicCache(options: PublicCacheOptions) {
  return applyDecorators(
    SetMetadata(PUBLIC_CACHE_KEY, options),
    ApiHeader({
      name: 'If-None-Match',
      required: false,
      description:
        'Optional validator from a previous response ETag. When it ' +
        'still matches, the API answers 304 with no body — keep ' +
        'showing the payload you already have. Ignored on ' +
        'credentialed requests, which always get the full body.',
      // Round 29A: example mirrors the ETag response-header example.
      schema: { type: 'string', example: '"9f2c1ab4e5d60718293a4b5c6d7e8f90a1b2c3d4e5"' },
    }),
    ApiResponse({
      status: HttpStatus.OK,
      description:
        'Public cache headers are present on anonymous responses ' +
        '(see ETag/X-Cache/Cache-Control); credentialed requests ' +
        'bypass the cache.',
      headers: cacheResponseHeaders(),
    }),
    ApiResponse({
      status: HttpStatus.NOT_MODIFIED,
      description:
        'If-None-Match matched the current ETag: payload unchanged, ' + 'no body (no envelope).',
      headers: cacheResponseHeaders(),
    }),
  );
}

/**
 * On an admin controller: any successful non-GET request drops the
 * named public-cache namespaces, so the next public read is fresh
 * (on this instance; see the multi-instance caveat in
 * public-cache.service.ts). Failed writes do not invalidate.
 */
export function InvalidatePublicCache(...namespaces: string[]) {
  return SetMetadata(PUBLIC_CACHE_INVALIDATE_KEY, namespaces);
}
