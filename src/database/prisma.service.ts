import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

export const STARTUP_CONNECT_TIMEOUT_MS = 2_000;
const RECONNECT_INITIAL_DELAY_MS = 5_000;
const RECONNECT_MAX_DELAY_MS = 30_000;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private connected = false;
  private destroyed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;

  constructor() {
    super({
      log: [
        { emit: 'event', level: 'query' },
        { emit: 'stdout', level: 'warn' },
        { emit: 'stdout', level: 'error' },
      ],
    });
    const slowMs = parseSlowQueryMs(process.env.SLOW_QUERY_MS);
    (
      this as unknown as {
        $on: (
          event: string,
          cb: (e: { duration: number; query: string; target?: string }) => void,
        ) => void;
      }
    ).$on('query', (e) => {
      const entry = buildSlowQueryLog(e, slowMs);
      if (entry) this.logger.warn(entry);
    });
  }

  get isConnected(): boolean {
    return this.connected;
  }

  async onModuleInit(): Promise<void> {
    this.destroyed = false;
    await this.tryConnectBounded(STARTUP_CONNECT_TIMEOUT_MS);
  }

  /**
   * Attempt `$connect()` within a bounded startup budget so an unreachable
   * database never blocks HTTP server startup or `/health/live`. On failure
   * or timeout, schedules bounded background retries until connected or
   * destroyed.
   */
  async tryConnectBounded(
    timeoutMs: number = STARTUP_CONNECT_TIMEOUT_MS,
  ): Promise<boolean> {
    if (this.destroyed) return false;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.$connect(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Database startup connect timed out after ${timeoutMs}ms`)),
            timeoutMs,
          );
          timer.unref();
        }),
      ]);
      this.connected = true;
      this.reconnectAttempt = 0;
      this.logger.log('Database connected');
      return true;
    } catch (err) {
      this.connected = false;
      this.logger.error(
        'Database connection failed at startup; /health/ready will report 503 until it recovers.',
        err instanceof Error ? err.message : String(err),
      );
      this.scheduleReconnect(timeoutMs);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private scheduleReconnect(timeoutMs: number): void {
    if (this.destroyed || this.reconnectTimer) return;
    const delayMs = Math.min(
      RECONNECT_MAX_DELAY_MS,
      RECONNECT_INITIAL_DELAY_MS * Math.pow(2, this.reconnectAttempt),
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.tryConnectBounded(timeoutMs);
    }, delayMs);
    this.reconnectTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connected = false;
    await this.$disconnect();
  }

  /** Readiness probe with a hard timeout (never hangs the health route). */
  async ping(timeoutMs = 2000): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.$queryRaw`SELECT 1`,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('DB ping timeout')), timeoutMs);
          timer.unref();
        }),
      ]);
      this.connected = true;
      return true;
    } catch {
      this.connected = false;
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** SLOW_QUERY_MS parsing: invalid/unset falls back to 500 (env schema
 * also validates 1..60000 at boot; this guards direct construction). */
export function parseSlowQueryMs(raw: string | undefined): number {
  const value = Number(raw ?? 500);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 500;
}

export function sanitizeQueryForLog(query: string): string {
  return query
    .replace(/'(?:[^']|'')*'/g, "'?'")
    .replace(/\b\d{7,}\b/g, '?')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export interface SlowQueryLog {
  event: 'db.slow_query';
  durationMs: number;
  thresholdMs: number;
  target?: string;
  query: string;
}

/** Structured slow-query log entry, or null below the threshold. */
export function buildSlowQueryLog(
  e: { duration: number; query: string; target?: string },
  thresholdMs: number,
): SlowQueryLog | null {
  if (e.duration < thresholdMs) return null;
  return {
    event: 'db.slow_query',
    durationMs: e.duration,
    thresholdMs,
    ...(e.target ? { target: e.target } : {}),
    query: sanitizeQueryForLog(e.query),
  };
}
