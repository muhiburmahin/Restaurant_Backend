let draining = false;

export function isDraining(): boolean {
  return draining;
}

export function markDraining(): void {
  draining = true;
}

/** Test hook: reset module state between specs. */
export function resetDrainingForTests(): void {
  draining = false;
}

export interface ShutdownServer {
  close: (callback?: (err?: Error) => void) => void;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
}

export type ShutdownOutcome = 'drained' | 'forced';

export async function gracefulShutdown(options: {
  server: ShutdownServer;
  closeApp: () => Promise<void>;
  timeoutMs?: number;
  log?: (event: Record<string, unknown>) => void;
}): Promise<ShutdownOutcome> {
  const timeoutMs = options.timeoutMs ?? 25_000;
  const log = options.log ?? (() => undefined);
  markDraining();
  log({ event: 'shutdown.start', timeoutMs });

  const outcome = await new Promise<ShutdownOutcome>((resolve) => {
    let settled = false;
    const finish = (value: ShutdownOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      log({ event: 'shutdown.force_close', timeoutMs });
      options.server.closeAllConnections?.();
      finish('forced');
    }, timeoutMs);
    timer.unref?.();
    options.server.close(() => finish('drained'));
    // Idle keep-alive sockets would otherwise hold server.close() open
    // until their own timeout; in-flight requests are untouched.
    options.server.closeIdleConnections?.();
  });

  log({ event: 'shutdown.http_closed', outcome });
  await options.closeApp();
  log({ event: 'shutdown.complete', outcome });
  return outcome;
}
