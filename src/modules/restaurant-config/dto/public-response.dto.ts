import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Public restaurant response DTOs (round 22A) — OpenAPI documentation
 * of RestaurantConfigService.getPublicRestaurant()
 * (GET /public/restaurant), including the round-21C browser payments
 * config. Documentation only; nothing here runs at request time.
 *
 * Most nested values are full Prisma rows returned verbatim (profile,
 * location, hours, special dates, service periods, dining areas with
 * tables, policies, taxes, fees), so those DTOs carry every column,
 * timestamps included. `ordering` is a picked subset of
 * LocationSettings, `settings` is the public SiteSetting key/value map,
 * and `status` is the computed open/closed verdict (open-status.ts).
 * Nullable means the key is always present with a null value.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TIMESTAMP_EXAMPLE = '2026-12-18T00:00:00.000Z';
const TIME_PATTERN = '^([01]\\d|2[0-3]):[0-5]\\d$';

/** FeeConfiguration.type (prisma FeeType). */
export const FEE_TYPE_VALUES = ['FIXED', 'PERCENT'] as const;

/** Live open/closed verdict (open-status.ts OpenStatusCode). */
export const OPEN_STATUS_VALUES = ['OPEN', 'KITCHEN_CLOSED', 'CLOSED'] as const;

/** Full RestaurantProfile row; null at the root when none is seeded yet. */
export class PublicRestaurantProfileDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'Ember & Oak' })
  name!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Wood-fired, seasonal' })
  tagline!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'A wood-fired neighbourhood restaurant.' })
  description!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Modern American' })
  cuisine!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: '$$' })
  priceRange!: string | null;

  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/logo.svg' })
  logoUrl!: string | null;

  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/hero.jpg' })
  heroImageUrl!: string | null;

  @ApiProperty({ type: 'string', nullable: true, format: 'email', example: 'hello@example.com' })
  email!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' })
  phone!: string | null;

  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com' })
  websiteUrl!: string | null;

  @ApiProperty({ example: 'USD' })
  currency!: string;

  @ApiProperty({ example: 'en-US' })
  locale!: string;

  @ApiProperty({ example: 'America/New_York' })
  timezone!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: { instagram: 'https://instagram.com/example', facebook: '' },
    description: 'Admin-managed social links by network name; shape is free-form JSON',
  })
  socialLinks!: Record<string, unknown> | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: { title: 'Ember & Oak — Wood-Fired Restaurant', description: '' },
    description: 'Admin-managed SEO fields; shape is free-form JSON',
  })
  seo!: Record<string, unknown> | null;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full Location row for the flagship (or first active) location. */
export class PublicRestaurantLocationDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'flagship' })
  slug!: string;

  @ApiProperty({ example: 'Ember & Oak — Flagship' })
  name!: string;

  @ApiProperty({ example: '123 Oak Street' })
  addressLine1!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Suite 2' })
  addressLine2!: string | null;

  @ApiProperty({ example: 'New York' })
  city!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'NY' })
  state!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: '10001' })
  postalCode!: string | null;

  @ApiProperty({ example: 'US' })
  country!: string;

  @ApiProperty({ example: '+12125550123' })
  phone!: string;

  @ApiProperty({ type: 'string', nullable: true, format: 'email', example: 'hello@example.com' })
  email!: string | null;

  @ApiProperty({ type: 'number', nullable: true, example: 40.7128 })
  latitude!: number | null;

  @ApiProperty({ type: 'number', nullable: true, example: -74.006 })
  longitude!: number | null;

  @ApiProperty({ example: 'America/New_York' })
  timezone!: string;

  @ApiProperty({ example: true })
  isFlagship!: boolean;

  @ApiProperty({ example: false })
  isComingSoon!: boolean;

  @ApiProperty({ example: true, description: 'Always true here (inactive locations are not resolved)' })
  isActive!: boolean;

  @ApiProperty({ type: 'integer', example: 25, description: 'Current walk-in wait in minutes' })
  walkInWaitMinutes!: number;

  @ApiProperty({ example: true, description: 'Whether the walk-in wait is shown to guests' })
  walkInWaitVisible!: boolean;

  @ApiProperty({ type: 'string', nullable: true, example: 'Street parking on Oak St' })
  parkingInfo!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'A/C/E to 14 St' })
  transitInfo!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Step-free entrance' })
  accessibilityInfo!: string | null;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description: 'Always null here (soft-deleted locations are not resolved)',
  })
  deletedAt!: string | null;
}

/**
 * Effective hours for the local date (status.today). The five hour
 * fields plus label/isSpecialDate are always present; on a regular
 * (non-special) day the underlying OpeningHour row is spread in, so
 * id/locationId/dayOfWeek/createdAt/updatedAt appear only then.
 */
export class PublicRestaurantTodayHoursDto {
  @ApiProperty({ example: false })
  isClosed!: boolean;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '17:00' })
  venueOpen!: string | null;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '23:00' })
  venueClose!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    pattern: TIME_PATTERN,
    example: '17:00',
    description: 'Null = kitchen opens with the venue',
  })
  kitchenOpen!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    pattern: TIME_PATTERN,
    example: '22:00',
    description: 'Last seating / kitchen until; null = kitchen closes with the venue',
  })
  kitchenClose!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'Christmas Day',
    description: 'Special-date label; null on a regular day',
  })
  label!: string | null;

  @ApiProperty({ example: false, description: 'True when a SpecialDate overrides the weekly hours' })
  isSpecialDate!: boolean;

  @ApiPropertyOptional({
    example: ID_EXAMPLE,
    description: 'OpeningHour row id — present only on a regular (non-special) day',
  })
  id?: string;

  @ApiPropertyOptional({
    example: ID_EXAMPLE,
    description: 'Present only on a regular (non-special) day',
  })
  locationId?: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    maximum: 6,
    example: 5,
    description: '0 = Sunday … 6 = Saturday; present only on a regular day',
  })
  dayOfWeek?: number;

  @ApiPropertyOptional({
    format: 'date-time',
    example: TIMESTAMP_EXAMPLE,
    description: 'Present only on a regular (non-special) day',
  })
  createdAt?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    example: TIMESTAMP_EXAMPLE,
    description: 'Present only on a regular (non-special) day',
  })
  updatedAt?: string;
}

/** Live open/closed + kitchen status (computeOpenStatus). */
export class PublicRestaurantOpenStatusDto {
  @ApiProperty({ enum: OPEN_STATUS_VALUES, example: 'OPEN' })
  status!: (typeof OPEN_STATUS_VALUES)[number];

  @ApiProperty({ example: true, description: 'Venue is open right now (incl. past-midnight spill)' })
  isOpen!: boolean;

  @ApiProperty({ example: true, description: 'Kitchen is open right now' })
  kitchenOpen!: boolean;

  @ApiProperty({ example: 'America/New_York' })
  timezone!: string;

  @ApiProperty({ format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-12-18' })
  localDate!: string;

  @ApiProperty({ pattern: TIME_PATTERN, example: '19:30' })
  localTime!: string;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: 6,
    example: 5,
    description: '0 = Sunday … 6 = Saturday, in the restaurant timezone',
  })
  dayOfWeek!: number;

  @ApiProperty({ type: PublicRestaurantTodayHoursDto })
  today!: PublicRestaurantTodayHoursDto;

  @ApiProperty({
    example: 'Open now · kitchen until 22:00',
    description: 'Human line for the live status strip',
  })
  message!: string;
}

/** Walk-in wait for the status strip (mirrors the location fields). */
export class PublicRestaurantWalkInWaitDto {
  @ApiProperty({ type: 'integer', example: 25 })
  minutes!: number;

  @ApiProperty({ example: true })
  visible!: boolean;
}

/** Full OpeningHour row (one per weekday, dayOfWeek ascending). */
export class PublicRestaurantOpeningHourDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: ID_EXAMPLE })
  locationId!: string;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: 6,
    example: 5,
    description: '0 = Sunday … 6 = Saturday',
  })
  dayOfWeek!: number;

  @ApiProperty({ example: false })
  isClosed!: boolean;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '17:00' })
  venueOpen!: string | null;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '23:00' })
  venueClose!: string | null;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '17:00' })
  kitchenOpen!: string | null;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '22:00' })
  kitchenClose!: string | null;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full SpecialDate row (upcoming only, at most 31). */
export class PublicRestaurantSpecialDateDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: ID_EXAMPLE })
  locationId!: string;

  @ApiProperty({
    format: 'date-time',
    example: '2026-12-25T00:00:00.000Z',
    description: 'Calendar date stored at UTC midnight; use the date part only',
  })
  date!: string;

  @ApiProperty({ example: 'Christmas Day' })
  label!: string;

  @ApiProperty({ example: true })
  isClosed!: boolean;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '12:00' })
  venueOpen!: string | null;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '20:00' })
  venueClose!: string | null;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '19:00' })
  kitchenClose!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Holiday hours' })
  note!: string | null;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full ServicePeriod row (active only: Lunch / Dinner / Brunch windows). */
export class PublicRestaurantServicePeriodDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: ID_EXAMPLE })
  locationId!: string;

  @ApiProperty({ example: 'Dinner' })
  name!: string;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: 6,
    example: 5,
    description: '0 = Sunday … 6 = Saturday',
  })
  dayOfWeek!: number;

  @ApiProperty({ pattern: TIME_PATTERN, example: '17:00' })
  startTime!: string;

  @ApiProperty({ pattern: TIME_PATTERN, example: '23:00' })
  endTime!: string;

  @ApiProperty({ type: 'string', nullable: true, pattern: TIME_PATTERN, example: '22:00' })
  lastSeatingTime!: string | null;

  @ApiProperty({ type: 'integer', example: 15 })
  slotIntervalMinutes!: number;

  @ApiProperty({ type: 'integer', example: 105 })
  defaultDurationMinutes!: number;

  @ApiProperty({ type: 'integer', nullable: true, example: 40 })
  maxCoversPerSlot!: number | null;

  @ApiProperty({ example: true, description: 'Always true here (inactive periods are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full RestaurantTable row, nested under its dining area (active only). */
export class PublicRestaurantTableDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: ID_EXAMPLE })
  areaId!: string;

  @ApiProperty({ example: 'T12' })
  label!: string;

  @ApiProperty({ type: 'integer', example: 4 })
  seats!: number;

  @ApiProperty({ example: true, description: 'Always true here (inactive tables are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({ example: true })
  isCombinable!: boolean;

  @ApiProperty({ type: 'integer', nullable: true, example: 2 })
  minSeats!: number | null;

  @ApiProperty({ type: 'integer', nullable: true, example: 6 })
  maxSeats!: number | null;
}

/** Full DiningArea row with its active tables (active, non-deleted only). */
export class PublicRestaurantDiningAreaDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: ID_EXAMPLE })
  locationId!: string;

  @ApiProperty({ example: 'dining-room' })
  slug!: string;

  @ApiProperty({ example: 'Dining Room' })
  name!: string;

  @ApiProperty({ type: 'integer', example: 60, description: 'Total seats in the area' })
  capacity!: number;

  @ApiProperty({ example: false, description: 'True areas (e.g. Chef\'s Counter) require a deposit' })
  requiresDeposit!: boolean;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ example: true, description: 'Always true here (inactive areas are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description: 'Always null here (soft-deleted areas are filtered out)',
  })
  deletedAt!: string | null;

  @ApiProperty({ type: [PublicRestaurantTableDto] })
  tables!: PublicRestaurantTableDto[];
}

/** Full ReservationPolicy row (location-specific wins over the global row). */
export class PublicRestaurantReservationPolicyDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: ID_EXAMPLE,
    description: 'Null = global policy applying to every location',
  })
  locationId!: string | null;

  @ApiProperty({ type: 'integer', example: 30 })
  bookingWindowDays!: number;

  @ApiProperty({ type: 'integer', example: 60 })
  minAdvanceMinutes!: number;

  @ApiProperty({ type: 'integer', example: 8 })
  maxOnlinePartySize!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  minPartySize!: number;

  @ApiProperty({ type: 'integer', example: 2500, description: 'Deposit per guest in cents' })
  depositPerGuestCents!: number;

  @ApiProperty({
    type: 'integer',
    example: 6,
    description: 'Party size at/above which the deposit applies',
  })
  depositPartyThreshold!: number;

  @ApiProperty({ type: [String], example: ['chefs-counter'] })
  depositAreaSlugs!: string[];

  @ApiProperty({ type: 'integer', example: 15 })
  graceMinutes!: number;

  @ApiProperty({ type: 'integer', example: 15 })
  slotIntervalMinutes!: number;

  @ApiProperty({ type: 'integer', example: 105 })
  defaultDurationMinutes!: number;

  @ApiProperty({ type: 'integer', example: 10 })
  waitlistHoldMinutes!: number;

  @ApiProperty({ type: 'integer', example: 5 })
  waitlistExtensionMinutes!: number;

  @ApiProperty({ type: 'string', nullable: true, example: 'Smart casual' })
  dressCode!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Children welcome before 19:00' })
  childrenPolicy!: string | null;

  @ApiProperty({ example: true, description: 'Always true here (inactive policies are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full CancellationPolicy row (location-specific wins over the global row). */
export class PublicRestaurantCancellationPolicyDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: ID_EXAMPLE,
    description: 'Null = global policy applying to every location',
  })
  locationId!: string | null;

  @ApiProperty({ type: 'integer', example: 24, description: 'Free cancellation until this many hours before' })
  freeCancelHours!: number;

  @ApiProperty({ type: 'integer', example: 0, description: 'Late-cancel fee in cents' })
  lateCancelFeeCents!: number;

  @ApiProperty({ example: true })
  noShowForfeitsDeposit!: boolean;

  @ApiProperty({ type: 'integer', example: 0, description: 'No-show fee in cents' })
  noShowFeeCents!: number;

  @ApiProperty({ type: 'string', nullable: true, example: 'Free cancellation up to 24 hours before.' })
  policyText!: string | null;

  @ApiProperty({ example: true, description: 'Always true here (inactive policies are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Effective policies; either side is null when no active policy exists. */
export class PublicRestaurantPoliciesDto {
  @ApiProperty({ type: PublicRestaurantReservationPolicyDto, nullable: true })
  reservation!: PublicRestaurantReservationPolicyDto | null;

  @ApiProperty({ type: PublicRestaurantCancellationPolicyDto, nullable: true })
  cancellation!: PublicRestaurantCancellationPolicyDto | null;
}

/** Full TaxConfiguration row (active only; location + global rows both listed). */
export class PublicRestaurantTaxDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: ID_EXAMPLE,
    description: 'Null = applies to every location',
  })
  locationId!: string | null;

  @ApiProperty({ example: 'NYC Sales Tax' })
  name!: string;

  @ApiProperty({
    type: 'integer',
    example: 8875,
    description: 'Rate as milli-percent: 8875 = 8.875%',
  })
  rateMilliPercent!: number;

  @ApiProperty({ type: [String], example: ['ORDER', 'EVENT_TICKET'] })
  appliesTo!: string[];

  @ApiProperty({ example: true, description: 'Always true here (inactive taxes are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  effectiveFrom!: string | null;

  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  effectiveTo!: string | null;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full FeeConfiguration row (active only; location + global rows both listed). */
export class PublicRestaurantFeeDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: ID_EXAMPLE,
    description: 'Null = applies to every location',
  })
  locationId!: string | null;

  @ApiProperty({ example: 'service-charge' })
  key!: string;

  @ApiProperty({ example: 'Service charge' })
  name!: string;

  @ApiProperty({ enum: FEE_TYPE_VALUES, example: 'PERCENT' })
  type!: (typeof FEE_TYPE_VALUES)[number];

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 500,
    description: 'Fixed fee in cents (FIXED fees); null for PERCENT fees',
  })
  amountCents!: number | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 2500,
    description: 'Percent fee as milli-percent: 2500 = 2.5% (PERCENT fees); null for FIXED fees',
  })
  percentMilli!: number | null;

  @ApiProperty({ type: [String], example: ['ORDER'] })
  appliesTo!: string[];

  @ApiProperty({ example: true, description: 'Always true here (inactive fees are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/**
 * Ordering subset of LocationSettings (commission/card-fee internals
 * are not exposed). Null at the root when the location has no settings
 * row yet.
 */
export class PublicRestaurantOrderingDto {
  @ApiProperty({ example: 'USD' })
  currency!: string;

  @ApiProperty({ example: true })
  orderingEnabled!: boolean;

  @ApiProperty({ example: false })
  orderingPaused!: boolean;

  @ApiProperty({ example: true })
  pickupEnabled!: boolean;

  @ApiProperty({ example: true })
  deliveryEnabled!: boolean;

  @ApiProperty({ example: true })
  reservationsEnabled!: boolean;

  @ApiProperty({ type: 'integer', example: 495, description: 'Delivery fee in cents' })
  deliveryFeeCents!: number;

  @ApiProperty({ type: 'integer', example: 2500, description: 'Delivery minimum in cents' })
  deliveryMinimumCents!: number;

  @ApiProperty({ type: 'number', nullable: true, example: 5 })
  deliveryRadiusMiles!: number | null;

  @ApiProperty({ type: 'integer', nullable: true, example: 45 })
  deliveryEtaMinutes!: number | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 7500,
    description: 'Subtotal in cents at/above which delivery is free; null = no free delivery',
  })
  freeDeliveryThresholdCents!: number | null;

  @ApiProperty({ type: 'integer', example: 25 })
  prepMinutesDefault!: number;

  @ApiProperty({ type: [Number], example: [15, 18, 20], description: 'Suggested tip percents; none pre-selected' })
  tipOptionsPercent!: number[];
}

/** data of GET /public/restaurant. */
export class PublicRestaurantResponseDto {
  @ApiProperty({
    type: PublicRestaurantProfileDto,
    nullable: true,
    description: 'Null when no restaurant profile is seeded yet',
  })
  profile!: PublicRestaurantProfileDto | null;

  @ApiProperty({ type: PublicRestaurantLocationDto })
  location!: PublicRestaurantLocationDto;

  @ApiProperty({ type: PublicRestaurantOpenStatusDto })
  status!: PublicRestaurantOpenStatusDto;

  @ApiProperty({ type: PublicRestaurantWalkInWaitDto })
  walkInWait!: PublicRestaurantWalkInWaitDto;

  @ApiProperty({ type: [PublicRestaurantOpeningHourDto] })
  hours!: PublicRestaurantOpeningHourDto[];

  @ApiProperty({
    type: [PublicRestaurantSpecialDateDto],
    description: 'Upcoming special dates only (today onward, at most 31)',
  })
  specialDates!: PublicRestaurantSpecialDateDto[];

  @ApiProperty({ type: [PublicRestaurantServicePeriodDto] })
  servicePeriods!: PublicRestaurantServicePeriodDto[];

  @ApiProperty({ type: [PublicRestaurantDiningAreaDto] })
  diningAreas!: PublicRestaurantDiningAreaDto[];

  @ApiProperty({ type: PublicRestaurantPoliciesDto })
  policies!: PublicRestaurantPoliciesDto;

  @ApiProperty({ type: [PublicRestaurantTaxDto] })
  taxes!: PublicRestaurantTaxDto[];

  @ApiProperty({ type: [PublicRestaurantFeeDto] })
  fees!: PublicRestaurantFeeDto[];

  @ApiProperty({
    type: PublicRestaurantOrderingDto,
    nullable: true,
    description: 'Null when the location has no settings row yet',
  })
  ordering!: PublicRestaurantOrderingDto | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { 'site.identity': { restaurantName: 'Ember & Oak' } },
    description:
      'Public SiteSetting values by key (free-form JSON per key). ' +
      'The reserved site.theme value is re-validated before serving ' +
      'and omitted when invalid; prefer GET /public/theme for it.',
  })
  settings!: Record<string, unknown>;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'pk_test_51ExamplePublishableKey',
    description:
      'Stripe publishable key for Stripe.js. Non-null only when real ' +
      'payments are configured (secret + publishable set); withheld ' +
      'in stub mode so the browser never initialises against stub intents.',
  })
  stripePublishableKey!: string | null;

  @ApiProperty({
    example: true,
    description:
      'True only when the browser can confirm real payments ' +
      '(stripePublishableKey non-null). False in stub mode and in ' +
      'the misconfigured secret-without-publishable state.',
  })
  paymentsEnabled!: boolean;

  @ApiProperty({
    example: false,
    description:
      'True when no Stripe secret is configured and payment intents ' +
      'are labelled stubs (demo mode; stub-confirm, never real charge)',
  })
  paymentsStub!: boolean;
}
