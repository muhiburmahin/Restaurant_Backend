import type { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort, type ListQueryDto } from '../../common/dto/list-query.dto';
import { computeOpenStatus } from './open-status';
import { restaurantTimezone } from '../../config/brand';
import {
  pickLocationPolicy,
  sanitizePolicyJson,
} from '../reservations/reservation-engine';
import {
  definedOnly,
  slugFromName,
  versionConflict,
  writeAudit,
  zonedParts,
} from './shared';
import type {
  CreateLocationDto,
  CreateSettingDto,
  SettingsListQueryDto,
  UpdateLocationDto,
  UpdateLocationSettingsDto,
  UpdateSettingDto,
  UpsertProfileDto,
  WalkInWaitDto,
} from './dto';
import {
  RestaurantConfigCollaborator,
  assertSafePublicUrl,
  assertTimezone,
  bad,
} from './restaurant-config-shared';
import { storedThemeSchema } from '../theme/theme.validation';

/**
 * Round-11: `site.theme` is a reserved key. The dedicated theme
 * endpoints are the only validated write path (hex colours + font
 * allowlist); the generic settings CRUD accepts arbitrary JSON, so
 * writing the theme through it bypassed that validation and the raw
 * value was then served in the public restaurant payload's settings
 * map — a CSS-injection path into every guest page. Generic
 * create/update/delete of the key is refused, and the public payload
 * re-validates the stored value before exposing it (defence against
 * a row poisoned before this fix).
 */
export const RESERVED_SETTING_KEYS = new Set([
  'site.theme',
  // Round-18C: these have dedicated validated config endpoints
  // (loyalty/gift-card/enquiry admin config). The generic CRUD accepted
  // arbitrary JSON for them, bypassing those validators, could flip
  // isPublic to serve the raw value in the public restaurant payload,
  // and could delete the row outright. ordering.config /
  // notifications.config have no dedicated endpoint and stay editable
  // here (their readers sanitize per field).
  'loyalty.config',
  'giftcards.config',
  'enquiries.config',
]);

function assertNotReservedSettingKey(key: string): void {
  if (RESERVED_SETTING_KEYS.has(key)) {
    throw bad(
      `Setting "${key}" is managed by its dedicated admin endpoints and cannot be changed here.`,
    );
  }
}

/**
 * Public restaurant payload, key/value settings, profile, locations and
 * per-location settings. Moved verbatim from RestaurantConfigService
 * (round-10 split).
 */
export class RestaurantConfigSettings extends RestaurantConfigCollaborator {
  // ---------------------------------------------------------------- public
  async getPublicRestaurant(now = new Date()) {
    const [profile, location] = await Promise.all([
      this.prisma.restaurantProfile.findFirst({ orderBy: { createdAt: 'asc' } }),
      this.resolveLocation(),
    ]);
    const timezone = location.timezone || profile?.timezone || restaurantTimezone();
    const local = zonedParts(now, timezone);
    const [hours, specialDates, publicSettings, settings, servicePeriods, reservationPolicy, cancellationPolicy, taxes, fees, areas] =
      await Promise.all([
        this.prisma.openingHour.findMany({
          where: { locationId: location.id },
          orderBy: { dayOfWeek: 'asc' },
        }),
        // Include yesterday: past-midnight spill follows yesterday's
        // special date. The returned list is filtered to upcoming below.
        this.prisma.specialDate.findMany({
          where: {
            locationId: location.id,
            date: {
              gte: new Date(new Date(`${local.date}T00:00:00.000Z`).getTime() - 86_400_000),
            },
          },
          orderBy: { date: 'asc' },
          take: 31,
        }),
        this.prisma.siteSetting.findMany({
          where: { isPublic: true },
          orderBy: [{ group: 'asc' }, { key: 'asc' }],
        }),
        this.prisma.locationSettings.findUnique({ where: { locationId: location.id } }),
        this.prisma.servicePeriod.findMany({
          where: { locationId: location.id, isActive: true },
          orderBy: [{ dayOfWeek: 'asc' }, { sortOrder: 'asc' }],
        }),
        this.prisma.reservationPolicy.findMany({
          where: { isActive: true, OR: [{ locationId: location.id }, { locationId: null }] },
          orderBy: { updatedAt: 'desc' },
        }),
        this.prisma.cancellationPolicy.findMany({
          where: { isActive: true, OR: [{ locationId: location.id }, { locationId: null }] },
          orderBy: { updatedAt: 'desc' },
        }),
        this.prisma.taxConfiguration.findMany({
          where: { isActive: true, OR: [{ locationId: location.id }, { locationId: null }] },
          orderBy: { name: 'asc' },
        }),
        this.prisma.feeConfiguration.findMany({
          where: { isActive: true, OR: [{ locationId: location.id }, { locationId: null }] },
          orderBy: { name: 'asc' },
        }),
        this.prisma.diningArea.findMany({
          where: { locationId: location.id, isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
          include: {
            tables: { where: { isActive: true }, orderBy: { label: 'asc' } },
          },
        }),
      ]);

    const status = computeOpenStatus({ now, timezone, hours, specialDates });
    const upcomingSpecialDates = specialDates.filter(
      (d) => d.date.toISOString().slice(0, 10) >= local.date,
    );
    // Location-specific policy wins over the global row.
    const reservationPolicyRow = pickLocationPolicy(reservationPolicy, location.id);
    const cancellationPolicyRow = pickLocationPolicy(cancellationPolicy, location.id);

    return {
      profile,
      location,
      status,
      walkInWait: {
        minutes: location.walkInWaitMinutes,
        visible: location.walkInWaitVisible,
      },
      hours,
      specialDates: upcomingSpecialDates,
      servicePeriods,
      diningAreas: areas,
      policies: { reservation: reservationPolicyRow, cancellation: cancellationPolicyRow },
      taxes,
      fees,
      ordering: settings
        ? {
            currency: settings.currency,
            orderingEnabled: settings.orderingEnabled,
            orderingPaused: settings.orderingPaused,
            pickupEnabled: settings.pickupEnabled,
            deliveryEnabled: settings.deliveryEnabled,
            reservationsEnabled: settings.reservationsEnabled,
            deliveryFeeCents: settings.deliveryFeeCents,
            deliveryMinimumCents: settings.deliveryMinimumCents,
            deliveryRadiusMiles: settings.deliveryRadiusMiles,
            deliveryEtaMinutes: settings.deliveryEtaMinutes,
            freeDeliveryThresholdCents: settings.freeDeliveryThresholdCents,
            prepMinutesDefault: settings.prepMinutesDefault,
            tipOptionsPercent: settings.tipOptionsPercent,
          }
        : null,
      settings: Object.fromEntries(
        publicSettings.flatMap((s) => {
          // Round 33C: enquiries.config (estimator rates + internal SLA)
          // is never a public setting — its dedicated writer creates it
          // isPublic:false, but a row flipped public before round 18C
          // reserved the key would otherwise keep serving raw here,
          // since the dedicated update does not reset isPublic.
          if (s.key === 'enquiries.config') return [];
          if (s.key !== 'site.theme') return [[s.key, s.value] as const];
          const parsed = storedThemeSchema.safeParse(s.value);
          return parsed.success ? [[s.key, parsed.data] as const] : [];
        }),
      ),
    };
  }

  // -------------------------------------------------------------- settings
  async listSettings(query: SettingsListQueryDto) {
    const where: Prisma.SiteSettingWhereInput = {
      ...(query.group ? { group: query.group } : {}),
      ...(query.search
        ? {
            OR: [
              { key: { contains: query.search, mode: 'insensitive' as const } },
              { label: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.siteSetting.findMany({
        where,
        orderBy: parseSort(query.sort, ['key', 'group', 'label', 'createdAt', 'updatedAt'], { key: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.siteSetting.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async getSetting(key: string) {
    const setting = await this.prisma.siteSetting.findUnique({ where: { key } });
    if (!setting) throw AppError.notFound(`Setting "${key}"`);
    return setting;
  }

  async createSetting(dto: CreateSettingDto, actorId: string) {
    assertNotReservedSettingKey(dto.key);
    if (dto.value === undefined) throw bad('value is required.');
    if (dto.key === 'reservations.policy') {
      dto = { ...dto, value: sanitizePolicyJson(dto.value) };
    }
    const setting = await this.prisma.siteSetting.create({
      data: {
        key: dto.key,
        group: dto.group,
        label: dto.label,
        description: dto.description,
        value: dto.value as Prisma.InputJsonValue,
        isPublic: dto.isPublic ?? false,
        updatedById: actorId,
      },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'settings.create', entityType: 'SiteSetting',
      entityId: setting.id, after: setting,
    });
    return setting;
  }

  async updateSetting(key: string, dto: UpdateSettingDto, actorId: string) {
    assertNotReservedSettingKey(key);
    if (key === 'reservations.policy' && dto.value !== undefined) {
      dto = { ...dto, value: sanitizePolicyJson(dto.value) };
    }
    const before = await this.getSetting(key);
    const { version, value, ...rest } = dto;
    const data: Prisma.SiteSettingUpdateManyMutationInput = {
      ...definedOnly(rest),
      ...(value !== undefined ? { value: value as Prisma.InputJsonValue } : {}),
      updatedById: actorId,
      version: { increment: 1 },
    };
    const result = await this.prisma.siteSetting.updateMany({
      where: { key, ...(version !== undefined ? { version } : {}) },
      data,
    });
    if (result.count === 0) throw versionConflict(`Setting "${key}"`);
    const after = await this.getSetting(key);
    await writeAudit(this.prisma, {
      actorId, action: 'settings.update', entityType: 'SiteSetting',
      entityId: after.id, before, after,
    });
    return after;
  }

  async deleteSetting(key: string, actorId: string) {
    assertNotReservedSettingKey(key);
    const before = await this.getSetting(key);
    await this.prisma.siteSetting.delete({ where: { key } });
    await writeAudit(this.prisma, {
      actorId, action: 'settings.delete', entityType: 'SiteSetting',
      entityId: before.id, before,
    });
    return { deleted: true, key };
  }

  // --------------------------------------------------------------- profile
  async getProfile() {
    const profile = await this.prisma.restaurantProfile.findFirst({
      orderBy: { createdAt: 'asc' },
    });
    if (!profile) throw AppError.notFound('Restaurant profile');
    return profile;
  }

  async upsertProfile(dto: UpsertProfileDto, actorId: string) {
    assertTimezone(dto.timezone);
    assertSafePublicUrl(dto.logoUrl, 'logoUrl');
    assertSafePublicUrl(dto.heroImageUrl, 'heroImageUrl');
    assertSafePublicUrl(dto.websiteUrl, 'websiteUrl');
    if (dto.socialLinks && typeof dto.socialLinks === 'object') {
      for (const [network, link] of Object.entries(dto.socialLinks)) {
        assertSafePublicUrl(link, `socialLinks.${network}`);
      }
    }
    if (dto.seo && typeof dto.seo === 'object') {
      for (const [key, value] of Object.entries(dto.seo)) {
        if (/url|image|href/i.test(key)) assertSafePublicUrl(value, `seo.${key}`);
      }
    }
    const existing = await this.prisma.restaurantProfile.findFirst({
      orderBy: { createdAt: 'asc' },
    });
    const data = {
      ...definedOnly(dto),
      socialLinks: dto.socialLinks as Prisma.InputJsonValue | undefined,
      seo: dto.seo as Prisma.InputJsonValue | undefined,
    };
    const profile = existing
      ? await this.prisma.restaurantProfile.update({ where: { id: existing.id }, data })
      : await this.prisma.restaurantProfile.create({ data: { ...data, name: dto.name } });
    await writeAudit(this.prisma, {
      actorId, action: existing ? 'profile.update' : 'profile.create',
      entityType: 'RestaurantProfile', entityId: profile.id,
      before: existing ?? undefined, after: profile,
    });
    return profile;
  }

  // -------------------------------------------------------------- location
  async listLocations(query: ListQueryDto) {
    const where: Prisma.LocationWhereInput = {
      deletedAt: null,
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' as const } },
              { city: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.location.findMany({
        where,
        orderBy: parseSort(query.sort, ['name', 'city', 'sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.location.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createLocation(dto: CreateLocationDto, actorId: string) {
    assertTimezone(dto.timezone);
    const location = await this.prisma.location.create({
      data: { ...definedOnly(dto), slug: dto.slug ?? slugFromName(dto.name) },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'location.create', entityType: 'Location',
      entityId: location.id, after: location,
    });
    return location;
  }

  async updateLocation(id: string, dto: UpdateLocationDto, actorId: string) {
    assertTimezone(dto.timezone);
    const before = await this.resolveLocation(id);
    const location = await this.prisma.location.update({
      where: { id },
      data: definedOnly(dto),
    });
    await writeAudit(this.prisma, {
      actorId, action: 'location.update', entityType: 'Location',
      entityId: id, before, after: location,
    });
    return location;
  }

  async deleteLocation(id: string, actorId: string) {
    const before = await this.resolveLocation(id);
    const location = await this.prisma.location.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false, isFlagship: false },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'location.delete', entityType: 'Location',
      entityId: id, before, after: location,
    });
    return { deleted: true, id };
  }

  async setWalkInWait(dto: WalkInWaitDto, actorId: string) {
    const location = await this.resolveLocation(dto.locationId);
    const updated = await this.prisma.location.update({
      where: { id: location.id },
      data: {
        walkInWaitMinutes: dto.walkInWaitMinutes,
        ...(dto.walkInWaitVisible !== undefined
          ? { walkInWaitVisible: dto.walkInWaitVisible }
          : {}),
      },
    });
    await writeAudit(this.prisma, {
      actorId, action: 'location.walk_in_wait.update', entityType: 'Location',
      entityId: location.id,
      before: { walkInWaitMinutes: location.walkInWaitMinutes, walkInWaitVisible: location.walkInWaitVisible },
      after: { walkInWaitMinutes: updated.walkInWaitMinutes, walkInWaitVisible: updated.walkInWaitVisible },
    });
    return {
      locationId: updated.id,
      walkInWaitMinutes: updated.walkInWaitMinutes,
      walkInWaitVisible: updated.walkInWaitVisible,
    };
  }

  // ------------------------------------------------------- location settings
  async getLocationSettings(locationId: string) {
    await this.resolveLocation(locationId);
    const settings = await this.prisma.locationSettings.findUnique({
      where: { locationId },
    });
    if (!settings) throw AppError.notFound('Location settings');
    return settings;
  }

  async upsertLocationSettings(
    locationId: string,
    dto: UpdateLocationSettingsDto,
    actorId: string,
  ) {
    await this.resolveLocation(locationId);
    const { version, ...rest } = dto;
    const existing = await this.prisma.locationSettings.findUnique({
      where: { locationId },
    });
    let settings;
    if (!existing) {
      settings = await this.prisma.locationSettings.create({
        data: { locationId, ...definedOnly(rest) },
      });
    } else {
      const result = await this.prisma.locationSettings.updateMany({
        where: { locationId, ...(version !== undefined ? { version } : {}) },
        data: { ...definedOnly(rest), version: { increment: 1 } },
      });
      if (result.count === 0) throw versionConflict('Location settings');
      settings = await this.prisma.locationSettings.findUniqueOrThrow({
        where: { locationId },
      });
    }
    await writeAudit(this.prisma, {
      actorId, action: 'location_settings.update', entityType: 'LocationSettings',
      entityId: settings.id, before: existing ?? undefined, after: settings,
    });
    return settings;
  }

}
