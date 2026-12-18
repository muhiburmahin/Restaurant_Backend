import {
  applyDecorators,
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiHeader } from '@nestjs/swagger';
import { createHash } from 'crypto';
import { Observable, from, lastValueFrom, switchMap } from 'rxjs';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AppError, ErrorCodes } from '../errors/app-error';
import {
  assertValidIdempotencyKey,
  MAX_IDEMPOTENCY_KEY_LENGTH,
} from '../validation/header-validation';
import type { RequestWithUser } from '../utils/authenticated-user.util';

export const IDEMPOTENT_SCOPE_KEY = 'idempotentScope';
/**
 * Mark an unsafe POST as idempotent, e.g. @Idempotent('orders.create').
 * Clients send `Idempotency-Key: <uuid>`; a replay with the same key +
 * same body returns the original response instead of re-executing.
 * Same key + different body = 409 IDEMPOTENCY_CONFLICT.
 * Records are actor-bound: the scope embeds the authenticated user id (or
 * a guest marker), so one actor can never replay another actor's response.
 * Round-11: the scope also embeds method + path. Two idempotent routes
 * carry a path param (POST admin/payments/:id/refund, POST
 * events/:id/bookings); without the path, the same key + same body
 * against a different payment/event replayed the first response and
 * silently never executed the second operation.
 */
export const Idempotent = (scope: string): MethodDecorator =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_SCOPE_KEY, scope),
    // Round 21A: declare the header in OpenAPI on every @Idempotent
    // route (previously only the two manual gift-card routes declared
    // it, so generated clients could not send it anywhere else).
    // Optional: IdempotencyInterceptor passes through when the header
    // is absent — the key only adds replay protection, it is never
    // required. Pattern mirrors header-validation.ts exactly.
    ApiHeader({
      name: 'Idempotency-Key',
      required: false,
      description:
        'Optional but recommended: one key per user intent, reused on ' +
        'every retry of that attempt. Same key + same body replays the ' +
        'original response; same key + different body is 409 ' +
        'IDEMPOTENCY_CONFLICT. Keys expire after 24h. Send exactly one ' +
        'header.',
      schema: {
        type: 'string',
        maxLength: MAX_IDEMPOTENCY_KEY_LENGTH,
        pattern: '^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$',
        example: '550e8400-e29b-41d4-a716-446655440000',
      },
    }),
  );

/**
 * Canonical JSON stringify (round2-C13): object keys are sorted
 * recursively so the same JSON body serialized with a different key
 * order hashes identically — a legitimate retry must replay, not 409.
 * Array order is significant and preserved. Mirrors JSON.stringify
 * semantics for undefined/function/symbol values (dropped in objects,
 * null in arrays), non-finite numbers (null) and toJSON() (e.g. Date).
 */
export const MAX_BODY_DEPTH = 32;

export function canonicalStringify(value: unknown, depth = 0): string {
  // A deeply nested JSON body (still under the byte cap) must not blow the
  // stack in this recursive walk — reject it as a validation error.
  if (depth > MAX_BODY_DEPTH) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Request body is nested too deeply (max ${MAX_BODY_DEPTH} levels).`,
      HttpStatus.BAD_REQUEST,
    );
  }
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') {
    const toJson = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJson === 'function') {
      return canonicalStringify((toJson as () => unknown).call(value), depth + 1);
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalStringify(item, depth + 1)).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && typeof v !== 'function' && typeof v !== 'symbol')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v, depth + 1)}`)
      .join(',')}}`;
  }
  // string | number | boolean | bigint: JSON.stringify throws on bigint,
  // exactly as before; non-finite numbers become null.
  return JSON.stringify(value) ?? 'null';
}

export function hashRequestBody(body: unknown): string {
  return createHash('sha256')
    .update(canonicalStringify(body ?? null))
    .digest('hex');
}

/** Re-exported for compatibility; defined in header-validation. */
export { MAX_IDEMPOTENCY_KEY_LENGTH };

/** Actor-bound scope (pure, unit-tested). */
export function actorScope(scope: string, userId: string | undefined): string {
  return userId ? `${scope}:user:${userId}` : `${scope}:guest`;
}

const TTL_MS = 24 * 60 * 60 * 1000;
/**
 * An in-progress claim (responseStatus null) older than this is treated
 * as abandoned (round 12): the winner crashed / was killed mid-request,
 * and without reclaim every retry with that key 409'd for the full 24h
 * TTL. 10 minutes is safely above the max request timeout (300s), so a
 * live request can never be reclaimed from under itself.
 */
export const IN_PROGRESS_STALE_MS = 10 * 60 * 1000;

type BeginResult =
  | { replay: true; status: number; body: unknown }
  | { replay: false; recordId: string; claimStamp?: Date };

/**
 * Canonical query string for the scope (round 19C): pairs stable-
 * sorted by base name, raw pair text kept (no decoding, so distinct
 * encodings stay distinct operations — safety over hit rate).
 * Repeated params keep their relative order.
 */
export function canonicalQueryString(url: string): string {
  const qIndex = url.indexOf('?');
  if (qIndex === -1) return '';
  const pairs = url
    .slice(qIndex + 1)
    .split('&')
    .filter((pair) => pair.length > 0)
    .map((pair) => ({
      base: (pair.split('=', 1)[0] ?? pair).split('[')[0] ?? pair,
      text: pair,
    }));
  pairs.sort((a, b) => (a.base < b.base ? -1 : a.base > b.base ? 1 : 0));
  return pairs.map((p) => p.text).join('&');
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const scope = this.reflector.get<string>(
      IDEMPOTENT_SCOPE_KEY,
      context.getHandler(),
    );
    if (!scope) return next.handle();

    const request = context.switchToHttp().getRequest<Request & RequestWithUser>();
    const response = context.switchToHttp().getResponse<Response>();
    const key = request.headers['idempotency-key'];
    if (key === undefined || (typeof key === 'string' && key.trim() === '')) {
      return next.handle();
    }
    if (typeof key !== 'string') {
      // Repeated Idempotency-Key headers: ambiguous which key the
      // client means — reject instead of silently dropping
      // idempotency protection (round 8 header validation).
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Send exactly one Idempotency-Key header.',
        HttpStatus.BAD_REQUEST,
        { field: 'Idempotency-Key' },
      );
    }
    const trimmedKey = key.trim();
    // Format + length (round 8): UUID/ULID/prefixed-key charset only.
    assertValidIdempotencyKey(trimmedKey);

    const path =
      request.path ??
      (request.originalUrl ?? request.url ?? '').split('?')[0] ??
      '';
    // Round 19C: the query string is part of the operation identity.
    // Same key + same body against ?mode=a vs ?mode=b previously
    // replayed the first response and never executed the second.
    // Appended only when present, so existing no-query scopes (and
    // their in-flight records across a deploy) are unchanged.
    const query = canonicalQueryString(
      request.originalUrl ?? request.url ?? '',
    );
    const boundScope = `${actorScope(scope, request.user?.id)}:${(request.method ?? 'POST').toUpperCase()}:${path}${query ? `?${query}` : ''}`;
    const requestHash = hashRequestBody(request.body);
    return from(this.begin(boundScope, trimmedKey, requestHash)).pipe(
      switchMap((existing) => {
        if (existing.replay) {
          response.status(existing.status);
          return from(Promise.resolve(existing.body));
        }
        // Await completion/release before the response is emitted, so a
        // fast retry can never observe a half-written record.
        return from(
          (async () => {
            try {
              const body = await lastValueFrom(next.handle());
              await this.complete(
                existing.recordId,
                existing.claimStamp,
                response.statusCode,
                body,
              );
              return body;
            } catch (err) {
              await this.release(existing.recordId, existing.claimStamp);
              throw err;
            }
          })(),
        );
      }),
    );
  }

  /**
   * Insert-first claim: exactly one concurrent request wins the unique
   * (scope,key) insert and executes; losers read the winner's record and
   * either replay it, 409 on body mismatch, or 409 while in progress.
   */
  private async begin(
    scope: string,
    key: string,
    requestHash: string,
  ): Promise<BeginResult> {
    try {
      const created = await this.prisma.idempotencyRecord.create({
        data: {
          scope,
          key,
          requestHash,
          expiresAt: new Date(Date.now() + TTL_MS),
        },
      });
      return {
        replay: false,
        recordId: created.id,
        claimStamp: created.updatedAt,
      };
    } catch (err) {
      if (
        !(err instanceof Prisma.PrismaClientKnownRequestError) ||
        err.code !== 'P2002'
      ) {
        throw err;
      }
    }
    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { scope_key: { scope, key } },
    });
    if (!existing) {
      // Winner released between insert-conflict and read; treat as in-progress.
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'A request with this Idempotency-Key is still in progress.',
        HttpStatus.CONFLICT,
      );
    }
    if (existing.expiresAt <= new Date()) {
      // Expired record: CAS-claim it for reuse (only one racer wins).
      const claimed = await this.prisma.idempotencyRecord.updateMany({
        where: { id: existing.id, expiresAt: { lte: new Date() } },
        data: {
          requestHash,
          responseStatus: null,
          responseBody: Prisma.DbNull,
          expiresAt: new Date(Date.now() + TTL_MS),
        },
      });
      if (claimed.count === 1) {
        return {
          replay: false,
          recordId: existing.id,
          claimStamp: await this.readClaimStamp(existing.id),
        };
      }
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'A request with this Idempotency-Key is still in progress.',
        HttpStatus.CONFLICT,
      );
    }
    if (existing.requestHash !== requestHash) {
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'Idempotency-Key was already used with a different request body.',
        HttpStatus.CONFLICT,
      );
    }
    if (
      existing.responseStatus === null &&
      existing.updatedAt &&
      existing.updatedAt.getTime() <= Date.now() - IN_PROGRESS_STALE_MS
    ) {
      // Abandoned in-progress claim (winner died mid-request): CAS on
      // the stale updatedAt so exactly one retry reclaims and executes;
      // the fresh updatedAt also re-arms the stale window. Same body
      // only (hash checked above), so this is a true retry.
      const claimed = await this.prisma.idempotencyRecord.updateMany({
        where: {
          id: existing.id,
          responseStatus: null,
          updatedAt: existing.updatedAt,
        },
        data: { expiresAt: new Date(Date.now() + TTL_MS) },
      });
      if (claimed.count === 1) {
        return {
          replay: false,
          recordId: existing.id,
          claimStamp: await this.readClaimStamp(existing.id),
        };
      }
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'A request with this Idempotency-Key is still in progress.',
        HttpStatus.CONFLICT,
      );
    }
    if (existing.responseStatus === null) {
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'A request with this Idempotency-Key is still in progress.',
        HttpStatus.CONFLICT,
      );
    }
    return {
      replay: true,
      status: existing.responseStatus,
      body: existing.responseBody ?? undefined,
    };
  }

  /**
   * The claim stamp after a CAS reclaim (round 19C fencing): the
   * updateMany bumped updatedAt via @updatedAt; read it back so
   * complete/release can fence on it. Safe to read back: the fresh
   * stamp means no other request can reclaim for the stale window,
   * and only this owner completes/releases.
   */
  private async readClaimStamp(recordId: string): Promise<Date | undefined> {
    const row = await this.prisma.idempotencyRecord.findUnique({
      where: { id: recordId },
      select: { updatedAt: true },
    });
    return row?.updatedAt;
  }

  /**
   * Fenced completion (round 19C, mirroring the outbox claim fence):
   * CAS on (id, responseStatus null, updatedAt = claim stamp). A
   * handler that outlived the stale window (e.g. still running after
   * the request-timeout 504) and was reclaimed by a retry must not
   * overwrite the new owner's record; likewise release must not
   * delete it (that would let a third retry re-execute). A transient
   * failure is retried once: stranding the record in-progress makes
   * the retry 409 for 10 minutes and then RE-EXECUTE a request that
   * already succeeded.
   */
  private async complete(
    recordId: string,
    claimStamp: Date | undefined,
    status: number,
    body: unknown,
  ): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.prisma.idempotencyRecord.updateMany({
          where: { id: recordId, responseStatus: null, updatedAt: claimStamp },
          data: {
            responseStatus: status,
            responseBody: (body ?? null) as never,
          },
        });
        return;
      } catch {
        if (attempt === 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, 100).unref?.(),
          );
        }
      }
    }
  }

  private async release(
    recordId: string,
    claimStamp: Date | undefined,
  ): Promise<void> {
    try {
      await this.prisma.idempotencyRecord.deleteMany({
        where: { id: recordId, responseStatus: null, updatedAt: claimStamp },
      });
    } catch {
      // Best effort: a stranded in-progress record is reclaimed
      // after the stale window.
    }
  }
}
