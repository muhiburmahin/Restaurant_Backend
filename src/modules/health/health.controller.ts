import { Controller, Get, HttpStatus, Logger } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  ApiOkTypedEnvelopeResponse,
  ERROR_ENVELOPE_DESCRIPTION,
  ErrorEnvelopeDto,
  errorEnvelopeExample,
} from '../../common/decorators/api-envelope.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { HealthLiveResponseDto, HealthReadyResponseDto } from './health-response.dto';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { isDraining } from '../../common/utils/shutdown.util';
import { PrismaService } from '../../database/prisma.service';

/**
 * Health routes live OUTSIDE the /api/v1 prefix (excluded in main.ts):
 *   GET /health/live   process is up
 *   GET /health/ready  process + database + migrations current (503 otherwise)
 *
 * Readiness truly checks migration state (round-6): a bare SELECT 1
 * reported ready against an unmigrated / half-migrated / drifted
 * database, so a deploy that skipped `prisma migrate deploy` took
 * traffic and 500'd on missing tables. Expected migrations come from
 * prisma/migrations on disk (name + sha256 of migration.sql, matching
 * the checksum Prisma records); applied state comes from
 * _prisma_migrations. Pending, failed (started, never finished, not
 * rolled back), checksum-drifted and unknown-to-this-build migrations
 * all make the instance unready. Only migration NAMES are reported —
 * no checksums, no connection details.
 */

export interface ExpectedMigration {
  name: string;
  checksum: string;
}

export interface AppliedMigrationRow {
  migration_name: string;
  checksum: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

export interface MigrationState {
  ok: boolean;
  expected: number;
  applied: number;
  pending: string[];
  failed: string[];
  drifted: string[];
  unknown: string[];
}

/** Pure comparison (unit-tested without a database). */
export function evaluateMigrations(
  expected: ExpectedMigration[],
  rows: AppliedMigrationRow[],
): MigrationState {
  const expectedByName = new Map(expected.map((m) => [m.name, m.checksum]));
  const appliedNames = new Set<string>();
  const failed: string[] = [];
  const drifted: string[] = [];
  const unknown: string[] = [];

  for (const row of rows) {
    if (row.rolled_back_at) continue; // superseded attempt, ignore
    if (!row.finished_at) {
      failed.push(row.migration_name);
      continue;
    }
    appliedNames.add(row.migration_name);
    const expectedChecksum = expectedByName.get(row.migration_name);
    if (expectedChecksum === undefined) unknown.push(row.migration_name);
    else if (expectedChecksum !== row.checksum) drifted.push(row.migration_name);
  }

  const pending = expected
    .map((m) => m.name)
    .filter((name) => !appliedNames.has(name));

  return {
    // Fail closed (round 12): an empty expected set means the deploy
    // artifact lost prisma/migrations — that must never read as
    // "migrations current" against an unmigrated database.
    ok:
      expected.length > 0 &&
      pending.length === 0 &&
      failed.length === 0 &&
      drifted.length === 0 &&
      unknown.length === 0,
    expected: expected.length,
    applied: appliedNames.size,
    pending,
    failed,
    drifted,
    unknown,
  };
}

let expectedCache: ExpectedMigration[] | null = null;

/** Locate prisma/migrations from cwd or relative to this file (src/dist). */
export function loadExpectedMigrations(): ExpectedMigration[] {
  if (expectedCache) return expectedCache;
  const candidates = [
    join(process.cwd(), 'prisma', 'migrations'),
    join(__dirname, '..', '..', '..', 'prisma', 'migrations'),
    join(__dirname, '..', '..', '..', '..', 'prisma', 'migrations'),
  ];
  const dir = candidates.find((candidate) => existsSync(candidate));
  if (!dir) {
    throw new Error(
      'prisma/migrations directory not found; readiness cannot verify migration state.',
    );
  }
  const migrations = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      name,
      checksum: createHash('sha256')
        .update(readFileSync(join(dir, name, 'migration.sql')))
        .digest('hex'),
    }));
  if (migrations.length === 0) {
    // Partial deploy artifact: fail closed (503) rather than caching
    // an empty expected set that reads as ready (round 12).
    throw new Error(
      'prisma/migrations contains no migrations; readiness cannot verify migration state.',
    );
  }
  expectedCache = migrations;
  return migrations;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(HealthLiveResponseDto)
  @Get('live')
  @ApiOperation({ summary: 'Liveness probe' })
  live(): { status: string; timestamp: string } {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(HealthReadyResponseDto)
  @Get('ready')
  @ApiOperation({
    summary: 'Readiness probe (database + migrations; 503 while draining)',
  })
  @ApiResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: `Database unreachable, migrations not current, or shutting down. ${ERROR_ENVELOPE_DESCRIPTION}`,
    type: ErrorEnvelopeDto,
    // Top-level example — see api-envelope.decorator.ts. 5xx wording
    // is the exception filter's generic message; internal details
    // (database/migration state) never echo.
    example: {
      ...errorEnvelopeExample(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCodes.DATABASE_UNAVAILABLE,
        'Something went wrong. Please try again.',
      ),
      path: '/health/ready',
    },
  })
  async ready(): Promise<Record<string, unknown>> {
    if (isDraining()) {
      throw new AppError(
        ErrorCodes.DATABASE_UNAVAILABLE,
        'Instance is shutting down.',
        HttpStatus.SERVICE_UNAVAILABLE,
        { database: 'draining' },
      );
    }
    let state: MigrationState;
    try {
      state = await this.checkMigrations(2000);
    } catch (err) {
      this.logger.error({
        event: 'health.ready_failed',
        reason: 'database_unreachable_or_migrations_unreadable',
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AppError(
        ErrorCodes.DATABASE_UNAVAILABLE,
        'Database is not reachable.',
        HttpStatus.SERVICE_UNAVAILABLE,
        { database: 'down' },
      );
    }
    if (!state.ok) {
      this.logger.error({
        event: 'health.ready_failed',
        reason: 'migrations_not_current',
        pending: state.pending,
        failed: state.failed,
        drifted: state.drifted,
        unknown: state.unknown,
      });
      throw new AppError(
        ErrorCodes.DATABASE_UNAVAILABLE,
        'Database migrations are not current.',
        HttpStatus.SERVICE_UNAVAILABLE,
        { database: 'up', migrations: state },
      );
    }
    return {
      status: 'ok',
      database: 'up',
      migrations: {
        applied: state.applied,
        expected: state.expected,
        pending: state.pending,
      },
      timestamp: new Date().toISOString(),
    };
  }

  private async checkMigrations(timeoutMs: number): Promise<MigrationState> {
    const expected = loadExpectedMigrations();
    // Bounded on both sides: statement_timeout caps the query in
    // Postgres, the race caps pool-wait + round-trip in this process.
    const rows = await Promise.race([
      this.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `SET LOCAL statement_timeout = ${Math.max(timeoutMs - 500, 100)}`,
        );
        return tx.$queryRaw<AppliedMigrationRow[]>`
          SELECT migration_name, checksum, finished_at, rolled_back_at
          FROM "_prisma_migrations"`;
      }),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('Migration check timeout')),
          timeoutMs,
        ).unref(),
      ),
    ]);
    return evaluateMigrations(expected, rows);
  }
}
