import { Injectable, Optional } from '@nestjs/common';
import { createHash } from 'crypto';

/**
 * In-memory TTL cache for PUBLIC, anonymous, read-only payloads
 * (public menu / content / theme). No Redis (ADR-0003: single
 * restaurant, low cost).
 *
 * MULTI-INSTANCE CAVEAT: this cache lives in one process. With more
 * than one API instance, an admin write invalidates only the instance
 * that served the write; other instances keep serving their copy
 * until the TTL expires (<= PUBLIC_CACHE_TTL_SECONDS, menu capped at
 * 30s). That bounded staleness is the accepted trade-off for running
 * without Redis. If the deployment ever scales past one instance AND
 * instant cross-instance invalidation becomes a requirement, move
 * this behind a shared store (Redis) or a Postgres LISTEN/NOTIFY
 * invalidation channel — do not just raise the TTL.
 *
 * Safety rules enforced by PublicCacheInterceptor, not here: only
 * GET, only routes explicitly decorated, never when the request
 * carries Authorization/Cookie, errors are never cached.
 */
export interface PublicCacheEntry<T = unknown> {
  data: T;
  etag: string;
  storedAtMs: number;
  expiresAtMs: number;
}

export const PUBLIC_CACHE_MAX_ENTRIES = 512;

@Injectable()
export class PublicCacheService {
  private readonly entries = new Map<string, PublicCacheEntry>();
  // Round-11: per-namespace generation, bumped on every invalidation.
  // A cache miss captures the generation before running the handler and
  // only stores if it is unchanged afterwards — otherwise an admin
  // write that landed mid-read would be undone by the stale store.
  private readonly generations = new Map<string, number>();
  // Round 19C: clear() must also fence in-flight reads of namespaces
  // that were never invalidated (absent from the map above); a global
  // counter folded into every generation does that.
  private globalGeneration = 0;

  generation(namespace: string): number {
    return this.globalGeneration + (this.generations.get(namespace) ?? 0);
  }

  constructor(
    @Optional()
    private readonly maxEntries: number = PUBLIC_CACHE_MAX_ENTRIES,
  ) {}

  get<T = unknown>(key: string, nowMs: number = Date.now()): PublicCacheEntry<T> | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= nowMs) {
      this.entries.delete(key);
      return null;
    }
    // Refresh recency so eviction drops genuinely cold keys first.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { ...entry, data: structuredClone(entry.data) as T };
  }

  set<T = unknown>(
    key: string,
    data: T,
    ttlSeconds: number,
    nowMs: number = Date.now(),
  ): PublicCacheEntry<T> {
    const entry: PublicCacheEntry<T> = {
      // Clone on the way in and out: a caller mutating a returned
      // payload must never poison the cached copy for everyone else.
      data: structuredClone(data),
      etag: computeETag(data),
      storedAtMs: nowMs,
      expiresAtMs: nowMs + ttlSeconds * 1000,
    };
    this.entries.delete(key);
    this.entries.set(key, entry as PublicCacheEntry);
    this.prune(nowMs);
    return entry;
  }

  /** Drop every entry in a namespace (e.g. "menu") after an admin write. */
  invalidateNamespace(namespace: string): number {
    this.generations.set(namespace, this.generation(namespace) + 1);
    const prefix = `${namespace}:`;
    let removed = 0;
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
    this.globalGeneration += 1;
  }

  get size(): number {
    return this.entries.size;
  }

  private prune(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAtMs <= nowMs) this.entries.delete(key);
    }
    // Bounded memory: query-string variants (search/filters/pages) are
    // attacker-controllable, so the map must never grow without limit.
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }
}

/**
 * Strong ETag over the response DATA payload only (not the envelope:
 * requestId changes per request and would defeat conditional GETs).
 */
export function computeETag(data: unknown): string {
  const json = JSON.stringify(data) ?? 'null';
  const digest = createHash('sha256').update(json).digest('base64url');
  return `"${digest}"`;
}

/** RFC 9110 If-None-Match: `*`, a single tag, a list, weak `W/` tags. */
export function ifNoneMatchMatches(
  header: string | string[] | undefined,
  etag: string,
): boolean {
  if (!header) return false;
  const value = Array.isArray(header) ? header.join(',') : header;
  return value
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === '*' || tag.replace(/^W\//, '') === etag);
}

/**
 * Canonical form of a request URL for use as a cache key (round 19C).
 * The raw originalUrl fragmented the cache (and let an attacker churn
 * the bounded map / evict hot entries) with semantically identical
 * variants: query-parameter order, percent-encoding (%41 vs A, + vs
 * %20), a trailing slash, an empty '?', `a` vs `a=`.
 *
 * Safety rules — canonicalization must never merge requests the
 * handler can tell apart:
 * - query pairs are stable-sorted by parameter BASE name (before any
 *   '['), so repeated params keep their relative order (array order
 *   is semantic) and qs bracket forms of one base keep theirs;
 * - path segment case is preserved (slugs are case-sensitive) and an
 *   encoded slash (%2F) stays encoded inside its segment;
 * - a pair/segment whose percent-encoding is malformed is kept raw.
 */
export function canonicalizeCacheUrl(url: string): string {
  const qIndex = url.indexOf('?');
  const rawPath = qIndex === -1 ? url : url.slice(0, qIndex);
  const rawQuery = qIndex === -1 ? '' : url.slice(qIndex + 1);
  let path = rawPath
    .split('/')
    .map((segment) => {
      try {
        return encodeURIComponent(decodeURIComponent(segment));
      } catch {
        return segment;
      }
    })
    .join('/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (!rawQuery) return path;
  const pairs = rawQuery
    .split('&')
    .filter((pair) => pair.length > 0)
    .map((pair) => {
      const eq = pair.indexOf('=');
      const rawName = eq === -1 ? pair : pair.slice(0, eq);
      const rawValue = eq === -1 ? '' : pair.slice(eq + 1);
      try {
        const decodedName = decodeURIComponent(rawName.replace(/\+/g, ' '));
        const name = encodeURIComponent(decodedName);
        const value = encodeURIComponent(
          decodeURIComponent(rawValue.replace(/\+/g, ' ')),
        );
        return {
          base: decodedName.split('[')[0] ?? decodedName,
          text: `${name}=${value}`,
        };
      } catch {
        return { base: rawName.split('[')[0] ?? rawName, text: pair };
      }
    });
  // Array.prototype.sort is stable: equal-base pairs keep their order.
  pairs.sort((a, b) => (a.base < b.base ? -1 : a.base > b.base ? 1 : 0));
  return pairs.length ? `${path}?${pairs.map((p) => p.text).join('&')}` : path;
}
