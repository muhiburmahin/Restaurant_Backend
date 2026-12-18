import { AsyncLocalStorage } from 'async_hooks';

/**
 * Per-request correlation context (round-6 observability).
 *
 * RequestIdMiddleware opens this scope for every HTTP request; the JSON
 * logger, the outbox enqueue path and the audit writer read the id from
 * here, so one id ties together the access log, any error log, the
 * outbox rows the request created and the audit rows it wrote — without
 * threading a parameter through every service signature.
 *
 * The outbox drainer re-opens the scope with the originating request id
 * (stored in the payload as `_requestId`) while a handler runs, so
 * handler logs / follow-up outbox rows / audit rows keep the chain.
 */
export interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return storage.run({ requestId }, fn);
}

export function getRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

/** Reserved payload key carrying the originating request id in outbox rows. */
export const OUTBOX_REQUEST_ID_KEY = '_requestId';

/**
 * Split a stored outbox payload into the handler-visible payload and the
 * originating request id. Handlers never see the reserved key, so strict
 * payload parsers are unaffected.
 */
export function splitOutboxPayload(payload: unknown): {
  payload: unknown;
  requestId?: string;
} {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { payload };
  }
  const record = payload as Record<string, unknown>;
  if (!(OUTBOX_REQUEST_ID_KEY in record)) return { payload };
  // Round 19C: the reserved key is ALWAYS stripped (a non-string /
  // empty / malformed value previously reached handlers, breaking
  // strict payload parsers), and only a well-formed id (same charset
  // as RequestIdMiddleware) is trusted for correlation — a stored
  // payload must not inject arbitrary text into logs via this field.
  const { [OUTBOX_REQUEST_ID_KEY]: raw, ...rest } = record;
  const requestId =
    typeof raw === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw)
      ? raw
      : undefined;
  return { payload: rest, ...(requestId ? { requestId } : {}) };
}
