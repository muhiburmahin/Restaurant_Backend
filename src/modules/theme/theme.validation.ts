/**
 * Theme validation — checks theme colours (hex codes) and font choices
 * before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-8 site-theme validation.
 *
 * A theme is seven hex colours + a heading/body font pair. Colours must
 * be full 6-digit hex (`#RRGGBB`) — 3-digit shorthand, rgb()/named
 * colours and alpha hex are rejected so the frontend can drop values
 * straight into CSS custom properties without parsing. Values are
 * normalised to uppercase `#RRGGBB` on the way in, so stored themes
 * compare equal regardless of the case the admin typed.
 *
 * Fonts are an allowlist, not free text: the web app only loads these
 * families, and a free-text font name would silently fall back (or,
 * worse, be an injection vector into a <link>/CSS context). Adding a
 * font = add it here AND load it in the web app.
 */

export const HEADING_FONTS = [
  'Playfair Display',
  'Cormorant Garamond',
  'Fraunces',
  'Lora',
  'Libre Baskerville',
  'Marcellus',
] as const;
export type HeadingFont = (typeof HEADING_FONTS)[number];

export const BODY_FONTS = [
  'Inter',
  'Jost',
  'Montserrat',
  'Work Sans',
  'Source Sans 3',
  'Karla',
] as const;
export type BodyFont = (typeof BODY_FONTS)[number];

/** Colour fields, in the order the admin UI presents them. */
export const THEME_COLOUR_FIELDS = [
  'primary',
  'secondary',
  'accent',
  'background',
  'surface',
  'text',
  'mutedText',
] as const;
export type ThemeColourField = (typeof THEME_COLOUR_FIELDS)[number];

export const HEX_COLOUR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

/** One `#RRGGBB` colour; field-named message, uppercased output. */
export function hexColourSchema(field: string) {
  return z
    .string({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a hex colour string like #C9A24B`,
    })
    .trim()
    .regex(HEX_COLOUR_PATTERN, {
      message: `${field} must be a 6-digit hex colour like #C9A24B`,
    })
    .transform((value) => value.toUpperCase());
}

const headingFontSchema = enumSchema(
  HEADING_FONTS,
  `headingFont must be one of: ${HEADING_FONTS.join(', ')}`,
);
const bodyFontSchema = enumSchema(
  BODY_FONTS,
  `bodyFont must be one of: ${BODY_FONTS.join(', ')}`,
);

/**
 * The theme value itself (also the stored SiteSetting JSON minus
 * `presetKey`). Strict: unknown keys are rejected per key.
 */
export const themeSchema = strictObject({
  primary: hexColourSchema('primary'),
  secondary: hexColourSchema('secondary'),
  accent: hexColourSchema('accent'),
  background: hexColourSchema('background'),
  surface: hexColourSchema('surface'),
  text: hexColourSchema('text'),
  mutedText: hexColourSchema('mutedText'),
  headingFont: headingFontSchema,
  bodyFont: bodyFontSchema,
});
export type SiteTheme = z.infer<typeof themeSchema>;

/**
 * PUT /admin/theme body — a full custom theme (PUT = replace, so every
 * field is required; the admin UI starts from GET /admin/theme).
 */
export const updateThemeSchema = themeSchema;
export type UpdateThemeDto = z.infer<typeof updateThemeSchema>;

/** One-click preset keys (full colour sets live in theme.presets.ts). */
export const THEME_PRESET_KEYS = [
  'charcoal-gold',
  'deep-green-gold',
  'navy-copper',
  'burgundy-cream',
  'slate-amber',
  'forest-brass',
] as const;
export type ThemePresetKey = (typeof THEME_PRESET_KEYS)[number];

/** POST /admin/theme/preset/:key param. */
/**
 * Legacy alias (round 15): the default preset shipped as
 * 'ember-classic', which leaked the demo brand into every rebranded
 * deployment's public theme payload. It is renamed 'charcoal-gold';
 * the old key is still accepted on input (stored settings, admin
 * clients) and normalised to the new key, so responses never emit it.
 */
export const LEGACY_PRESET_KEY = 'ember-classic';
export const presetKeySchema = enumSchema(
  [...THEME_PRESET_KEYS, LEGACY_PRESET_KEY] as const,
  `key must be one of: ${THEME_PRESET_KEYS.join(', ')}`,
).transform((key): ThemePresetKey =>
  key === LEGACY_PRESET_KEY ? 'charcoal-gold' : key,
);

/** Stored value: the theme plus which preset it came from (null = custom). */
export const storedThemeSchema = themeSchema.extend({
  presetKey: presetKeySchema.nullable().optional(),
});
export type StoredTheme = z.infer<typeof storedThemeSchema>;
