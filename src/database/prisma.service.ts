import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma client with lifecycle hooks. A failed initial connect is logged,
 * not fatal: /health/live must still answer and /health/ready reports the
 * database state honestly (503) instead of the process crash-looping.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      log: [
        { emit: 'event', level: 'query' },
        { emit: 'stdout', level: 'warn' },
        { emit: 'stdout', level: 'error' },
      ],
    });
    const slowMs = parseSlowQueryMs(process.env.SLOW_QUERY_MS);
    // Slow-query logging (round 9): structured JSON line when a query
    // meets/exceeds SLOW_QUERY_MS (default 500). Params are NEVER
    // logged (they carry guest PII/secrets); string literals in the
    // SQL text are scrubbed too — see sanitizeQueryForLog.
    (this as unknown as {
      $on: (
        event: string,
        cb: (e: { duration: number; query: string; target?: string }) => void,
      ) => void;
    }).$on('query', (e) => {
      const entry = buildSlowQueryLog(e, slowMs);
      if (entry) this.logger.warn(entry);
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.logger.log('Database connected');
    } catch (err) {
      this.logger.error(
        'Database connection failed at startup; /health/ready will report 503 until it recovers.',
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Readiness probe with a hard timeout (never hangs the health route). */
  async ping(timeoutMs = 2000): Promise<boolean> {
    try {
      await Promise.race([
        this.$queryRaw`SELECT 1`,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('DB ping timeout')), timeoutMs),
        ),
      ]);
      return true;
    } catch {
      return false;
    }
  }
}

/** SLOW_QUERY_MS parsing: invalid/unset falls back to 500 (env schema
 * also validates 1..60000 at boot; this guards direct construction). */
export function parseSlowQueryMs(raw: string | undefined): number {
  const value = Number(raw ?? 500);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 500;
}

/**
 * Make SQL text safe to log: Prisma parameterises values ($1, $2…)
 * and the params themselves are never logged, but a raw/unsafe query
 * could embed literals — scrub quoted strings and long digit runs
 * (phone/card-like) before truncating. Table/column names survive,
 * which is what makes the log useful for finding the slow query.
 */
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
