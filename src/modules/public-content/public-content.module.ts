import { Module } from '@nestjs/common';
import {
  AdminContentController,
  PublicContentController,
} from './public-content.controller';
import { PublicContentService } from './public-content.service';

@Module({
  controllers: [PublicContentController, AdminContentController],
  providers: [PublicContentService],
  exports: [PublicContentService],
})
export class PublicContentModule {}
