import {
  Controller,
  Get,
  Injectable,
  Logger,
  Optional,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import {
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../decorators/api-envelope.decorator';
import {
  DeadLetterListResponseDto,
  DeadLetterRetryResponseDto,
  MetricsResponseDto,
} from './observability-response.dto';
import { CurrentUser } from '../decorators/current-user.decorator';
import { RequirePermissions } from '../decorators/permissions.decorator';
import type { AuthenticatedUser } from '../utils/authenticated-user.util';
import { redact } from '../logging/json-logger';
import { JobsService } from '../jobs/jobs.service';
import { OutboxService } from '../outbox/outbox.service';
import type { Env } from '../../config/env.schema';

/**
 * Minimal in-process metrics (optional-ready for prom-client later):
 * request counts by status class + error counts by code.
 *
 * Accuracy notes (round-6): counters are per-process and reset on
 * restart — the snapshot says so (`scope: 'process'`, `instanceId`) so
 * nobody sums two instances or reads a restart as traffic dropping to
 * zero. HTTP counting is exactly-once per request across the logging
 * interceptor and the exception filter (guard/404 errors never reach
 * the interceptor; handler errors reach both) via markHttpCounted.
 * Durable operational state (outbox counts incl. dead letters, jobs
 * status) is read from the database / jobs service at request time.
 */
@Injectable()
export class MetricsService {
  private readonly counters = new Map<string, number>();
  private readonly startedAt = new Date();
  private readonly instanceId = randomUUID();

  increment(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  snapshot(): Record<string, unknown> {
    return {
      scope: 'process',
      instanceId: this.instanceId,
      startedAt: this.startedAt.toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.startedAt.getTime()) / 1000),
      counters: Object.fromEntries([...this.counters.entries()].sort()),
    };
  }
}

const HTTP_COUNTED = Symbol.for('ember-oak.http-counted');

/**
 * Exactly-once HTTP metric: returns true the first time it is called
 * for a request, false afterwards. The exception filter (guard errors,
 * 404s, handler errors) and the logging interceptor (successes, client
 * aborts) both call this before incrementing, so every response is
 * counted once and none is missed.
 */
export function markHttpCounted(request: object): boolean {
  const record = request as Record<symbol, unknown>;
  if (record[HTTP_COUNTED]) return false;
  record[HTTP_COUNTED] = true;
  return true;
}

/**
 * Error-tracking hook: off by default; when SENTRY_DSN is set, 5xx errors
 * are captured here (wire the Sentry SDK in this one place later).
 * Never sends secrets/PII — payloads are redacted first.
 */
@Injectable()
export class ErrorTrackingService {
  private readonly logger = new Logger(ErrorTrackingService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  capture(error: unknown, context: Record<string, unknown>): void {
    if (!this.config.get('SENTRY_DSN', { infer: true })) return;
    this.logger.error({
      event: 'error_tracking.capture',
      ...(redact({
        message: error instanceof Error ? error.message : String(error),
        ...context,
      }) as Record<string, unknown>),
    });
  }
}

/**
 * Admin operations surface. Permission: settings.manage (OWNER/ADMIN
 * only in the seeded roles). Metrics and dead letters expose error
 * codes, event types and aggregate ids, and retry re-queues payment /
 * notification side-effects — that is platform administration, not
 * reporting, so reports.read (which MANAGER holds) was too broad.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin')
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    private readonly config: ConfigService<Env, true>,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
  ) {}

  @ApiOkTypedEnvelopeResponse(MetricsResponseDto)
  @Get('metrics')
  @RequirePermissions('settings.manage')
  @ApiOperation({ summary: 'Metrics snapshot: process counters + outbox/jobs state (admin)' })
  async getMetrics(): Promise<Record<string, unknown>> {
    if (!this.config.get('METRICS_ENABLED', { infer: true })) {
      return { enabled: false };
    }
    let outbox: Record<string, unknown>;
    try {
      outbox = this.outbox
        ? { counts: await this.outbox.statusCounts() }
        : { counts: null, note: 'outbox service unavailable' };
    } catch {
      // Metrics must still answer when the DB is the thing that is down.
      outbox = { counts: null, note: 'database unreachable' };
    }
    return {
      enabled: true,
      ...this.metrics.snapshot(),
      outbox,
      jobs: this.jobs?.status() ?? null,
    };
  }

  @ApiOkTypedEnvelopeResponse(DeadLetterListResponseDto)
  @Get('outbox/dead-letter')
  @RequirePermissions('settings.manage')
  @ApiOperation({
    summary: 'List dead-lettered outbox events (payloads withheld)',
  })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'limit', required: false, example: '50' })
  async listDeadLetters(
    @Query('limit') limit?: string,
  ): Promise<Record<string, unknown>> {
    const parsed = limit === undefined ? 50 : Number(limit);
    const result = await this.requireOutbox().listDeadLetters(
      Number.isFinite(parsed) ? parsed : 50,
    );
    return {
      ...result,
      jobsEnabled: this.config.get('JOBS_ENABLED', { infer: true }),
    };
  }

  @ApiOkTypedEnvelopeResponse(DeadLetterRetryResponseDto)
  @Post('outbox/dead-letter/:id/retry')
  @RequirePermissions('settings.manage')
  @ApiOperation({
    summary: 'Re-queue a dead-lettered outbox event for the next jobs tick',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  async retryDeadLetter(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ): Promise<Record<string, unknown>> {
    const result = await this.requireOutbox().retryDeadLetter(id, user.id);
    return {
      ...result,
      jobsEnabled: this.config.get('JOBS_ENABLED', { infer: true }),
      note: 'Queued as PENDING; delivered by the next jobs tick (at-least-once, handlers are idempotent).',
    };
  }

  private requireOutbox(): OutboxService {
    if (!this.outbox) throw new Error('Outbox service unavailable');
    return this.outbox;
  }
}
