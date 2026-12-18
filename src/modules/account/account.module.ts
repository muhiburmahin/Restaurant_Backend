import { Module } from '@nestjs/common';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { ReservationsModule } from '../reservations/reservations.module';
import { OrdersModule } from '../orders/orders.module';

/**
 * AccountModule — My Account reservations/orders. Reuses the shared
 * ReservationsService/OrdersService mutation paths (deposit refunds,
 * balance restore) behind own-account ownership checks.
 */
@Module({
  imports: [ReservationsModule, OrdersModule],
  controllers: [AccountController],
  providers: [AccountService],
  exports: [AccountService],
})
export class AccountModule {}
