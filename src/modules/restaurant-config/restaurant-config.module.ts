import { Module } from '@nestjs/common';
import {
  AdminRestaurantConfigController,
  PublicRestaurantController,
} from './restaurant-config.controller';
import { RestaurantConfigService } from './restaurant-config.service';

@Module({
  controllers: [PublicRestaurantController, AdminRestaurantConfigController],
  providers: [RestaurantConfigService],
  exports: [RestaurantConfigService],
})
export class RestaurantConfigModule {}
