import { Module } from '@nestjs/common';
import { ReservationsController } from './reservations.controller';
import { ReservationsService } from './reservations.service';
import { PaymentsModule } from '../payments/payments.module';

/**
 * ReservationsModule — availability, booking engine, deposit holds.
 * Imports PaymentsModule for deposit intents/refunds. OutboxService /
 * JobsService are injected optionally (app-shell providers); the
 * service falls back gracefully if the shell has not exported them.
 */
@Module({
  imports: [PaymentsModule],
  controllers: [ReservationsController],
  providers: [ReservationsService],
  exports: [ReservationsService],
})
export class ReservationsModule {}
