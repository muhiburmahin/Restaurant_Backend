import { AsyncLocalStorage } from 'async_hooks';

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

export function splitOutboxPayload(payload: unknown): {
  payload: unknown;
  requestId?: string;
} {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { payload };
  }
  const record = payload as Record<string, unknown>;
  if (!(OUTBOX_REQUEST_ID_KEY in record)) return { payload };
  const { [OUTBOX_REQUEST_ID_KEY]: raw, ...rest } = record;
  const requestId =
    typeof raw === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw)
      ? raw
      : undefined;
  return { payload: rest, ...(requestId ? { requestId } : {}) };
}
