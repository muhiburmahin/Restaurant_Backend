import { Module } from '@nestjs/common';
import {
  AdminPromotionsController,
  PublicPromotionsController,
} from './promotions.controller';
import { PromotionsService } from './promotions.service';

@Module({
  controllers: [PublicPromotionsController, AdminPromotionsController],
  providers: [PromotionsService],
  exports: [PromotionsService],
})
export class PromotionsModule {}
