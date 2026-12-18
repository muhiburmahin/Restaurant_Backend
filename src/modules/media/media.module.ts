import { Module } from '@nestjs/common';
import { AdminMediaController, PublicMediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({
  controllers: [AdminMediaController, PublicMediaController],
  providers: [MediaService],
  exports: [MediaService],
})
export class MediaModule {}
