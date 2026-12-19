import { applyDecorators, HttpStatus, SetMetadata } from '@nestjs/common';
import { ApiHeader, ApiResponse } from '@nestjs/swagger';

export const PUBLIC_CACHE_KEY = 'public-cache';
export const PUBLIC_CACHE_INVALIDATE_KEY = 'public-cache-invalidate';

export interface PublicCacheOptions {
  /** Cache namespace, invalidated as a unit on admin writes. */
  namespace: string;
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

export function InvalidatePublicCache(...namespaces: string[]) {
  return SetMetadata(PUBLIC_CACHE_INVALIDATE_KEY, namespaces);
}
