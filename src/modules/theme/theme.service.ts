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
    const committed = this.toActive(row);
    if (committed.version >= this.cachedVersion()) {
      this.cache = committed;
    }
  }
}
