import { Module } from '@nestjs/common';
import {
  AccountPreferencesController,
  AdminCustomersController,
} from './customers.controller';
import { CustomersService } from './customers.service';

@Module({
  controllers: [AdminCustomersController, AccountPreferencesController],
  providers: [CustomersService],
  exports: [CustomersService],
})
export class CustomersModule {}
