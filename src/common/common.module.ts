import { Global, Module } from '@nestjs/common';
import { OutboxService } from './outbox/outbox.service';
import { PublicCacheService } from './cache/public-cache.service';
import { JobsService } from './jobs/jobs.service';
import {
  ErrorTrackingService,
  MetricsController,
  MetricsService,
} from './observability/observability';

/** Global infrastructure services: single Outbox/Jobs instances so handler
 * and job registration from feature modules actually fires. */
@Global()
@Module({
  controllers: [MetricsController],
  providers: [OutboxService, JobsService, MetricsService, ErrorTrackingService, PublicCacheService],
  exports: [OutboxService, JobsService, MetricsService, ErrorTrackingService, PublicCacheService],
})
export class CommonModule {}
