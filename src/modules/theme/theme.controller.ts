import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { InvalidatePublicCache, PublicCache } from '../../common/cache/public-cache.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { ThemeService } from './theme.service';
import { AdminThemeResponseDto, PublicThemeResponseDto } from './theme-response.dto';
import {
  BODY_FONTS,
  HEADING_FONTS,
  THEME_PRESET_KEYS,
  presetKeySchema,
  updateThemeSchema,
  type ThemePresetKey,
  type UpdateThemeDto,
} from './theme.validation';

// Example colours are the charcoal-gold default theme, so the assembled
// example body is a coherent, contrast-safe set an admin could send as-is.
const hex = (example: string) => ({
  type: 'string',
  pattern: '^#[0-9A-Fa-f]{6}$',
  example,
});

/**
 * Guest theme: active colours/fonts + the preset catalogue. ETag/304
 * with a 60s max-age; an admin change invalidates the cache at once
 * (this instance) so it is visible on the next page load. The payload's
 * `active.version`/`active.updatedAt` let the frontend detect changes.
 */
@ApiTags('public-theme')
@ApiErrorEnvelopeResponses()
@Controller('public/theme')
export class PublicThemeController {
  constructor(private readonly service: ThemeService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicThemeResponseDto)
  // ETag/304 + bounded max-age from the public cache (round 9); an
  // admin theme write invalidates immediately on this instance.
  @PublicCache({ namespace: 'theme', maxTtlSeconds: 60 })
  @Get()
  @ApiOperation({
    summary:
      'Active site theme (colours + fonts, presetKey, version, updatedAt) and all theme presets',
  })
  getTheme() {
    return this.service.getPublicTheme();
  }
}

/**
 * Admin theme editor. Reads need settings.read; writes (custom PUT and
 * preset apply) need settings.manage (OWNER/ADMIN in the seeded role
 * matrix). Writes are audit-logged and bust the public cache at once.
 */
@ApiTags('admin-theme')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
// 'restaurant' too: the public restaurant payload embeds the
// site.theme row in its settings map (round-31C).
@InvalidatePublicCache('theme', 'restaurant')
@Controller('admin/theme')
export class AdminThemeController {
  constructor(private readonly service: ThemeService) {}

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminThemeResponseDto)
  @Header('Cache-Control', 'no-store')
  @Get()
  @ApiOperation({
    summary: 'Active theme, presets and the heading/body font allowlists',
  })
  getTheme() {
    return this.service.getAdminTheme();
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminThemeResponseDto)
  @Header('Cache-Control', 'no-store')
  @Put()
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'primary',
        'secondary',
        'accent',
        'background',
        'surface',
        'text',
        'mutedText',
        'headingFont',
        'bodyFont',
      ],
      properties: {
        primary: hex('#14100B'),
        secondary: hex('#C9A24B'),
        accent: hex('#B45A32'),
        background: hex('#F5EEDD'),
        surface: hex('#FFF9EC'),
        text: hex('#211A12'),
        mutedText: hex('#6F6152'),
        headingFont: { type: 'string', enum: [...HEADING_FONTS], example: 'Playfair Display' },
        bodyFont: { type: 'string', enum: [...BODY_FONTS], example: 'Inter' },
      },
    },
  })
  @ApiOperation({
    summary:
      'Replace the active theme with custom colours/fonts (full theme; #RRGGBB hex, allowlisted fonts)',
  })
  updateTheme(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateThemeSchema)) dto: UpdateThemeDto,
  ) {
    return this.service.updateTheme(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminThemeResponseDto)
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  @Post('preset/:key')
  // Round 29A: schema-host form — enum + top-level example drops the
  // example in @nestjs/swagger (schema branch strips schema keys).
  @ApiParam({
    name: 'key',
    schema: { type: 'string', enum: [...THEME_PRESET_KEYS], example: 'charcoal-gold' },
  })
  @ApiOperation({
    summary: `Apply a theme preset in one click (key: ${THEME_PRESET_KEYS.join(' | ')})`,
  })
  applyPreset(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key', new ZodValidationPipe(presetKeySchema)) key: ThemePresetKey,
  ) {
    return this.service.applyPreset(key, user.id);
  }
}
