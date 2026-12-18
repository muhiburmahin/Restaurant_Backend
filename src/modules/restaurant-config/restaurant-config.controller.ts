import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import {
  AdminAvailabilityDataResponseDto,
  AdminCancellationPolicyDto,
  AdminCancellationPolicyListResponseDto,
  AdminDiningAreaDto,
  AdminDiningAreaListResponseDto,
  AdminFeeConfigurationDto,
  AdminFeeConfigurationListResponseDto,
  AdminLocationDto,
  AdminLocationListResponseDto,
  AdminLocationSettingsDto,
  AdminOpeningHoursResponseDto,
  AdminReservationPolicyDto,
  AdminReservationPolicyListResponseDto,
  AdminRestaurantProfileDto,
  AdminRestaurantTableDto,
  AdminRestaurantTableListResponseDto,
  AdminServicePeriodDto,
  AdminServicePeriodListResponseDto,
  AdminSiteSettingDeletedResponseDto,
  AdminSiteSettingDto,
  AdminSiteSettingListResponseDto,
  AdminSpecialDateDto,
  AdminSpecialDateListResponseDto,
  AdminTableCombinationDetailDto,
  AdminTableCombinationListResponseDto,
  AdminTaxConfigurationDto,
  AdminTaxConfigurationListResponseDto,
  AdminWalkInWaitResponseDto,
  RestaurantConfigDeletedResponseDto,
} from './dto/admin-response.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { InvalidatePublicCache, PublicCache } from '../../common/cache/public-cache.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { RestaurantConfigService } from './restaurant-config.service';
import {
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
  PublicRestaurantResponseDto,
  ReservationPolicyDto,
  SettingsListQueryDto,
  TablesListQueryDto,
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
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  availabilityDataQuerySchema,
  cancellationPolicySchema,
  createDiningAreaSchema,
  createFeeSchema,
  createLocationSchema,
  createServicePeriodSchema,
  createSettingSchema,
  createSpecialDateSchema,
  createTableCombinationSchema,
  createTableSchema,
  createTaxSchema,
  locationScopedQuerySchema,
  plainListQuerySchema,
  reservationPolicySchema,
  settingsListQuerySchema,
  tablesListQuerySchema,
  updateDiningAreaSchema,
  updateFeeSchema,
  updateLocationSchema,
  updateLocationSettingsSchema,
  updateServicePeriodSchema,
  updateSettingSchema,
  updateSpecialDateSchema,
  updateTableCombinationSchema,
  updateTableSchema,
  updateTaxSchema,
  upsertHoursSchema,
  upsertProfileSchema,
  walkInWaitSchema,
} from './restaurant-config.validation';

@ApiTags('public-restaurant')
@ApiErrorEnvelopeResponses()
// Round-31C: this was the heaviest uncached public payload (profile
// + location + 10 parallel config queries on every anonymous hit).
// Cached 30s max like the menu: the payload carries live open/closed
// status and walk-in wait, so staleness stays tightly bounded, and
// every admin write below (plus theme writes, whose site.theme row
// rides in the settings map) invalidates it immediately.
@Controller('public/restaurant')
export class PublicRestaurantController {
  constructor(private readonly service: RestaurantConfigService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicRestaurantResponseDto)
  @PublicCache({ namespace: 'restaurant', maxTtlSeconds: 30 })
  @Get()
  @ApiOperation({
    summary:
      'Restaurant profile, flagship location, hours, special dates, live open/closed + kitchen status (America/New_York), walk-in wait, areas, policies, tax/fees, public settings, payments config (stripePublishableKey: string|null for Stripe.js, paymentsEnabled, paymentsStub)',
  })
  getRestaurant() {
    return this.service.getPublicRestaurant();
  }
}

/**
 * Admin restaurant configuration. Reads need settings.read, writes
 * settings.manage (OWNER/ADMIN in the seeded role matrix).
 */
@ApiTags('admin-restaurant-config')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
// Any config write can change the public restaurant payload
// (profile/settings/hours/policies/tax/fees/areas/walk-in wait);
// location timezone/active changes also change public-menu
// availability, so bust 'menu' too (round-31C gap: neither was
// invalidated before — restaurant was uncached, menu went stale
// for its TTL after a timezone edit).
@InvalidatePublicCache('restaurant', 'menu')
@Controller('admin/restaurant-config')
export class AdminRestaurantConfigController {
  constructor(private readonly service: RestaurantConfigService) {}

  // -------------------------------------------------------------- settings
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminSiteSettingListResponseDto)
  @Get('settings')
  @ApiOperation({ summary: 'List site settings (paginated, group filter, search)' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'reservations' })
  listSettings(@Query(new ZodValidationPipe(settingsListQuerySchema)) query: SettingsListQueryDto) {
    return this.service.listSettings(query);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminSiteSettingDto)
  @Get('settings/:key')
  @ApiOperation({ summary: 'Get one site setting by key' })
  @ApiParam({ name: 'key', example: 'site.identity' })
  getSetting(@Param('key', new ZodValidationPipe(idParamSchema)) key: string) {
    return this.service.getSetting(key);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminSiteSettingDto)
  @Post('settings')
  @ApiOperation({ summary: 'Create a site setting' })
  createSetting(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createSettingSchema)) dto: CreateSettingDto,
  ) {
    return this.service.createSetting(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminSiteSettingDto)
  @Patch('settings/:key')
  @ApiOperation({ summary: 'Update a site setting (optional version check)' })
  @ApiParam({ name: 'key', example: 'site.identity' })
  updateSetting(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key', new ZodValidationPipe(idParamSchema)) key: string,
    @Body(new ZodValidationPipe(updateSettingSchema)) dto: UpdateSettingDto,
  ) {
    return this.service.updateSetting(key, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminSiteSettingDeletedResponseDto)
  @Delete('settings/:key')
  @ApiOperation({ summary: 'Delete a site setting' })
  @ApiParam({ name: 'key', example: 'site.identity' })
  deleteSetting(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key', new ZodValidationPipe(idParamSchema)) key: string,
  ) {
    return this.service.deleteSetting(key, user.id);
  }

  // --------------------------------------------------------------- profile
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminRestaurantProfileDto)
  @Get('profile')
  @ApiOperation({ summary: 'Restaurant profile (singleton)' })
  getProfile() {
    return this.service.getProfile();
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminRestaurantProfileDto)
  @Put('profile')
  @ApiOperation({ summary: 'Create or update the restaurant profile' })
  upsertProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertProfileSchema)) dto: UpsertProfileDto,
  ) {
    return this.service.upsertProfile(dto, user.id);
  }

  // -------------------------------------------------------------- location
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminLocationListResponseDto)
  @Get('locations')
  @ApiOperation({ summary: 'List locations' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'flagship' })
  listLocations(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listLocations(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminLocationDto)
  @Post('locations')
  @ApiOperation({ summary: 'Create a location' })
  createLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createLocationSchema)) dto: CreateLocationDto,
  ) {
    return this.service.createLocation(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminLocationDto)
  @Patch('locations/:id')
  @ApiOperation({ summary: 'Update a location' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateLocationSchema)) dto: UpdateLocationDto,
  ) {
    return this.service.updateLocation(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('locations/:id')
  @ApiOperation({ summary: 'Soft-delete a location' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteLocation(id, user.id);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminLocationSettingsDto)
  @Get('locations/:id/settings')
  @ApiOperation({ summary: 'Typed per-location operating settings' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getLocationSettings(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.getLocationSettings(id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminLocationSettingsDto)
  @Put('locations/:id/settings')
  @ApiOperation({ summary: 'Create or update location settings (optional version check)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  upsertLocationSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateLocationSettingsSchema)) dto: UpdateLocationSettingsDto,
  ) {
    return this.service.upsertLocationSettings(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminWalkInWaitResponseDto)
  @Patch('walk-in-wait')
  @ApiOperation({ summary: 'Set the live walk-in wait shown to guests' })
  setWalkInWait(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(walkInWaitSchema)) dto: WalkInWaitDto,
  ) {
    return this.service.setWalkInWait(dto, user.id);
  }

  // ------------------------------------------------------------------ hours
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminOpeningHoursResponseDto)
  @Get('hours')
  @ApiOperation({ summary: 'Weekly opening hours (venue + kitchen) for a location' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'monday' })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  listHours(
    @Query(new ZodValidationPipe(locationScopedQuerySchema)) query: LocationScopedQueryDto,
  ) {
    return this.service.listHours(query);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminOpeningHoursResponseDto)
  @Put('hours')
  @ApiOperation({ summary: 'Upsert opening hours for one or more days' })
  upsertHours(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertHoursSchema)) dto: UpsertHoursDto,
  ) {
    return this.service.upsertHours(dto, user.id);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminSpecialDateListResponseDto)
  @Get('special-dates')
  @ApiOperation({ summary: 'List holiday / special dates' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'holiday' })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  listSpecialDates(
    @Query(new ZodValidationPipe(locationScopedQuerySchema)) query: LocationScopedQueryDto,
  ) {
    return this.service.listSpecialDates(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminSpecialDateDto)
  @Post('special-dates')
  @ApiOperation({ summary: 'Create a special date override' })
  createSpecialDate(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createSpecialDateSchema)) dto: CreateSpecialDateDto,
  ) {
    return this.service.createSpecialDate(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminSpecialDateDto)
  @Patch('special-dates/:id')
  @ApiOperation({ summary: 'Update a special date' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateSpecialDate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateSpecialDateSchema)) dto: UpdateSpecialDateDto,
  ) {
    return this.service.updateSpecialDate(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('special-dates/:id')
  @ApiOperation({ summary: 'Delete a special date' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteSpecialDate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteSpecialDate(id, user.id);
  }

  // ----------------------------------------------------------- service periods
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminServicePeriodListResponseDto)
  @Get('service-periods')
  @ApiOperation({ summary: 'List bookable service periods' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'dinner' })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  listServicePeriods(
    @Query(new ZodValidationPipe(locationScopedQuerySchema)) query: LocationScopedQueryDto,
  ) {
    return this.service.listServicePeriods(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminServicePeriodDto)
  @Post('service-periods')
  @ApiOperation({ summary: 'Create a service period' })
  createServicePeriod(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createServicePeriodSchema)) dto: CreateServicePeriodDto,
  ) {
    return this.service.createServicePeriod(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminServicePeriodDto)
  @Patch('service-periods/:id')
  @ApiOperation({ summary: 'Update a service period' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateServicePeriod(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateServicePeriodSchema)) dto: UpdateServicePeriodDto,
  ) {
    return this.service.updateServicePeriod(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('service-periods/:id')
  @ApiOperation({ summary: 'Delete a service period' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteServicePeriod(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteServicePeriod(id, user.id);
  }

  // ----------------------------------------------------------------- policies
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminReservationPolicyListResponseDto)
  @Get('reservation-policies')
  @ApiOperation({ summary: 'List reservation policies' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'deposit' })
  listReservationPolicies(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listReservationPolicies(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminReservationPolicyDto)
  @Post('reservation-policies')
  @ApiOperation({ summary: 'Create a reservation policy' })
  createReservationPolicy(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reservationPolicySchema)) dto: ReservationPolicyDto,
  ) {
    return this.service.createReservationPolicy(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminReservationPolicyDto)
  @Patch('reservation-policies/:id')
  @ApiOperation({ summary: 'Update a reservation policy' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateReservationPolicy(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(reservationPolicySchema)) dto: ReservationPolicyDto,
  ) {
    return this.service.updateReservationPolicy(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('reservation-policies/:id')
  @ApiOperation({ summary: 'Delete a reservation policy' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteReservationPolicy(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteReservationPolicy(id, user.id);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminCancellationPolicyListResponseDto)
  @Get('cancellation-policies')
  @ApiOperation({ summary: 'List cancellation policies' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'cancellation' })
  listCancellationPolicies(
    @Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto,
  ) {
    return this.service.listCancellationPolicies(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminCancellationPolicyDto)
  @Post('cancellation-policies')
  @ApiOperation({ summary: 'Create a cancellation policy' })
  createCancellationPolicy(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(cancellationPolicySchema)) dto: CancellationPolicyDto,
  ) {
    return this.service.createCancellationPolicy(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminCancellationPolicyDto)
  @Patch('cancellation-policies/:id')
  @ApiOperation({ summary: 'Update a cancellation policy' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateCancellationPolicy(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(cancellationPolicySchema)) dto: CancellationPolicyDto,
  ) {
    return this.service.updateCancellationPolicy(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('cancellation-policies/:id')
  @ApiOperation({ summary: 'Delete a cancellation policy' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteCancellationPolicy(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteCancellationPolicy(id, user.id);
  }

  // ------------------------------------------------------------------ tax/fees
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminTaxConfigurationListResponseDto)
  @Get('tax')
  @ApiOperation({ summary: 'List tax configurations' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'vat' })
  listTaxes(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listTaxes(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminTaxConfigurationDto)
  @Post('tax')
  @ApiOperation({ summary: 'Create a tax configuration' })
  createTax(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createTaxSchema)) dto: CreateTaxDto,
  ) {
    return this.service.createTax(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminTaxConfigurationDto)
  @Patch('tax/:id')
  @ApiOperation({ summary: 'Update a tax configuration' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateTax(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateTaxSchema)) dto: UpdateTaxDto,
  ) {
    return this.service.updateTax(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('tax/:id')
  @ApiOperation({ summary: 'Delete a tax configuration' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteTax(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteTax(id, user.id);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminFeeConfigurationListResponseDto)
  @Get('fees')
  @ApiOperation({ summary: 'List fee configurations' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'service' })
  listFees(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listFees(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminFeeConfigurationDto)
  @Post('fees')
  @ApiOperation({ summary: 'Create a fee configuration' })
  createFee(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createFeeSchema)) dto: CreateFeeDto,
  ) {
    return this.service.createFee(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminFeeConfigurationDto)
  @Patch('fees/:id')
  @ApiOperation({ summary: 'Update a fee configuration' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateFee(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateFeeSchema)) dto: UpdateFeeDto,
  ) {
    return this.service.updateFee(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('fees/:id')
  @ApiOperation({ summary: 'Delete a fee configuration' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteFee(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteFee(id, user.id);
  }

  // ------------------------------------------------------------- areas/tables
  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminDiningAreaListResponseDto)
  @Get('dining-areas')
  @ApiOperation({ summary: 'List dining areas' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'dining' })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  listDiningAreas(
    @Query(new ZodValidationPipe(locationScopedQuerySchema)) query: LocationScopedQueryDto,
  ) {
    return this.service.listDiningAreas(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminDiningAreaDto)
  @Post('dining-areas')
  @ApiOperation({ summary: 'Create a dining area' })
  createDiningArea(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createDiningAreaSchema)) dto: CreateDiningAreaDto,
  ) {
    return this.service.createDiningArea(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminDiningAreaDto)
  @Patch('dining-areas/:id')
  @ApiOperation({ summary: 'Update a dining area' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateDiningArea(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateDiningAreaSchema)) dto: UpdateDiningAreaDto,
  ) {
    return this.service.updateDiningArea(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('dining-areas/:id')
  @ApiOperation({ summary: 'Soft-delete a dining area' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteDiningArea(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteDiningArea(id, user.id);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminRestaurantTableListResponseDto)
  @Get('tables')
  @ApiOperation({ summary: 'List tables (optional areaId filter)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'window' })
  @ApiQuery({ name: 'areaId', required: false, example: 'clx1a2b3c0004abcd1234efgh' })
  listTables(@Query(new ZodValidationPipe(tablesListQuerySchema)) query: TablesListQueryDto) {
    return this.service.listTables(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminRestaurantTableDto)
  @Post('tables')
  @ApiOperation({ summary: 'Create a table' })
  createTable(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createTableSchema)) dto: CreateTableDto,
  ) {
    return this.service.createTable(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminRestaurantTableDto)
  @Patch('tables/:id')
  @ApiOperation({ summary: 'Update a table' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateTable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateTableSchema)) dto: UpdateTableDto,
  ) {
    return this.service.updateTable(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('tables/:id')
  @ApiOperation({
    summary: 'Delete a table (409 if it has reservation history; deactivate instead)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteTable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteTable(id, user.id);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminTableCombinationListResponseDto)
  @Get('table-combinations')
  @ApiOperation({ summary: 'List combinable-table sets' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'banquet' })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  listTableCombinations(
    @Query(new ZodValidationPipe(locationScopedQuerySchema)) query: LocationScopedQueryDto,
  ) {
    return this.service.listTableCombinations(query);
  }

  @RequirePermissions('settings.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminTableCombinationDetailDto)
  @Post('table-combinations')
  @ApiOperation({ summary: 'Create a table combination' })
  createTableCombination(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createTableCombinationSchema)) dto: CreateTableCombinationDto,
  ) {
    return this.service.createTableCombination(dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(AdminTableCombinationDetailDto)
  @Patch('table-combinations/:id')
  @ApiOperation({ summary: 'Update a table combination (tableIds replaces members)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateTableCombination(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateTableCombinationSchema)) dto: UpdateTableCombinationDto,
  ) {
    return this.service.updateTableCombination(id, dto, user.id);
  }

  @RequirePermissions('settings.manage')
  @ApiOkTypedEnvelopeResponse(RestaurantConfigDeletedResponseDto)
  @Delete('table-combinations/:id')
  @ApiOperation({ summary: 'Delete a table combination' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteTableCombination(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteTableCombination(id, user.id);
  }

  @RequirePermissions('settings.read')
  @ApiOkTypedEnvelopeResponse(AdminAvailabilityDataResponseDto)
  @Get('availability-data')
  @ApiOperation({
    summary:
      'Static availability fit data: areas, fitting tables, combinations, service periods, policy',
  })
  @ApiQuery({ name: 'locationId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  availabilityData(
    @Query(new ZodValidationPipe(availabilityDataQuerySchema)) query: AvailabilityDataQueryDto,
  ) {
    return this.service.availabilityData(query);
  }
}
