import { ApiProperty } from '@nestjs/swagger';

/**
 * Health response DTOs (round 24D) — OpenAPI documentation of
 * HealthController. Documentation only. The 503 readiness failure
 * keeps the error envelope (migration names only, never checksums
 * or connection details).
 */

const TS = '2026-12-18T00:00:00.000Z';

/** data of GET /health/live (outside the /api/v1 prefix). */
export class HealthLiveResponseDto {
  @ApiProperty({ enum: ['ok'], example: 'ok' }) status!: 'ok';
  @ApiProperty({ format: 'date-time', example: TS }) timestamp!: string;
}

/** Migration summary inside the readiness response. */
export class HealthMigrationsDto {
  @ApiProperty({ type: 'integer', example: 42 }) applied!: number;
  @ApiProperty({ type: 'integer', example: 42 }) expected!: number;
  @ApiProperty({ type: [String], example: [], description: 'Always empty on a 200 (pending migrations make the instance unready, 503)' }) pending!: string[];
}

/** data of GET /health/ready (200 only; otherwise 503 error envelope). */
export class HealthReadyResponseDto {
  @ApiProperty({ enum: ['ok'], example: 'ok' }) status!: 'ok';
  @ApiProperty({ enum: ['up'], example: 'up' }) database!: 'up';
  @ApiProperty({ type: HealthMigrationsDto }) migrations!: HealthMigrationsDto;
  @ApiProperty({ format: 'date-time', example: TS }) timestamp!: string;
}
