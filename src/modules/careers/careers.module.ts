import { Module } from '@nestjs/common';
import { AdminCareersController, PublicCareersController } from './careers.controller';
import { CareersService } from './careers.service';

@Module({
  controllers: [PublicCareersController, AdminCareersController],
  providers: [CareersService],
  exports: [CareersService],
})
export class CareersModule {}
