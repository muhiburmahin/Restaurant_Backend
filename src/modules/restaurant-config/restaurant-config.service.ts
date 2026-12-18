/**
 * Restaurant-config service — the front door for restaurant setup: profile,
 * locations, hours, policies, tables and settings. The detailed steps live
 * in the restaurant-config-*.ts helper files.
 */
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import { publicPaymentsConfig } from '../../config/public-payments-config';
import { PrismaService } from '../../database/prisma.service';
import type { ListQueryDto } from '../../common/dto/list-query.dto';
import type {
  AvailabilityDataQueryDto,
  CancellationPolicyDto,
  CreateDiningAreaDto,
  CreateFeeDto,
  CreateLocationDto,
  CreateServicePeriodDto,
  CreateSettingDto,
  CreateSpecialDateDto,
  CreateTableCombinationDto,
  CreateTableDto,
  CreateTaxDto,
  LocationScopedQueryDto,
  ReservationPolicyDto,
  SettingsListQueryDto,
  UpdateDiningAreaDto,
  UpdateFeeDto,
  UpdateLocationDto,
  UpdateLocationSettingsDto,
  UpdateServicePeriodDto,
  UpdateSettingDto,
  UpdateSpecialDateDto,
  UpdateTableCombinationDto,
  UpdateTableDto,
  UpdateTaxDto,
  UpsertHoursDto,
  UpsertProfileDto,
  WalkInWaitDto,
} from './dto';
import { RestaurantConfigSettings } from './restaurant-config-settings';
import { RestaurantConfigHours } from './restaurant-config-hours';
import { RestaurantConfigPolicies } from './restaurant-config-policies';
import { RestaurantConfigTables } from './restaurant-config-tables';

/**
 * Restaurant configuration facade. Public API unchanged; implementation
 * lives in the settings / hours / policies / tables collaborators
 * (round-10 split), which share location resolution via
 * restaurant-config-shared.ts.
 */
@Injectable()
export class RestaurantConfigService {
  private readonly settings: RestaurantConfigSettings;
  private readonly hours: RestaurantConfigHours;
  private readonly policies: RestaurantConfigPolicies;
  private readonly tables: RestaurantConfigTables;

  // Config is optional so unit tests can construct the service with a
  // bare Prisma stub; the app always injects it (ConfigModule is
  // global). Without it the public payload reports stub payments.
  constructor(
    prisma: PrismaService,
    @Optional() private readonly config?: ConfigService<Env, true>,
  ) {
    this.settings = new RestaurantConfigSettings(prisma);
    this.hours = new RestaurantConfigHours(prisma);
    this.policies = new RestaurantConfigPolicies(prisma);
    this.tables = new RestaurantConfigTables(prisma);
  }

  async resolveLocation(locationId?: string) {
    return this.settings.resolveLocation(locationId);
  }

  async getPublicRestaurant(now = new Date()) {
    const restaurant = await this.settings.getPublicRestaurant(now);
    // Round 21C: browser checkout needs the Stripe publishable key.
    // Only that public-safe key is exposed (never secret/webhook),
    // and only when real payments are actually configured.
    return {
      ...restaurant,
      ...publicPaymentsConfig({
        STRIPE_PUBLISHABLE_KEY: this.config?.get('STRIPE_PUBLISHABLE_KEY', {
          infer: true,
        }),
        STRIPE_SECRET_KEY: this.config?.get('STRIPE_SECRET_KEY', {
          infer: true,
        }),
      }),
    };
  }

  async listSettings(query: SettingsListQueryDto) {
    return this.settings.listSettings(query);
  }

  async getSetting(key: string) {
    return this.settings.getSetting(key);
  }

  async createSetting(dto: CreateSettingDto, actorId: string) {
    return this.settings.createSetting(dto, actorId);
  }

  async updateSetting(key: string, dto: UpdateSettingDto, actorId: string) {
    return this.settings.updateSetting(key, dto, actorId);
  }

  async deleteSetting(key: string, actorId: string) {
    return this.settings.deleteSetting(key, actorId);
  }

  async getProfile() {
    return this.settings.getProfile();
  }

  async upsertProfile(dto: UpsertProfileDto, actorId: string) {
    return this.settings.upsertProfile(dto, actorId);
  }

  async listLocations(query: ListQueryDto) {
    return this.settings.listLocations(query);
  }

  async createLocation(dto: CreateLocationDto, actorId: string) {
    return this.settings.createLocation(dto, actorId);
  }

  async updateLocation(id: string, dto: UpdateLocationDto, actorId: string) {
    return this.settings.updateLocation(id, dto, actorId);
  }

  async deleteLocation(id: string, actorId: string) {
    return this.settings.deleteLocation(id, actorId);
  }

  async setWalkInWait(dto: WalkInWaitDto, actorId: string) {
    return this.settings.setWalkInWait(dto, actorId);
  }

  async getLocationSettings(locationId: string) {
    return this.settings.getLocationSettings(locationId);
  }

  async upsertLocationSettings(
    locationId: string,
    dto: UpdateLocationSettingsDto,
    actorId: string,
  ) {
    return this.settings.upsertLocationSettings(locationId, dto, actorId);
  }

  async listHours(query: LocationScopedQueryDto) {
    return this.hours.listHours(query);
  }

  async upsertHours(dto: UpsertHoursDto, actorId: string) {
    return this.hours.upsertHours(dto, actorId);
  }

  async listSpecialDates(query: LocationScopedQueryDto) {
    return this.hours.listSpecialDates(query);
  }

  async createSpecialDate(dto: CreateSpecialDateDto, actorId: string) {
    return this.hours.createSpecialDate(dto, actorId);
  }

  async updateSpecialDate(id: string, dto: UpdateSpecialDateDto, actorId: string) {
    return this.hours.updateSpecialDate(id, dto, actorId);
  }

  async deleteSpecialDate(id: string, actorId: string) {
    return this.hours.deleteSpecialDate(id, actorId);
  }

  async listServicePeriods(query: LocationScopedQueryDto) {
    return this.hours.listServicePeriods(query);
  }

  async createServicePeriod(dto: CreateServicePeriodDto, actorId: string) {
    return this.hours.createServicePeriod(dto, actorId);
  }

  async updateServicePeriod(id: string, dto: UpdateServicePeriodDto, actorId: string) {
    return this.hours.updateServicePeriod(id, dto, actorId);
  }

  async deleteServicePeriod(id: string, actorId: string) {
    return this.hours.deleteServicePeriod(id, actorId);
  }

  async listReservationPolicies(query: ListQueryDto) {
    return this.policies.listReservationPolicies(query);
  }

  async createReservationPolicy(dto: ReservationPolicyDto, actorId: string) {
    return this.policies.createReservationPolicy(dto, actorId);
  }

  async updateReservationPolicy(id: string, dto: ReservationPolicyDto, actorId: string) {
    return this.policies.updateReservationPolicy(id, dto, actorId);
  }

  async deleteReservationPolicy(id: string, actorId: string) {
    return this.policies.deleteReservationPolicy(id, actorId);
  }

  async listCancellationPolicies(query: ListQueryDto) {
    return this.policies.listCancellationPolicies(query);
  }

  async createCancellationPolicy(dto: CancellationPolicyDto, actorId: string) {
    return this.policies.createCancellationPolicy(dto, actorId);
  }

  async updateCancellationPolicy(id: string, dto: CancellationPolicyDto, actorId: string) {
    return this.policies.updateCancellationPolicy(id, dto, actorId);
  }

  async deleteCancellationPolicy(id: string, actorId: string) {
    return this.policies.deleteCancellationPolicy(id, actorId);
  }

  async listTaxes(query: ListQueryDto) {
    return this.policies.listTaxes(query);
  }

  async createTax(dto: CreateTaxDto, actorId: string) {
    return this.policies.createTax(dto, actorId);
  }

  async updateTax(id: string, dto: UpdateTaxDto, actorId: string) {
    return this.policies.updateTax(id, dto, actorId);
  }

  async deleteTax(id: string, actorId: string) {
    return this.policies.deleteTax(id, actorId);
  }

  async listFees(query: ListQueryDto) {
    return this.policies.listFees(query);
  }

  async createFee(dto: CreateFeeDto, actorId: string) {
    return this.policies.createFee(dto, actorId);
  }

  async updateFee(id: string, dto: UpdateFeeDto, actorId: string) {
    return this.policies.updateFee(id, dto, actorId);
  }

  async deleteFee(id: string, actorId: string) {
    return this.policies.deleteFee(id, actorId);
  }

  async listDiningAreas(query: LocationScopedQueryDto) {
    return this.tables.listDiningAreas(query);
  }

  async createDiningArea(dto: CreateDiningAreaDto, actorId: string) {
    return this.tables.createDiningArea(dto, actorId);
  }

  async updateDiningArea(id: string, dto: UpdateDiningAreaDto, actorId: string) {
    return this.tables.updateDiningArea(id, dto, actorId);
  }

  async deleteDiningArea(id: string, actorId: string) {
    return this.tables.deleteDiningArea(id, actorId);
  }

  async listTables(query: ListQueryDto & { areaId?: string }) {
    return this.tables.listTables(query);
  }

  async createTable(dto: CreateTableDto, actorId: string) {
    return this.tables.createTable(dto, actorId);
  }

  async updateTable(id: string, dto: UpdateTableDto, actorId: string) {
    return this.tables.updateTable(id, dto, actorId);
  }

  async deleteTable(id: string, actorId: string) {
    return this.tables.deleteTable(id, actorId);
  }

  async listTableCombinations(query: LocationScopedQueryDto) {
    return this.tables.listTableCombinations(query);
  }

  async createTableCombination(dto: CreateTableCombinationDto, actorId: string) {
    return this.tables.createTableCombination(dto, actorId);
  }

  async updateTableCombination(id: string, dto: UpdateTableCombinationDto, actorId: string) {
    return this.tables.updateTableCombination(id, dto, actorId);
  }

  async deleteTableCombination(id: string, actorId: string) {
    return this.tables.deleteTableCombination(id, actorId);
  }

  async availabilityData(query: AvailabilityDataQueryDto) {
    return this.tables.availabilityData(query);
  }
}
