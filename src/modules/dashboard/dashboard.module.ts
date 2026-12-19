import { Module } from '@nestjs/common';
import { DashboardController, RoiController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({
  controllers: [DashboardController, RoiController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
