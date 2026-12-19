import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  Optional,
  StreamableFile,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { EMPTY, Observable, mergeMap, of, tap } from 'rxjs';
import type { Env } from '../../config/env.schema';
import {
  PUBLIC_CACHE_INVALIDATE_KEY,
  PUBLIC_CACHE_KEY,
  type PublicCacheOptions,
} from './public-cache.decorator';
import {
  PublicCacheService,
  canonicalizeCacheUrl,
  computeETag,
  ifNoneMatchMatches,
} from './public-cache.service';

function stripConditionalHeaders(request: Request): void {
  delete request.headers['if-none-match'];
  delete request.headers['if-modified-since'];
}

/** Remove any handler-set cache validators from a no-store answer. */
function stripValidators(response: Response): void {
  // Optional call: unit harnesses pass partial response mocks;
  // a real Express response always has removeHeader.
  response.removeHeader?.('ETag');
  response.removeHeader?.('X-Cache');
}

@Injectable()
export class PublicCacheInterceptor implements NestInterceptor {
  constructor(
    private readonly cache: PublicCacheService,
    private readonly reflector: Reflector,
    @Optional() private readonly config?: ConfigService<Env, true>,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    const method = (request.method ?? 'GET').toUpperCase();

    const invalidate = this.reflector.getAllAndOverride<string[] | undefined>(
      PUBLIC_CACHE_INVALIDATE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (invalidate?.length && method !== 'GET' && method !== 'HEAD') {
      stripConditionalHeaders(request);
      return next.handle().pipe(
        tap(() => {
          for (const namespace of invalidate) {
            this.cache.invalidateNamespace(namespace);
          }
        }),
      );
    }

    const options = this.reflector.getAllAndOverride<
      PublicCacheOptions | undefined
    >(PUBLIC_CACHE_KEY, [context.getHandler(), context.getClass()]);
    if (!options || method !== 'GET') {
      stripConditionalHeaders(request);
      return next.handle();
    }

    if (
      request.headers.authorization !== undefined ||
      request.headers.cookie !== undefined
    ) {
      response.setHeader('Cache-Control', 'private, no-store');
      stripConditionalHeaders(request);
      // Strip after the handler too: a handler-set ETag/X-Cache must
      // not survive onto a documented no-validator response.
      const strip = () => stripValidators(response);
      return next.handle().pipe(tap({ next: strip, error: strip }));
    }

    delete request.headers['if-modified-since'];

    const configuredTtl =
      this.config?.get('PUBLIC_CACHE_TTL_SECONDS', { infer: true }) ?? 60;
    const ttlSeconds = Math.min(configuredTtl, options.maxTtlSeconds);
    const key = `${options.namespace}:${canonicalizeCacheUrl(
      request.originalUrl ?? request.url ?? '',
    )}`;
    const ifNoneMatch = request.headers['if-none-match'];
    const generationAtReadStart = this.cache.generation(options.namespace);

    if (ttlSeconds > 0) {
      const hit = this.cache.get(key);
      if (hit) {
        const remaining = Math.max(
          0,
          Math.ceil((hit.expiresAtMs - Date.now()) / 1000),
        );
        this.setCacheHeaders(response, hit.etag, remaining, 'HIT');
        if (ifNoneMatchMatches(ifNoneMatch, hit.etag)) {
          return this.notModified(response);
        }
        return of(hit.data);
      }
    }

    return next.handle().pipe(
      mergeMap((data: unknown) => {
        if (data instanceof StreamableFile || Buffer.isBuffer(data)) {
          // A download from a cache-decorated route carries no
          // validator; the conditional headers must not 304 it.
          stripConditionalHeaders(request);
          return of(data);
        }
        const handlerCacheControl = response.getHeader('Cache-Control');
        // Round 19C: no-cache / no-transform are handler cache
        // directives too — overwriting them with public max-age
        // stored (and CDN-marked) responses the handler said not to
        // reuse. Redirects / non-200s likewise: the cached replay
        // would lose the status and Location, and a 304 answer to a
        // redirect is simply wrong.
        const handlerPrivate =
          response.getHeader('Set-Cookie') !== undefined ||
          response.getHeader('Location') !== undefined ||
          (typeof response.statusCode === 'number' &&
            response.statusCode !== 200) ||
          (typeof handlerCacheControl === 'string' &&
            /\b(private|no-store|no-cache|no-transform)\b/i.test(
              handlerCacheControl,
            ));
        if (handlerPrivate) {
          if (
            typeof handlerCacheControl !== 'string' ||
            !/\b(private|no-store|no-cache|no-transform)\b/i.test(
              handlerCacheControl,
            )
          ) {
            response.setHeader('Cache-Control', 'private, no-store');
          }
          // Round 33A: same no-validator rule as the credentialed
          // bypass — a private/no-store answer must not keep a
          // handler-set ETag/X-Cache, and the conditional headers
          // must not let Express turn it into a 304 at send time.
          stripValidators(response);
          stripConditionalHeaders(request);
          return of(data);
        }
        const generationUnchanged =
          this.cache.generation(options.namespace) === generationAtReadStart;
        const etag =
          ttlSeconds > 0 && generationUnchanged
            ? this.cache.set(key, data, ttlSeconds).etag
            : computeETag(data);
        // Round 19C: when an admin write invalidated mid-read the
        // payload may be pre-write stale; marking it public with the
        // full TTL let downstream caches keep serving it. max-age=0
        // forces revalidation (the ETag still allows a cheap 304).
        this.setCacheHeaders(
          response,
          etag,
          generationUnchanged ? ttlSeconds : 0,
          'MISS',
        );
        if (ifNoneMatchMatches(ifNoneMatch, etag)) {
          return this.notModified(response);
        }
        return of(data);
      }),
    );
  }

  private setCacheHeaders(
    response: Response,
    etag: string,
    maxAgeSeconds: number,
    cacheStatus: 'HIT' | 'MISS',
  ): void {
    response.setHeader('ETag', etag);
    // public + bounded max-age: CDNs/browsers may reuse, but an admin
    // edit is visible within the TTL even off-instance. Clients that
    // must revalidate send If-None-Match and get a cheap 304.
    response.setHeader(
      'Cache-Control',
      `public, max-age=${maxAgeSeconds}, must-revalidate`,
    );
    response.setHeader('X-Cache', cacheStatus);
    // The representation is selected by these request headers (CORS
    // origin echo; credentialed requests bypass), so shared caches
    // must key on them too. Append to any Vary already set (e.g.
    // Accept-Encoding from compression) instead of replacing it.
    const existingVary = response.getHeader('Vary');
    const varyParts = new Set(
      (typeof existingVary === 'string' ? existingVary.split(',') : [])
        .map((part) => part.trim())
        .filter(Boolean),
    );
    for (const part of ['Origin', 'Authorization', 'Cookie']) {
      if (![...varyParts].some((p) => p.toLowerCase() === part.toLowerCase())) {
        varyParts.add(part);
      }
    }
    response.setHeader('Vary', [...varyParts].join(', '));
  }

  private notModified(response: Response): Observable<never> {
    // End the response here and emit nothing: the global envelope
    // interceptor must not wrap a 304 (it has no body by definition).
    response.status(304);
    response.end();
    return EMPTY;
  }
}
