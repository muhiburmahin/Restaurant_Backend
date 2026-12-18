import { Module } from '@nestjs/common';
import { AdminThemeController, PublicThemeController } from './theme.controller';
import { ThemeService } from './theme.service';

@Module({
  controllers: [PublicThemeController, AdminThemeController],
  providers: [ThemeService],
  exports: [ThemeService],
})
export class ThemeModule {}
