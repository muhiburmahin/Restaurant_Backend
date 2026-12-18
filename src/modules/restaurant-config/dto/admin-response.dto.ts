import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../../public-content/public-content-response.dto';
import { FEE_TYPE_VALUES } from './public-response.dto';

/**
 * Admin restaurant-config response DTOs (round 24B) — OpenAPI
 * documentation of the exact shapes returned by the
 * RestaurantConfigSettings / Hours / Policies / Tables collaborators.
 * Documentation only; nothing here runs at request time.
 *
 * Admin reads/writes return full Prisma rows (inactive and
 * soft-deleted markers, internal fee/tax fields and timestamps
 * included), unlike the public restaurant projection. Nullable means
 * the key is always present with a null value. SpecialDate.date is
 * presented as YYYY-MM-DD (presentSpecialDate), not a datetime.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TIMESTAMP_EXAMPLE = '2026-12-18T00:00:00.000Z';

/** Full SiteSetting row (value is free-form JSON; isPublic gates the public payload). */
export class AdminSiteSettingDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'site.identity' }) key!: string;
  @ApiProperty({ type: 'string', example: 'site' }) group!: string;
  @ApiProperty({ type: 'string', example: 'Restaurant identity' }) label!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({
    description: 'Free-form JSON value (object, array, string, number, boolean)',
    oneOf: [
      { type: 'object', additionalProperties: true },
      { type: 'array', items: {} },
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
    ],
  })
  value!: unknown;
  @ApiProperty({ example: true }) isPublic!: boolean;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) updatedById!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'integer', example: 1 }) version!: number;
}

/** data of GET /admin/restaurant-config/settings. */
export class AdminSiteSettingListResponseDto {
  @ApiProperty({ type: [AdminSiteSettingDto] }) items!: AdminSiteSettingDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of DELETE /admin/restaurant-config/settings/:key. */
export class AdminSiteSettingDeletedResponseDto {
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ example: 'site.identity' }) key!: string;
}

/** Full RestaurantProfile row (singleton). */
export class AdminRestaurantProfileDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Wood-fired, seasonal.' }) tagline!:
    string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Modern American' }) cuisine!:
    string | null;
  @ApiProperty({ type: 'string', nullable: true, example: '$$$' }) priceRange!: string | null;
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/image.jpg' })
  logoUrl!: string | null;
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/image.jpg' })
  heroImageUrl!: string | null;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'hello@example.com' }) email!:
    string | null;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/image.jpg' })
  websiteUrl!: string | null;
  @ApiProperty({ type: 'string', example: 'USD' }) currency!: string;
  @ApiProperty({ type: 'string', example: 'en-US' }) locale!: string;
  @ApiProperty({ type: 'string', example: 'America/New_York' }) timezone!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true, example: {} })
  socialLinks!: Record<string, unknown> | null;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true, example: {} })
  seo!: Record<string, unknown> | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full Location row, walk-in wait and soft-delete marker included. */
export class AdminLocationDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'ember-oak' }) slug!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', example: '123 Oak Street' }) addressLine1!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) addressLine2!: string | null;
  @ApiProperty({ type: 'string', example: 'New York' }) city!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'NY' }) state!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: '10001' }) postalCode!: string | null;
  @ApiProperty({ type: 'string', example: 'US' }) country!: string;
  @ApiProperty({ type: 'string', example: '+12125550123' }) phone!: string;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'hello@example.com' }) email!:
    string | null;
  @ApiProperty({ type: 'number', nullable: true, example: 40.7128 }) latitude!: number | null;
  @ApiProperty({ type: 'number', nullable: true, example: -74.006 }) longitude!: number | null;
  @ApiProperty({ type: 'string', example: 'America/New_York' }) timezone!: string;
  @ApiProperty({ example: true }) isFlagship!: boolean;
  @ApiProperty({ example: false }) isComingSoon!: boolean;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'integer', example: 20 }) walkInWaitMinutes!: number;
  @ApiProperty({ example: true }) walkInWaitVisible!: boolean;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) parkingInfo!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) transitInfo!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) accessibilityInfo!:
    string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** data of GET /admin/restaurant-config/locations. */
export class AdminLocationListResponseDto {
  @ApiProperty({ type: [AdminLocationDto] }) items!: AdminLocationDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full LocationSettings row, internal commission/card-fee fields included. */
export class AdminLocationSettingsDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ type: 'string', example: 'USD' }) currency!: string;
  @ApiProperty({ example: true }) orderingEnabled!: boolean;
  @ApiProperty({ example: false }) orderingPaused!: boolean;
  @ApiProperty({ example: true }) pickupEnabled!: boolean;
  @ApiProperty({ example: true }) deliveryEnabled!: boolean;
  @ApiProperty({ example: true }) reservationsEnabled!: boolean;
  @ApiProperty({ type: 'integer', example: 1200 }) deliveryFeeCents!: number;
  @ApiProperty({ type: 'integer', example: 1200 }) deliveryMinimumCents!: number;
  @ApiProperty({ type: 'number', nullable: true, example: 5 }) deliveryRadiusMiles!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 15 }) deliveryEtaMinutes!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 1200 }) freeDeliveryThresholdCents!:
    number | null;
  @ApiProperty({ type: 'integer', example: 0 }) prepMinutesDefault!: number;
  @ApiProperty({ type: 'array', items: { type: 'integer' }, example: [15, 18, 20] })
  tipOptionsPercent!: number[];
  @ApiProperty({ type: 'number', example: 2.5 }) commissionRatePercent!: number;
  @ApiProperty({ type: 'number', example: 2.5 }) cardFeePercent!: number;
  @ApiProperty({ type: 'integer', example: 1200 }) cardFeeFixedCents!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'integer', example: 1 }) version!: number;
}

/** data of PATCH /admin/restaurant-config/walk-in-wait. */
export class AdminWalkInWaitResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ type: 'integer', example: 20 }) walkInWaitMinutes!: number;
  @ApiProperty({ example: true }) walkInWaitVisible!: boolean;
}

/** Full OpeningHour row. */
export class AdminOpeningHourDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ type: 'integer', example: 5 }) dayOfWeek!: number;
  @ApiProperty({ example: false }) isClosed!: boolean;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '17:00' }) venueOpen!: string | null;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '23:00' }) venueClose!: string | null;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '17:00' }) kitchenOpen!: string | null;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '22:30' }) kitchenClose!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET/PUT /admin/restaurant-config/hours (not paginated; one row per configured day). */
export class AdminOpeningHoursResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ example: 'America/New_York' }) timezone!: string;
  @ApiProperty({ type: [AdminOpeningHourDto] }) items!: AdminOpeningHourDto[];
}

/** SpecialDate row with date presented as YYYY-MM-DD. */
export class AdminSpecialDateDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({
    type: 'string',
    format: 'date',
    example: '2026-12-25',
    description: 'Business date, YYYY-MM-DD',
  })
  date!: string;
  @ApiProperty({ type: 'string', example: 'Table 12' }) label!: string;
  @ApiProperty({ example: false }) isClosed!: boolean;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '17:00' }) venueOpen!: string | null;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '23:00' }) venueClose!: string | null;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '22:30' }) kitchenClose!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) note!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET /admin/restaurant-config/special-dates. */
export class AdminSpecialDateListResponseDto {
  @ApiProperty({ type: [AdminSpecialDateDto] }) items!: AdminSpecialDateDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full ServicePeriod row. */
export class AdminServicePeriodDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'integer', example: 5 }) dayOfWeek!: number;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', example: '17:00' }) startTime!: string;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', example: '23:00' }) endTime!: string;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '22:00' }) lastSeatingTime!:
    string | null;
  @ApiProperty({ type: 'integer', example: 15 }) slotIntervalMinutes!: number;
  @ApiProperty({ type: 'integer', example: 15 }) defaultDurationMinutes!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: 1 }) maxCoversPerSlot!: number | null;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET /admin/restaurant-config/service-periods. */
export class AdminServicePeriodListResponseDto {
  @ApiProperty({ type: [AdminServicePeriodDto] }) items!: AdminServicePeriodDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full ReservationPolicy row (locationId null = global default). */
export class AdminReservationPolicyDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) locationId!: string | null;
  @ApiProperty({ type: 'integer', example: 30 }) bookingWindowDays!: number;
  @ApiProperty({ type: 'integer', example: 15 }) minAdvanceMinutes!: number;
  @ApiProperty({ type: 'integer', example: 1 }) maxOnlinePartySize!: number;
  @ApiProperty({ type: 'integer', example: 1 }) minPartySize!: number;
  @ApiProperty({ type: 'integer', example: 1200 }) depositPerGuestCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) depositPartyThreshold!: number;
  @ApiProperty({ type: [String], example: [] }) depositAreaSlugs!: string[];
  @ApiProperty({ type: 'integer', example: 15 }) graceMinutes!: number;
  @ApiProperty({ type: 'integer', example: 15 }) slotIntervalMinutes!: number;
  @ApiProperty({ type: 'integer', example: 15 }) defaultDurationMinutes!: number;
  @ApiProperty({ type: 'integer', example: 15 }) waitlistHoldMinutes!: number;
  @ApiProperty({ type: 'integer', example: 15 }) waitlistExtensionMinutes!: number;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) dressCode!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) childrenPolicy!:
    string | null;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET /admin/restaurant-config/reservation-policies. */
export class AdminReservationPolicyListResponseDto {
  @ApiProperty({ type: [AdminReservationPolicyDto] }) items!: AdminReservationPolicyDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full CancellationPolicy row (locationId null = global default). */
export class AdminCancellationPolicyDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) locationId!: string | null;
  @ApiProperty({ type: 'integer', example: 24 }) freeCancelHours!: number;
  @ApiProperty({ type: 'integer', example: 1200 }) lateCancelFeeCents!: number;
  @ApiProperty({ example: false }) noShowForfeitsDeposit!: boolean;
  @ApiProperty({ type: 'integer', example: 1200 }) noShowFeeCents!: number;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) policyText!: string | null;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET /admin/restaurant-config/cancellation-policies. */
export class AdminCancellationPolicyListResponseDto {
  @ApiProperty({ type: [AdminCancellationPolicyDto] }) items!: AdminCancellationPolicyDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full TaxConfiguration row (rateMilliPercent: 8875 = 8.875%). */
export class AdminTaxConfigurationDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) locationId!: string | null;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'integer', example: 8875 }) rateMilliPercent!: number;
  @ApiProperty({ type: [String], example: ['FOOD'] }) appliesTo!: string[];
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  effectiveFrom!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  effectiveTo!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET /admin/restaurant-config/tax. */
export class AdminTaxConfigurationListResponseDto {
  @ApiProperty({ type: [AdminTaxConfigurationDto] }) items!: AdminTaxConfigurationDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full FeeConfiguration row (amountCents for FIXED, percentMilli for PERCENT). */
export class AdminFeeConfigurationDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) locationId!: string | null;
  @ApiProperty({ type: 'string', example: 'site.identity' }) key!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ enum: FEE_TYPE_VALUES, example: 'FIXED' }) type!: (typeof FEE_TYPE_VALUES)[number];
  @ApiProperty({ type: 'integer', nullable: true, example: 1200 }) amountCents!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 3000 }) percentMilli!: number | null;
  @ApiProperty({ type: [String], example: ['FOOD'] }) appliesTo!: string[];
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET /admin/restaurant-config/fees. */
export class AdminFeeConfigurationListResponseDto {
  @ApiProperty({ type: [AdminFeeConfigurationDto] }) items!: AdminFeeConfigurationDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full DiningArea row. */
export class AdminDiningAreaDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ type: 'string', example: 'ember-oak' }) slug!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'integer', example: 40 }) capacity!: number;
  @ApiProperty({ example: false }) requiresDeposit!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** Relation counts (_count). */
export class AdminDiningAreaCountDto {
  @ApiProperty({ type: 'integer', example: 3 }) tables!: number;
}

/** Dining area row plus table count (admin list). */
export class AdminDiningAreaListItemDto extends AdminDiningAreaDto {
  @ApiProperty({ type: AdminDiningAreaCountDto }) _count!: AdminDiningAreaCountDto;
}

/** data of GET /admin/restaurant-config/dining-areas. */
export class AdminDiningAreaListResponseDto {
  @ApiProperty({ type: [AdminDiningAreaListItemDto] }) items!: AdminDiningAreaListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full RestaurantTable row. */
export class AdminRestaurantTableDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) areaId!: string;
  @ApiProperty({ type: 'string', example: 'Table 12' }) label!: string;
  @ApiProperty({ type: 'integer', example: 4 }) seats!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ example: false }) isCombinable!: boolean;
  @ApiProperty({ type: 'integer', nullable: true, example: 1 }) minSeats!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 1 }) maxSeats!: number | null;
}

/** Area reference selected on the admin table list. */
export class AdminTableAreaRefDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Main dining room' }) name!: string;
  @ApiProperty({ example: 'main-dining-room' }) slug!: string;
  @ApiProperty({ example: ID_EXAMPLE }) locationId!: string;
}

/** Table row plus its area reference (admin list). */
export class AdminRestaurantTableListItemDto extends AdminRestaurantTableDto {
  @ApiProperty({ type: AdminTableAreaRefDto }) area!: AdminTableAreaRefDto;
}

/** data of GET /admin/restaurant-config/tables. */
export class AdminRestaurantTableListResponseDto {
  @ApiProperty({ type: [AdminRestaurantTableListItemDto] })
  items!: AdminRestaurantTableListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full TableCombination row. */
export class AdminTableCombinationDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) areaId!: string | null;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'integer', example: 1 }) minParty!: number;
  @ApiProperty({ type: 'integer', example: 1 }) maxParty!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Table reference selected on combination members (list / availability-data). */
export class AdminCombinationTableRefDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Table 12' }) label!: string;
  @ApiProperty({ type: 'integer', example: 4 }) seats!: number;
  @ApiProperty({ example: ID_EXAMPLE }) areaId!: string;
}

/** Combination member row with a table reference. */
export class AdminTableCombinationMemberRefDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) combinationId!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) tableId!: string;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: AdminCombinationTableRefDto }) table!: AdminCombinationTableRefDto;
}

/** Combination member row with the full table row (create/update responses). */
export class AdminTableCombinationMemberFullDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) combinationId!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) tableId!: string;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: AdminRestaurantTableDto }) table!: AdminRestaurantTableDto;
}

/** Combination row with member table references (admin list / availability-data). */
export class AdminTableCombinationListItemDto extends AdminTableCombinationDto {
  @ApiProperty({ type: [AdminTableCombinationMemberRefDto] })
  members!: AdminTableCombinationMemberRefDto[];
}

/** Combination row with full member tables (create/update responses). */
export class AdminTableCombinationDetailDto extends AdminTableCombinationDto {
  @ApiProperty({ type: [AdminTableCombinationMemberFullDto] })
  members!: AdminTableCombinationMemberFullDto[];
}

/** data of GET /admin/restaurant-config/table-combinations. */
export class AdminTableCombinationListResponseDto {
  @ApiProperty({ type: [AdminTableCombinationListItemDto] })
  items!: AdminTableCombinationListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Active dining area with its active tables and seat totals (availability-data). */
export class AdminAvailabilityAreaDto extends AdminDiningAreaDto {
  @ApiProperty({ type: [AdminRestaurantTableDto], description: 'Active tables, label ascending' })
  tables!: AdminRestaurantTableDto[];
  @ApiProperty({ type: 'integer', example: 40, description: 'Sum of seats over the active tables' })
  totalTableSeats!: number;
  @ApiProperty({
    type: [AdminRestaurantTableDto],
    description: 'Tables fitting partySize (all active tables when no partySize was given)',
  })
  fittingTables!: AdminRestaurantTableDto[];
}

/** data of GET /admin/restaurant-config/availability-data. */
export class AdminAvailabilityDataResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) locationId!: string;
  @ApiProperty({ example: 'America/New_York' }) timezone!: string;
  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 6,
    description: 'Echoed party size; null when not requested',
  })
  partySize!: number | null;
  @ApiProperty({ type: [AdminAvailabilityAreaDto] }) areas!: AdminAvailabilityAreaDto[];
  @ApiProperty({
    type: [AdminTableCombinationListItemDto],
    description: 'Active combinations covering partySize when given',
  })
  combinations!: AdminTableCombinationListItemDto[];
  @ApiProperty({ type: [AdminServicePeriodDto], description: 'Active service periods' })
  servicePeriods!: AdminServicePeriodDto[];
  @ApiProperty({
    type: AdminReservationPolicyDto,
    nullable: true,
    description: 'Location policy, else the global default, else null',
  })
  reservationPolicy!: AdminReservationPolicyDto | null;
}

/** data of the admin restaurant-config DELETE endpoints (soft or hard delete). */
export class RestaurantConfigDeletedResponseDto {
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
}
