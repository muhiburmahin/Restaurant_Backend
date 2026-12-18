import type { SiteTheme, ThemePresetKey } from './theme.validation';

/**
 * Round-8 theme presets — one-click full colour sets an admin can apply
 * from Settings, plus the Ember & Oak default.
 *
 * Field roles (how the design uses them):
 *  - primary:    dark brand surfaces (header, footer, primary buttons)
 *  - secondary:  the metallic/brand accent (gold rules, prices, icons)
 *  - accent:     supporting highlight (hover states, badges, links)
 *  - background: page background
 *  - surface:    cards / panels sitting on the background
 *  - text:       body copy on background/surface
 *  - mutedText:  secondary copy on background/surface
 *
 * Every preset keeps dark text on a light background/surface and a dark
 * primary (cream/white copy sits on it in the design), so swapping
 * presets never breaks contrast in the existing layout.
 */

export interface ThemePreset {
  key: ThemePresetKey;
  name: string;
  theme: SiteTheme;
}

/** House default theme: charcoal / gold / cream, Playfair + Inter. */
export const DEFAULT_THEME: SiteTheme = {
  primary: '#14100B',
  secondary: '#C9A24B',
  accent: '#B45A32',
  background: '#F5EEDD',
  surface: '#FFF9EC',
  text: '#211A12',
  mutedText: '#6F6152',
  headingFont: 'Playfair Display',
  bodyFont: 'Inter',
};

export const DEFAULT_PRESET_KEY: ThemePresetKey = 'charcoal-gold';

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    key: 'charcoal-gold',
    name: 'Charcoal + Gold',
    theme: DEFAULT_THEME,
  },
  {
    key: 'deep-green-gold',
    name: 'Deep Green + Gold',
    theme: {
      primary: '#0E2A22',
      secondary: '#C9A24B',
      accent: '#1F5C46',
      background: '#F3EFE3',
      surface: '#FCFAF2',
      text: '#16241E',
      mutedText: '#5C6B62',
      headingFont: 'Cormorant Garamond',
      bodyFont: 'Inter',
    },
  },
  {
    key: 'navy-copper',
    name: 'Navy + Copper',
    theme: {
      primary: '#0E1E33',
      secondary: '#C47B4A',
      accent: '#31517A',
      background: '#F2EFE9',
      surface: '#FBFAF7',
      text: '#1A2433',
      mutedText: '#5F6B7A',
      headingFont: 'Marcellus',
      bodyFont: 'Jost',
    },
  },
  {
    key: 'burgundy-cream',
    name: 'Burgundy + Cream',
    theme: {
      primary: '#471622',
      secondary: '#C8A15A',
      accent: '#8A2D3B',
      background: '#F7EFE0',
      surface: '#FDF8EE',
      text: '#2B171B',
      mutedText: '#75605F',
      headingFont: 'Libre Baskerville',
      bodyFont: 'Work Sans',
    },
  },
  {
    key: 'slate-amber',
    name: 'Slate + Amber',
    theme: {
      primary: '#232B33',
      secondary: '#D99A2B',
      accent: '#5B7183',
      background: '#F4F1EA',
      surface: '#FCFBF8',
      text: '#20262C',
      mutedText: '#66707A',
      headingFont: 'Lora',
      bodyFont: 'Montserrat',
    },
  },
  {
    key: 'forest-brass',
    name: 'Forest + Brass',
    theme: {
      primary: '#1C2E1F',
      secondary: '#B08D3E',
      accent: '#4A6741',
      background: '#F1EFE4',
      surface: '#FAF8EF',
      text: '#1E2A1F',
      mutedText: '#5F6B5C',
      headingFont: 'Fraunces',
      bodyFont: 'Source Sans 3',
    },
  },
];

export function findPreset(key: ThemePresetKey): ThemePreset {
  // presetKeySchema guarantees the key exists; the fallback only keeps
  // this total for direct (non-HTTP) callers.
  return (
    THEME_PRESETS.find((p) => p.key === key) ?? {
      key: DEFAULT_PRESET_KEY,
      name: 'Charcoal + Gold',
      theme: DEFAULT_THEME,
    }
  );
}
