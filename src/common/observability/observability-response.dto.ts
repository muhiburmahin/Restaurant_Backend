import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Admin operations response DTOs (round 25A) — OpenAPI documentation of
 * the exact objects MetricsController returns (observability.ts),
 * built from MetricsService.snapshot(), OutboxService.statusCounts() /
 * listDeadLetters() / retryDeadLetter() and JobsService.status().
 * Documentation only; nothing here runs at request time.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TIMESTAMP_EXAMPLE = '2026-12-18T00:00:00.000Z';

/**
 * Outbox event counts by status (OutboxService.statusCounts):
 * every OutboxStatus key is always present, zero-filled.
 */
export class MetricsOutboxCountsDto {
  @ApiProperty({ type: 'integer', minimum: 0, example: 3 }) PENDING!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 1 }) PROCESSING!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 128 }) SENT!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 2 }) FAILED!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 1 }) DEAD_LETTER!: number;
}

/**
 * Outbox block of GET /admin/metrics. counts is null (and note says
 * why) when the outbox service is unavailable or the database is
 * unreachable — metrics still answers in that case.
 */
export class MetricsOutboxDto {
  @ApiProperty({ type: MetricsOutboxCountsDto, nullable: true })
  counts!: MetricsOutboxCountsDto | null;

  @ApiPropertyOptional({
    example: 'database unreachable',
    description:
      'Present only when counts is null: "outbox service unavailable" or "database unreachable"',
  })
  note?: string;
}

/** One job/stage entry of JobsStatusDto.jobStatuses (round 56C). */
export class JobStatusDto {
  @ApiProperty({ example: 'payments.reconcile-stale', description: 'Registered domain job name, or a built-in stage: outbox.drain / cleanup.expired' })
  name!: string;
  @ApiProperty({ example: false, description: 'An invocation is in flight right now (including one abandoned by its timeout)' })
  running!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE, description: 'Null before the first start' })
  lastStartedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE, description: 'Last invocation that settled fulfilled; null before the first success' })
  lastSucceededAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE, description: 'Last invocation that settled rejected; null if none' })
  lastFailedAt!: string | null;
  @ApiProperty({ type: 'integer', minimum: 0, nullable: true, example: 42, description: 'Seconds since lastSucceededAt at response time; null before the first success (never a fake 0)' })
  secondsSinceLastSuccess!: number | null;
  @ApiProperty({ type: 'integer', minimum: 0, nullable: true, example: 660, description: 'Staleness bound in seconds: max(3x interval, interval + 8m tick budget + 120s handler overshoot); null while the scheduler is disabled/stopped' })
  staleThresholdSeconds!: number | null;
  @ApiProperty({ type: 'boolean', nullable: true, example: false, description: 'True = no success inside staleThresholdSeconds (overdue, not proven broken: rotation lag under sustained load or a locked-out instance also reads stale — alert on all instances stale). Null = not judgeable yet (disabled, or never succeeded but still inside the threshold since registration/enable). False = succeeded inside the threshold' })
  stale!: boolean | null;
}

/** Jobs block of GET /admin/metrics (JobsService.status). */
export class JobsStatusDto {
  @ApiProperty({ example: true }) enabled!: boolean;
  @ApiProperty({ example: false, description: 'A jobs tick is executing right now' })
  running!: boolean;
  @ApiProperty({
    type: 'integer', minimum: 10, nullable: true, example: 60,
    description:
      'Configured tick interval in seconds (JOBS_INTERVAL_SECONDS) while the scheduler is running; null when jobs are disabled or stopped. With lastSuccessfulTickFinishedAt, lets a monitor judge tick staleness without hard-coding the interval.',
  })
  intervalSeconds!: number | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE, description: 'Null before the first tick' })
  lastTickStartedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE, description: 'Null before the first tick finishes' })
  lastTickFinishedAt!: string | null;
  @ApiProperty({
    type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE,
    description:
      'Finish time of the last tick that held the advisory lock and ran its stages (outcome "ran"); null before the first successful tick. Unlike lastTickFinishedAt it does not advance on error or locked-out ticks. Per-process: in a multi-instance deployment a locked-out instance can legitimately have an old or null value while another instance runs the jobs.',
  })
  lastSuccessfulTickFinishedAt!: string | null;
  @ApiProperty({
    enum: ['ran', 'locked-out', 'skipped-running', 'stopping', 'error'],
    nullable: true,
    example: 'ran',
    description: 'Outcome of the last tick; null before the first tick',
  })
  lastTickOutcome!: 'ran' | 'locked-out' | 'skipped-running' | 'stopping' | 'error' | null;
  @ApiProperty({ type: 'integer', minimum: 0, example: 42 }) ticksRan!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 1, description: 'Ticks that lost the cross-instance advisory lock' })
  ticksLockedOut!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 0 }) ticksErrored!: number;
  @ApiProperty({ type: [String], example: ['exports.purge-expired', 'payments.reconcile-stale'], description: 'Domain jobs registered with the scheduler, sorted (built-in outbox/cleanup stages are in jobStatuses, not here)' })
  registeredJobs!: string[];
  @ApiProperty({ type: 'integer', minimum: 0, nullable: true, example: 42, description: 'Seconds since lastSuccessfulTickFinishedAt at response time; null before the first successful tick (never a fake 0)' })
  secondsSinceLastSuccessfulTick!: number | null;
  @ApiProperty({ type: 'integer', minimum: 0, nullable: true, example: 660, description: 'Tick staleness bound in seconds: max(3x interval, interval + 8m tick budget + 120s handler overshoot), so a legitimately long tick never reads stale mid-flight; null while the scheduler is disabled/stopped' })
  staleThresholdSeconds!: number | null;
  @ApiProperty({ type: 'boolean', nullable: true, example: false, description: 'True = no successful tick inside staleThresholdSeconds (per-process: a locked-out instance reads stale while another runs the jobs — alert on all instances stale). Null = not judgeable yet (disabled, or never succeeded but still inside the threshold since enable). False = succeeded inside the threshold' })
  stale!: boolean | null;
  @ApiProperty({ type: [JobStatusDto], description: 'Per-job/stage success tracking, sorted by name: every registered domain job plus the built-in outbox.drain and cleanup.expired stages. A job failing every tick shows here even though the tick itself still counts as ran' })
  jobStatuses!: JobStatusDto[];
}

/**
 * data of GET /admin/metrics. When metrics are disabled the payload
 * is exactly { enabled: false }; every other key is present only
 * when enabled is true. Counters are per-process and reset on
 * restart (scope/instanceId say so) — never sum two instances.
 */
export class MetricsResponseDto {
  @ApiProperty({ example: true, description: 'False = metrics disabled; no other key is present' })
  enabled!: boolean;

  @ApiPropertyOptional({ enum: ['process'], example: 'process', description: 'Counters are per-process, reset on restart' })
  scope?: 'process';

  @ApiPropertyOptional({ format: 'uuid', example: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', description: 'This process instance; changes on restart' })
  instanceId?: string;

  @ApiPropertyOptional({ format: 'date-time', example: TIMESTAMP_EXAMPLE, description: 'When this process started counting' })
  startedAt?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, example: 3600 })
  uptimeSeconds?: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { 'http.requests.2xx': 120, 'http.requests.4xx': 7, 'errors.VALIDATION_ERROR': 3 },
    description:
      'Counter name -> count, sorted by name. http.requests.<class>xx per status class; errors.<code> per error code. A missing key means zero.',
  })
  counters?: Record<string, number>;

  @ApiPropertyOptional({ type: MetricsOutboxDto })
  outbox?: MetricsOutboxDto;

  @ApiPropertyOptional({ type: JobsStatusDto, nullable: true, description: 'Null when the jobs service is unavailable' })
  jobs?: JobsStatusDto | null;
}

/**
 * One dead-lettered outbox event (GET /admin/outbox/dead-letter).
 * The payload is deliberately withheld — it can carry guest contact
 * details and one-time tokens.
 */
export class DeadLetterItemDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'order.cancelled' }) eventType!: string;
  @ApiProperty({ example: 'Order' }) aggregateType!: string;
  @ApiProperty({ example: ID_EXAMPLE }) aggregateId!: string;
  @ApiProperty({ type: 'integer', minimum: 0, example: 5, description: 'Delivery attempts before dead-lettering' })
  attempts!: number;
  @ApiProperty({ type: 'string', nullable: true, example: 'SMTP connection refused', description: 'Sanitised last delivery error' })
  lastError!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'req_01J9Z8K7Q6M5N4P3R2S1T0V9W8', description: 'Originating request id for log correlation; null when none was recorded' })
  requestId!: string | null;
  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE }) updatedAt!: string;
}

/** Page meta of the dead-letter list (limit-only view, always page 1). */
export class DeadLetterPageMetaDto {
  @ApiProperty({ type: 'integer', example: 1, description: 'Always 1: this view takes a limit only' })
  page!: number;
  @ApiProperty({ type: 'integer', example: 50, description: 'Effective limit (requested limit clamped to 1-100, default 50)' })
  limit!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 1, description: 'Total dead-lettered events' })
  total!: number;
  @ApiProperty({ type: 'integer', minimum: 0, example: 1, description: '0 when total is 0' })
  totalPages!: number;
  @ApiProperty({ example: false }) hasNextPage!: boolean;
  @ApiProperty({ example: false }) hasPreviousPage!: boolean;
}

/** data of GET /admin/outbox/dead-letter (newest first). */
export class DeadLetterListResponseDto {
  @ApiProperty({ type: [DeadLetterItemDto], description: 'Newest first, capped at the limit' })
  items!: DeadLetterItemDto[];
  @ApiProperty({ type: 'integer', minimum: 0, example: 1, description: 'Total dead-lettered events' })
  total!: number;
  @ApiProperty({ type: DeadLetterPageMetaDto }) meta!: DeadLetterPageMetaDto;
  @ApiProperty({ example: true, description: 'False = the jobs scheduler is off, so retries will not be delivered until it runs' })
  jobsEnabled!: boolean;
}

/** data of POST /admin/outbox/dead-letter/:id/retry. */
export class DeadLetterRetryResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: ['PENDING'], example: 'PENDING', description: 'Re-queued with attempts reset, due immediately' })
  status!: 'PENDING';
  @ApiProperty({ example: 'order.cancelled' }) eventType!: string;
  @ApiProperty({ example: true, description: 'False = the jobs scheduler is off, so delivery waits until it runs' })
  jobsEnabled!: boolean;
  @ApiProperty({
    example:
      'Queued as PENDING; delivered by the next jobs tick (at-least-once, handlers are idempotent).',
  })
  note!: string;
}
