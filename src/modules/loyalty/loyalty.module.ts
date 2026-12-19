import { Module } from '@nestjs/common';
import {
  AccountLoyaltyController,
  AdminLoyaltyController,
  PublicLoyaltyController,
} from './loyalty.controller';
import { LoyaltyService } from './loyalty.service';

@Module({
  controllers: [
    PublicLoyaltyController,
    AccountLoyaltyController,
    AdminLoyaltyController,
  ],
  providers: [LoyaltyService],
  exports: [LoyaltyService],
})
export class LoyaltyModule {}
