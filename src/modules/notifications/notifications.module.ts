import { Module } from '@nestjs/common';
import { AdminNotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.facade';

@Module({
  controllers: [AdminNotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
