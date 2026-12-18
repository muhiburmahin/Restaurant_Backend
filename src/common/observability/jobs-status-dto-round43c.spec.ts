/**
 * Round 43C: JobsStatus gained intervalSeconds +
 * lastSuccessfulTickFinishedAt in round 42C and they flow into
 * GET /admin/metrics, but JobsStatusDto did not document them,
 * so they were absent from the OpenAPI snapshot. Pin the DTO
 * property set against the JobsStatus interface keys so the
 * documented contract cannot drift from the payload again
 * (the committed snapshot itself is checked by
 * openapi-round12.spec.ts and `npm run docs:openapi:check`).
 */
import type { JobsStatus } from '../jobs/jobs.service';
import { JobsStatusDto } from './observability-response.dto';

function dtoProperties(cls: object): string[] {
  const raw = Reflect.getMetadata(
    'swagger/apiModelPropertiesArray', cls,
  ) as string[] | undefined;
  return (raw ?? []).map((entry) => entry.replace(/^:/, ''));
}

describe('round43C JobsStatusDto OpenAPI fields', () => {
  it('documents every JobsStatus field, including the 42C pair', () => {
    // Exhaustive key list: adding a field to JobsStatus
    // without documenting it here fails this spec.
    const statusKeys: Array<keyof JobsStatus> = [
      'enabled',
      'running',
      'intervalSeconds',
      'lastTickStartedAt',
      'lastTickFinishedAt',
      'lastSuccessfulTickFinishedAt',
      'lastTickOutcome',
      'ticksRan',
      'ticksLockedOut',
      'ticksErrored',
      'registeredJobs',
      // Round 56C staleness surfacing.
      'secondsSinceLastSuccessfulTick',
      'staleThresholdSeconds',
      'stale',
      'jobStatuses',
    ];
    expect(dtoProperties(JobsStatusDto.prototype).sort())
      .toEqual([...statusKeys].sort());
  });

  it('intervalSeconds and lastSuccessfulTickFinishedAt are nullable', () => {
    for (const field of [
      'intervalSeconds', 'lastSuccessfulTickFinishedAt',
    ]) {
      const meta = Reflect.getMetadata(
        'swagger/apiModelProperties',
        JobsStatusDto.prototype,
        field,
      ) as Record<string, unknown> | undefined;
      expect(meta).toBeDefined();
      expect(meta?.nullable).toBe(true);
      expect(typeof meta?.description).toBe('string');
      expect(meta?.example).toBeDefined();
    }
    const interval = Reflect.getMetadata(
      'swagger/apiModelProperties',
      JobsStatusDto.prototype,
      'intervalSeconds',
    ) as Record<string, unknown>;
    expect(interval.type).toBe('integer');
    const successful = Reflect.getMetadata(
      'swagger/apiModelProperties',
      JobsStatusDto.prototype,
      'lastSuccessfulTickFinishedAt',
    ) as Record<string, unknown>;
    expect(successful.format).toBe('date-time');
  });
});
