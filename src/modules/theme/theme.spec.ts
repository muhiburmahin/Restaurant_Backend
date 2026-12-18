import { Reflector } from '@nestjs/core';
import { AppError } from '../../common/errors/app-error';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { AdminThemeController, PublicThemeController } from './theme.controller';
import { DEFAULT_THEME, THEME_PRESETS } from './theme.presets';
import { ThemeService } from './theme.service';
import {
  presetKeySchema,
  themeSchema,
  updateThemeSchema,
  type UpdateThemeDto,
} from './theme.validation';

/** In-memory SiteSetting + AuditLog stand-in for PrismaService. */
function makePrisma() {
  let row: Record<string, unknown> | null = null;
  const audits: Array<Record<string, unknown>> = [];
  interface MockPrisma {
    siteSetting: { findUnique: jest.Mock; upsert: jest.Mock };
    auditLog: { create: jest.Mock };
    $transaction: jest.Mock;
  }
  const prisma: MockPrisma = {
    siteSetting: {
      findUnique: jest.fn(async () => row),
      upsert: jest.fn(async ({ update, create }: never) => {
        const u = update as Record<string, unknown>;
        const c = create as Record<string, unknown>;
        if (row) {
          const inc = (u.version as { increment?: number } | undefined)?.increment ?? 0;
          row = {
            ...row,
            ...u,
            version: (row.version as number) + inc,
            updatedAt: new Date(),
          };
        } else {
          row = {
            id: 'setting-theme',
            version: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...c,
          };
        }
        return row;
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: never) => {
        audits.push(data as Record<string, unknown>);
        return data;
      }),
    },
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(prisma),
    ),
  };
  return {
    prisma,
    audits,
    setRow: (value: unknown) => {
      row = {
        id: 'setting-theme',
        key: 'site.theme',
        value,
        version: 3,
        updatedAt: new Date('2026-12-18T00:00:00.000Z'),
      };
    },
    getRow: () => row,
  };
}

const CUSTOM: UpdateThemeDto = {
  primary: '#101820',
  secondary: '#F2AA4C',
  accent: '#33658A',
  background: '#FAF6EF',
  surface: '#FFFFFF',
  text: '#1B1B1B',
  mutedText: '#5A5A5A',
  headingFont: 'Fraunces',
  bodyFont: 'Karla',
};

describe('theme presets & default', () => {
  it('default is Ember & Oak charcoal / gold / cream, Playfair + Inter', () => {
    expect(DEFAULT_THEME.primary).toBe('#14100B');
    expect(DEFAULT_THEME.secondary).toBe('#C9A24B');
    expect(DEFAULT_THEME.background).toBe('#F5EEDD');
    expect(DEFAULT_THEME.headingFont).toBe('Playfair Display');
    expect(DEFAULT_THEME.bodyFont).toBe('Inter');
  });

  it('ships the six named presets, each a complete valid theme', () => {
    expect(THEME_PRESETS.map((p) => p.name)).toEqual([
      'Charcoal + Gold',
      'Deep Green + Gold',
      'Navy + Copper',
      'Burgundy + Cream',
      'Slate + Amber',
      'Forest + Brass',
    ]);
    expect(new Set(THEME_PRESETS.map((p) => p.key)).size).toBe(6);
    for (const preset of THEME_PRESETS) {
      expect(themeSchema.safeParse(preset.theme).success).toBe(true);
    }
    expect(THEME_PRESETS[0]?.theme).toEqual(DEFAULT_THEME);
  });
});

describe('theme validation (theme.validation.ts)', () => {
  const pipe = new ZodValidationPipe(updateThemeSchema);
  const bodyMeta = { type: 'body', metatype: Object, data: undefined } as never;

  it('accepts a full theme and uppercases hex colours', () => {
    const parsed = pipe.transform(
      { ...CUSTOM, primary: ' #101820 ', secondary: '#f2aa4c' },
      bodyMeta,
    ) as UpdateThemeDto;
    expect(parsed.primary).toBe('#101820');
    expect(parsed.secondary).toBe('#F2AA4C');
  });

  it('invalid hex is a 400 with a field-level error', () => {
    for (const bad of ['red', '#12345', '#1234567', '101820', '#GGGGGG', 'rgb(1,2,3)']) {
      try {
        pipe.transform({ ...CUSTOM, primary: bad }, bodyMeta);
        throw new Error(`expected throw for ${bad}`);
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.getStatus()).toBe(400);
        expect(appErr.code).toBe('VALIDATION_ERROR');
        const details = appErr.details as Array<{ field: string; messages: string[] }>;
        expect(details).toEqual([
          {
            field: 'primary',
            messages: ['primary must be a 6-digit hex colour like #C9A24B'],
          },
        ]);
      }
    }
  });

  it('rejects fonts off the allowlist, missing fields and unknown keys', () => {
    const fieldsOf = (input: unknown): string[] => {
      try {
        pipe.transform(input, bodyMeta);
        return [];
      } catch (err) {
        return ((err as AppError).details as Array<{ field: string }>).map(
          (d) => d.field,
        );
      }
    };
    expect(fieldsOf({ ...CUSTOM, headingFont: 'Comic Sans MS' })).toContain('headingFont');
    expect(fieldsOf({ ...CUSTOM, bodyFont: 'Playfair Display' })).toContain('bodyFont');
    const { accent: _accent, ...missingAccent } = CUSTOM;
    expect(fieldsOf(missingAccent)).toContain('accent');
    expect(fieldsOf({ ...CUSTOM, glow: '#FFFFFF' })).toContain('glow');
  });

  it('unknown preset key is a 400 field error on key', () => {
    const keyPipe = new ZodValidationPipe(presetKeySchema);
    try {
      keyPipe.transform('neon-pink', { type: 'param', metatype: String, data: 'key' } as never);
      throw new Error('expected throw');
    } catch (err) {
      expect((err as AppError).getStatus()).toBe(400);
      const details = (err as AppError).details as Array<{ field: string }>;
      expect(details[0]?.field).toBe('key');
    }
    expect(
      keyPipe.transform('navy-copper', { type: 'param', metatype: String, data: 'key' } as never),
    ).toBe('navy-copper');
    // Round 15: legacy 'ember-classic' input normalises to charcoal-gold.
    expect(
      keyPipe.transform('ember-classic', { type: 'param', metatype: String, data: 'key' } as never),
    ).toBe('charcoal-gold');
  });
});

describe('ThemeService', () => {
  it('serves the charcoal-gold default + presets before seeding', async () => {
    const { prisma } = makePrisma();
    const service = new ThemeService(prisma as never);
    const payload = await service.getPublicTheme();
    expect(payload.active).toMatchObject({
      ...DEFAULT_THEME,
      presetKey: 'charcoal-gold',
      version: 0,
      updatedAt: null,
    });
    expect(payload.presets).toHaveLength(6);
  });

  it('admin custom update persists, audits, and public reflects it immediately', async () => {
    const { prisma, audits, getRow } = makePrisma();
    const service = new ThemeService(prisma as never);
    await service.getPublicTheme(); // warm the cache with the default

    const result = await service.updateTheme(CUSTOM, 'admin-1');
    expect(result.active).toMatchObject({ ...CUSTOM, presetKey: null, version: 1 });
    expect(result.active.updatedAt).not.toBeNull();
    expect(result.fonts.heading).toContain('Playfair Display');
    expect(result.fonts.body).toContain('Inter');
    expect(getRow()).toMatchObject({
      key: 'site.theme',
      group: 'site',
      isPublic: true,
      updatedById: 'admin-1',
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: 'admin-1',
      action: 'theme.update',
      entityType: 'SiteSetting',
    });

    // Cache bust: public read serves the new theme without another DB hit.
    const dbReads = prisma.siteSetting.findUnique.mock.calls.length;
    const pub = await service.getPublicTheme();
    expect(pub.active.primary).toBe(CUSTOM.primary);
    expect(pub.active.presetKey).toBeNull();
    expect(prisma.siteSetting.findUnique.mock.calls.length).toBe(dbReads);
  });

  it('preset apply swaps the full colour set and bumps the version', async () => {
    const { prisma, audits } = makePrisma();
    const service = new ThemeService(prisma as never);
    await service.updateTheme(CUSTOM, 'admin-1');

    const result = await service.applyPreset('navy-copper', 'admin-1');
    const preset = THEME_PRESETS.find((p) => p.key === 'navy-copper');
    expect(result.active).toMatchObject({
      ...preset?.theme,
      presetKey: 'navy-copper',
      version: 2,
    });
    expect(audits.map((a) => a.action)).toEqual([
      'theme.update',
      'theme.preset_apply',
    ]);

    const pub = await service.getPublicTheme();
    expect(pub.active.primary).toBe(preset?.theme.primary);
    expect(pub.active.presetKey).toBe('navy-copper');
  });

  it('a corrupted stored value falls back to the default, never leaks', async () => {
    const { prisma, setRow } = makePrisma();
    setRow({ primary: 'not-a-colour', headingFont: 'Comic Sans MS' });
    const service = new ThemeService(prisma as never);
    const pub = await service.getPublicTheme();
    expect(pub.active).toMatchObject({ ...DEFAULT_THEME, version: 3 });
  });
});

describe('theme route permissions', () => {
  const guard = new PermissionsGuard(new Reflector());
  const ctxFor = (handler: unknown, cls: unknown, permissions: string[]) =>
    ({
      getHandler: () => handler,
      getClass: () => cls,
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 'u1', permissions } }),
      }),
    }) as never;

  it('non-admin (settings.read only) gets 403 on both write routes', () => {
    for (const handler of [
      AdminThemeController.prototype.updateTheme,
      AdminThemeController.prototype.applyPreset,
    ]) {
      try {
        guard.canActivate(ctxFor(handler, AdminThemeController, ['settings.read']));
        throw new Error('expected 403');
      } catch (err) {
        expect((err as AppError).getStatus()).toBe(403);
        expect((err as AppError).code).toBe('FORBIDDEN');
      }
    }
  });

  it('settings.manage may write; settings.read may read admin theme', () => {
    expect(
      guard.canActivate(
        ctxFor(AdminThemeController.prototype.updateTheme, AdminThemeController, [
          'settings.manage',
        ]),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        ctxFor(AdminThemeController.prototype.applyPreset, AdminThemeController, [
          'settings.manage',
        ]),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        ctxFor(AdminThemeController.prototype.getTheme, AdminThemeController, [
          'settings.read',
        ]),
      ),
    ).toBe(true);
  });

  it('public theme route is public (no user needed)', () => {
    const ctx = {
      getHandler: () => PublicThemeController.prototype.getTheme,
      getClass: () => PublicThemeController,
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as never;
    expect(guard.canActivate(ctx)).toBe(true);
  });
});
