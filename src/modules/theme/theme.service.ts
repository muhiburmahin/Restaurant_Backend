/**
 * Theme service — the website colours and fonts: guests read the active
 * theme, admins change it or apply a preset.
 */
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { writeAudit } from '../audit-logs/shared.util';
import {
  DEFAULT_PRESET_KEY,
  DEFAULT_THEME,
  THEME_PRESETS,
  findPreset,
  type ThemePreset,
} from './theme.presets';
import {
  BODY_FONTS,
  HEADING_FONTS,
  storedThemeSchema,
  type SiteTheme,
  type ThemePresetKey,
  type UpdateThemeDto,
} from './theme.validation';

/** SiteSetting row holding the active theme (seeded, isPublic). */
export const THEME_SETTING_KEY = 'site.theme';

export interface ActiveTheme extends SiteTheme {
  /** Preset the active theme came from; null = admin custom colours. */
  presetKey: ThemePresetKey | null;
  /** SiteSetting optimistic-concurrency version (0 = not yet seeded). */
  version: number;
  /** ISO timestamp of the last change; null when serving the default. */
  updatedAt: string | null;
}

export interface ThemePayload {
  active: ActiveTheme;
  presets: readonly ThemePreset[];
}

export interface AdminThemePayload extends ThemePayload {
  fonts: {
    heading: readonly string[];
    body: readonly string[];
  };
}

/**
 * Round-8 admin-changeable site theme.
 *
 * Storage: one SiteSetting row (`site.theme`, group `site`, isPublic)
 * whose JSON value is the theme + `presetKey`, so the theme also shows
 * up in the generic settings list / public restaurant payload. The
 * dedicated endpoints here are the only *validated* write path — a
 * hand-edited or corrupted stored value is merged over the default and
 * re-validated on read, falling back to the house default rather than
 * serving broken CSS values to guests.
 *
 * Cache: the active theme is cached in memory after first read; every
 * write replaces the cache with the just-committed row, so
 * GET /public/theme reflects a change immediately (the controller also
 * sends `Cache-Control: no-cache`, and `version`/`updatedAt` let the
 * frontend detect changes). Single-instance cache — a multi-instance
 * deployment would need the no-cache header (already sent) or a shared
 * cache; noted rather than hidden.
 */
@Injectable()
export class ThemeService {
  private cache: ActiveTheme | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async getPublicTheme(): Promise<ThemePayload> {
    return { active: await this.getActive(), presets: THEME_PRESETS };
  }

  async getAdminTheme(): Promise<AdminThemePayload> {
    return {
      active: await this.getActive(),
      presets: THEME_PRESETS,
      fonts: { heading: HEADING_FONTS, body: BODY_FONTS },
    };
  }

  /** PUT /admin/theme — full custom theme; clears the preset marker. */
  async updateTheme(
    dto: UpdateThemeDto,
    actorId: string,
  ): Promise<AdminThemePayload> {
    await this.persist(dto, null, actorId, 'theme.update');
    return this.getAdminTheme();
  }

  /** POST /admin/theme/preset/:key — one-click preset apply. */
  async applyPreset(
    key: ThemePresetKey,
    actorId: string,
  ): Promise<AdminThemePayload> {
    const preset = findPreset(key);
    await this.persist({ ...preset.theme }, preset.key, actorId, 'theme.preset_apply');
    return this.getAdminTheme();
  }

  /** Test/ops hook: drop the in-memory cache (next read hits the DB). */
  invalidateCache(): void {
    this.cache = null;
  }

  private async getActive(): Promise<ActiveTheme> {
    if (this.cache) return this.cache;
    const row = await this.prisma.siteSetting.findUnique({
      where: { key: THEME_SETTING_KEY },
    });
    const loaded = row ? this.toActive(row) : this.defaultActive();
    // Round-18C: a slow read that started before a concurrent persist
    // must not overwrite the newer cached theme with its stale row
    // (the cache has no TTL, so the stale theme stuck until restart).
    if (loaded.version >= this.cachedVersion()) {
      this.cache = loaded;
    }
    return this.cache as ActiveTheme;
  }

  private cachedVersion(): number {
    return this.cache?.version ?? -1;
  }

  private defaultActive(): ActiveTheme {
    return {
      ...DEFAULT_THEME,
      presetKey: DEFAULT_PRESET_KEY,
      version: 0,
      updatedAt: null,
    };
  }

  private toActive(row: {
    value: unknown;
    version: number;
    updatedAt: Date;
  }): ActiveTheme {
    const stored =
      row.value && typeof row.value === 'object' && !Array.isArray(row.value)
        ? (row.value as Record<string, unknown>)
        : {};
    // Merge over the default so a partial/legacy value still renders,
    // then validate the whole: any invalid field (bad hex, font off the
    // allowlist) falls back to the full default instead of leaking to
    // the public site.
    const parsed = storedThemeSchema.safeParse({ ...DEFAULT_THEME, ...stored });
    if (!parsed.success) {
      return {
        ...this.defaultActive(),
        version: row.version,
        updatedAt: row.updatedAt.toISOString(),
      };
    }
    const { presetKey, ...theme } = parsed.data;
    return {
      ...theme,
      presetKey: presetKey ?? null,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async persist(
    theme: SiteTheme,
    presetKey: ThemePresetKey | null,
    actorId: string,
    action: 'theme.update' | 'theme.preset_apply',
  ): Promise<void> {
    const before = await this.getActive();
    const value = { ...theme, presetKey };
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.siteSetting.upsert({
        where: { key: THEME_SETTING_KEY },
        update: {
          value: value as Prisma.InputJsonValue,
          isPublic: true,
          updatedById: actorId,
          version: { increment: 1 },
        },
        create: {
          key: THEME_SETTING_KEY,
          group: 'site',
          label: 'Site theme',
          description:
            'Active site theme colours and fonts (Admin > Settings > Theme).',
          value: value as Prisma.InputJsonValue,
          isPublic: true,
          updatedById: actorId,
        },
      });
      await writeAudit(tx, {
        actorId,
        action,
        entityType: 'SiteSetting',
        entityId: saved.id,
        before,
        after: { ...value, version: saved.version },
      });
      return saved;
    });
    // Cache bust: replace with the committed row so the very next
    // public read serves the new theme, no restart/TTL wait. Version
    // guard: concurrent persists completing out of order must not
    // leave the older theme cached.
    const committed = this.toActive(row);
    if (committed.version >= this.cachedVersion()) {
      this.cache = committed;
    }
  }
}
