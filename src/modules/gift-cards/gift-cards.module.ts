import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import {
  AdminGiftCardDesignsController,
  AdminGiftCardsController,
  PublicGiftCardsController,
} from './gift-cards.controller';
import { GiftCardsService } from './gift-cards.service';

@Module({
  imports: [PaymentsModule],
  controllers: [
    AdminGiftCardDesignsController,
    PublicGiftCardsController,
    AdminGiftCardsController,
  ],
  providers: [GiftCardsService],
  exports: [GiftCardsService],
})
export class GiftCardsModule {}
