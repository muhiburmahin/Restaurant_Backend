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

/**
 * Drop If-None-Match/If-Modified-Since so Express's send-time
 * `fresh` check cannot convert a full-body 2xx into a 304 (it does
 * so for `If-None-Match: *` even with no ETag present). Called on
 * every path except an anonymous public-cache GET, the only place
 * conditional handling is documented (round 34C): no other route
 * emits a validator, and the success envelope differs per request
 * (requestId), so a bodiless 304 there can never correspond to a
 * valid cached copy. If-Modified-Since is dropped even on the
 * anonymous cache path — no route emits Last-Modified, so it is
 * not a supported validator anywhere.
 */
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

/**
 * Serves decorated public GETs from the in-memory TTL cache and
 * answers conditional requests (If-None-Match -> 304, empty body,
 * no envelope). Admin writes decorated with @InvalidatePublicCache
 * drop their namespaces after a successful handler run.
 *
 * Never caches: non-GET, requests with Authorization/Cookie (payload
 * could differ per caller), streams/buffers, or errors (the map
 * below only runs on success). PUBLIC_CACHE_TTL_SECONDS=0 disables
 * storing entirely (ETag/304 on fresh responses still works).
 *
 * Round-11 poisoning fixes: credential headers bypass by PRESENCE
 * (an empty `Authorization:` is still a credentialed request shape);
 * public responses `Vary: Origin, Authorization, Cookie` so a shared
 * CDN cannot serve one origin's CORS headers (or an anonymous copy)
 * to a different caller; a handler response carrying Set-Cookie or
 * Cache-Control private/no-store is never stored nor re-marked
 * public; and a miss only stores when the namespace generation is
 * unchanged since the read started (no stale store after an admin
 * write invalidated mid-read).
 *
 * Round 33A: bypassed/private responses carry no ETag/X-Cache, as
 * documented. That needs two halves: main.ts disables Express's
 * default weak ETag generation (otherwise res.json() invents one at
 * send time, after this interceptor ran), and the bypass paths below
 * strip any handler-set validator plus the request's conditional
 * headers — Express's `fresh` check would otherwise still answer
 * `If-None-Match: *` (or a matching tag) with a bodiless 304 even
 * with ETag generation off.
 *
 * Round 34C: the same phantom 304 existed on every NON-cache route
 * (33A only stripped inside decorated routes). This interceptor is
 * global (APP_INTERCEPTOR) and is the one component that knows
 * whether a route opted into conditional handling, so it now strips
 * the conditional headers on every path except an anonymous
 * public-cache GET, where If-None-Match is consumed below against
 * the strong ETag. Doing it here rather than in path-matching
 * middleware keeps the 12 decorated routes exempt by construction
 * (no duplicated route list to drift), covers downloads and
 * handler errors (stripped before the handler runs), and leaves
 * non-Nest static assets (Swagger UI) with their legitimate
 * validators. Guard/404 rejections never reach an interceptor, but
 * Express's `fresh` only converts 2xx/304 GET/HEAD responses, so
 * error envelopes are unaffected (pinned in etag-round33a.spec.ts).
 */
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
      // Round 34C: writes never honour conditional headers either.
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
      // Round 34C: non-cache routes (and HEAD/non-GET on cache
      // routes) emit no validator, so conditional headers must not
      // reach Express's send-time `fresh` check. Stripping here,
      // before the handler, also covers downloads (StreamableFile)
      // and handler-thrown errors on those routes.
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

    // Round 34C: anonymous cache GET is the one path that keeps
    // If-None-Match (consumed below against the strong ETag).
    // If-Modified-Since still goes: no Last-Modified is ever
    // emitted, so it must not become a second, undocumented
    // validator at Express send time.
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
