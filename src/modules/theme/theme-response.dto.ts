import { ApiProperty } from '@nestjs/swagger';
import { BODY_FONTS, HEADING_FONTS, THEME_PRESET_KEYS } from './theme.validation';

/**
 * Public theme response DTOs (round 22A) — OpenAPI documentation of
 * ThemeService.getPublicTheme() (GET /public/theme).
 * Documentation only; nothing here runs at request time.
 *
 * Colours are normalised to uppercase #RRGGBB on write and re-validated
 * on read (theme.validation.ts), so the pattern is uppercase-only.
 * Fonts and preset keys reuse the validation allowlists directly, so
 * the documented enums can never drift from what the API accepts.
 */

const HEX_PATTERN = '^#[0-9A-F]{6}$';

/** The theme value itself: seven colours + heading/body fonts. */
export class ThemeValuesDto {
  @ApiProperty({
    pattern: HEX_PATTERN,
    example: '#14100B',
    description: 'Dark brand surfaces (header, footer, primary buttons)',
  })
  primary!: string;

  @ApiProperty({
    pattern: HEX_PATTERN,
    example: '#C9A24B',
    description: 'Metallic/brand accent (rules, prices, icons)',
  })
  secondary!: string;

  @ApiProperty({
    pattern: HEX_PATTERN,
    example: '#B45A32',
    description: 'Supporting highlight (hover states, badges, links)',
  })
  accent!: string;

  @ApiProperty({ pattern: HEX_PATTERN, example: '#F5EEDD', description: 'Page background' })
  background!: string;

  @ApiProperty({
    pattern: HEX_PATTERN,
    example: '#FFF9EC',
    description: 'Cards / panels sitting on the background',
  })
  surface!: string;

  @ApiProperty({ pattern: HEX_PATTERN, example: '#211A12', description: 'Body copy' })
  text!: string;

  @ApiProperty({
    pattern: HEX_PATTERN,
    example: '#6F6152',
    description: 'Secondary copy on background/surface',
  })
  mutedText!: string;

  @ApiProperty({ enum: HEADING_FONTS, example: 'Playfair Display' })
  headingFont!: (typeof HEADING_FONTS)[number];

  @ApiProperty({ enum: BODY_FONTS, example: 'Inter' })
  bodyFont!: (typeof BODY_FONTS)[number];
}

/** The active theme plus where it came from and its change markers. */
export class ActiveThemeDto extends ThemeValuesDto {
  @ApiProperty({
    type: 'string',
    nullable: true,
    enum: THEME_PRESET_KEYS,
    example: 'charcoal-gold',
    description: 'Preset the active theme came from; null = admin custom colours',
  })
  presetKey!: (typeof THEME_PRESET_KEYS)[number] | null;

  @ApiProperty({
    type: 'integer',
    example: 3,
    description:
      'SiteSetting optimistic-concurrency version; 0 = not yet seeded ' +
      '(house default). Poll this to detect theme changes.',
  })
  version!: number;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    example: '2026-12-18T00:00:00.000Z',
    description: 'Last change; null when serving the unseeded house default',
  })
  updatedAt!: string | null;
}

/** One preset in the catalogue (theme.presets.ts). */
export class ThemePresetDto {
  @ApiProperty({ enum: THEME_PRESET_KEYS, example: 'charcoal-gold' })
  key!: (typeof THEME_PRESET_KEYS)[number];

  @ApiProperty({ example: 'Charcoal + Gold' })
  name!: string;

  @ApiProperty({ type: ThemeValuesDto })
  theme!: ThemeValuesDto;
}

/** data of GET /public/theme. */
export class PublicThemeResponseDto {
  @ApiProperty({ type: ActiveThemeDto })
  active!: ActiveThemeDto;

  @ApiProperty({
    type: [ThemePresetDto],
    description: 'Full preset catalogue an admin can apply in one click',
  })
  presets!: ThemePresetDto[];
}

/** Font allowlists the admin theme editor can pick from. */
export class AdminThemeFontsDto {
  @ApiProperty({ enum: HEADING_FONTS, isArray: true, example: [...HEADING_FONTS] })
  heading!: Array<(typeof HEADING_FONTS)[number]>;

  @ApiProperty({ enum: BODY_FONTS, isArray: true, example: [...BODY_FONTS] })
  body!: Array<(typeof BODY_FONTS)[number]>;
}

/**
 * data of GET/PUT /admin/theme and POST /admin/theme/preset/:key
 * (round 24B): the public payload plus the font allowlists.
 */
export class AdminThemeResponseDto extends PublicThemeResponseDto {
  @ApiProperty({ type: AdminThemeFontsDto })
  fonts!: AdminThemeFontsDto;
}
