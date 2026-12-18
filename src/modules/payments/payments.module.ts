import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

/**
 * PaymentsModule — Stripe intents/webhooks/refunds.
 * Exports PaymentsService for reservations (deposit), orders (checkout)
 * and gift-cards (purchase) modules. Prisma/Stripe/Config are global.
 */
@Module({
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
