/**
 * Restaurant-config validation — checks profile, location, hours, policy,
 * table and settings requests before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';
import { SLUG_PATTERN, TIME_PATTERN } from '../../common/dto/validators';

/**
 * Round-7 Zod schemas mirroring the restaurant-config DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const createSettingSchema = strictObject({
  key: z.string({ required_error: "key is required", invalid_type_error: "key must be a string" }).max(120, { message: "key must be at most 120 characters" }).regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/, { message: "key must be dot-separated lowercase segments (for example \"reservations.policy\")" }),
  group: z.string({ required_error: "group is required", invalid_type_error: "group must be a string" }).min(1, { message: "group is required" }).max(60, { message: "group must be at most 60 characters" }),
  label: z.string({ required_error: "label is required", invalid_type_error: "label must be a string" }).min(1, { message: "label is required" }).max(120, { message: "label must be at most 120 characters" }),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(500, { message: "description must be at most 500 characters" }).nullable().optional(),
  value: z.unknown(),
  isPublic: z.boolean({ required_error: "isPublic is required", invalid_type_error: "isPublic must be true or false" }).nullable().optional(),
}).superRefine((obj, ctx) => {
  if (!("value" in obj)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "value is required" });
});

export const updateSettingSchema = strictObject({
  group: z.string({ required_error: "group is required", invalid_type_error: "group must be a string" }).min(1, { message: "group must not be empty" }).max(60, { message: "group must be at most 60 characters" }).nullable().optional(),
  label: z.string({ required_error: "label is required", invalid_type_error: "label must be a string" }).min(1, { message: "label must not be empty" }).max(120, { message: "label must be at most 120 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(500, { message: "description must be at most 500 characters" }).nullable().optional(),
  value: z.unknown().nullable().optional(),
  isPublic: z.boolean({ required_error: "isPublic is required", invalid_type_error: "isPublic must be true or false" }).nullable().optional(),
  version: z.number({ required_error: "version is required", invalid_type_error: "version must be a whole number" }).finite({ message: "version must be a whole number" }).int({ message: "version must be a whole number" }).min(1, { message: "version must be at least 1" }).max(1000000000, { message: "version must be at most 1,000,000,000" }).nullable().optional(),
});

export const settingsListQuerySchema = listQuerySchema({
  group: z.string({ required_error: "group is required", invalid_type_error: "group must be a string" }).max(60, { message: "group must be at most 60 characters" }).optional(),
});

export const upsertProfileSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  tagline: z.string({ required_error: "tagline is required", invalid_type_error: "tagline must be a string" }).max(200, { message: "tagline must be at most 200 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(5000, { message: "description must be at most 5,000 characters" }).nullable().optional(),
  cuisine: z.string({ required_error: "cuisine is required", invalid_type_error: "cuisine must be a string" }).max(120, { message: "cuisine must be at most 120 characters" }).nullable().optional(),
  priceRange: z.string({ required_error: "priceRange is required", invalid_type_error: "priceRange must be a string" }).max(20, { message: "priceRange must be at most 20 characters" }).nullable().optional(),
  logoUrl: z.string({ required_error: "logoUrl is required", invalid_type_error: "logoUrl must be a string" }).max(1000, { message: "logoUrl must be at most 1,000 characters" }).nullable().optional(),
  heroImageUrl: z.string({ required_error: "heroImageUrl is required", invalid_type_error: "heroImageUrl must be a string" }).max(1000, { message: "heroImageUrl must be at most 1,000 characters" }).nullable().optional(),
  email: z.string({ required_error: "email is required", invalid_type_error: "email must be a string" }).email({ message: "email must be a valid email address" }).max(254, { message: "email must be at most 254 characters" }).nullable().optional(),
  phone: z.string({ required_error: "phone is required", invalid_type_error: "phone must be a string" }).max(32, { message: "phone must be at most 32 characters" }).nullable().optional(),
  websiteUrl: z.string({ required_error: "websiteUrl is required", invalid_type_error: "websiteUrl must be a string" }).max(500, { message: "websiteUrl must be at most 500 characters" }).nullable().optional(),
  currency: z.string({ required_error: "currency is required", invalid_type_error: "currency must be a string" }).regex(/^[A-Z]{3}$/, { message: "currency must be a 3-letter ISO code (for example \"USD\")" }).nullable().optional(),
  locale: z.string({ required_error: "locale is required", invalid_type_error: "locale must be a string" }).max(20, { message: "locale must be at most 20 characters" }).nullable().optional(),
  timezone: z.string({ required_error: "timezone is required", invalid_type_error: "timezone must be a string" }).max(60, { message: "timezone must be at most 60 characters" }).nullable().optional(),
  socialLinks: z.record(z.unknown(), { invalid_type_error: "socialLinks must be an object" }).refine((v) => !Array.isArray(v), { message: "socialLinks must be an object" }).nullable().optional(),
  seo: z.record(z.unknown(), { invalid_type_error: "seo must be an object" }).refine((v) => !Array.isArray(v), { message: "seo must be an object" }).nullable().optional(),
});

export const createLocationSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"dining-room\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  addressLine1: z.string({ required_error: "addressLine1 is required", invalid_type_error: "addressLine1 must be a string" }).min(1, { message: "addressLine1 is required" }).max(200, { message: "addressLine1 must be at most 200 characters" }),
  addressLine2: z.string({ required_error: "addressLine2 is required", invalid_type_error: "addressLine2 must be a string" }).max(200, { message: "addressLine2 must be at most 200 characters" }).nullable().optional(),
  city: z.string({ required_error: "city is required", invalid_type_error: "city must be a string" }).min(1, { message: "city is required" }).max(100, { message: "city must be at most 100 characters" }),
  state: z.string({ required_error: "state is required", invalid_type_error: "state must be a string" }).max(100, { message: "state must be at most 100 characters" }).nullable().optional(),
  postalCode: z.string({ required_error: "postalCode is required", invalid_type_error: "postalCode must be a string" }).max(20, { message: "postalCode must be at most 20 characters" }).nullable().optional(),
  country: z.string({ required_error: "country is required", invalid_type_error: "country must be a string" }).regex(/^[A-Z]{2}$/, { message: "country must be a 2-letter ISO code (for example \"US\")" }).nullable().optional(),
  phone: z.string({ required_error: "phone is required", invalid_type_error: "phone must be a string" }).min(3, { message: "phone is required" }).max(32, { message: "phone must be at most 32 characters" }),
  email: z.string({ required_error: "email is required", invalid_type_error: "email must be a string" }).email({ message: "email must be a valid email address" }).max(254, { message: "email must be at most 254 characters" }).nullable().optional(),
  latitude: z.number({ required_error: "latitude is required", invalid_type_error: "latitude must be between -90 and 90" }).finite({ message: "latitude must be between -90 and 90" }).min(-90, { message: "latitude must be between -90 and 90" }).max(90, { message: "latitude must be between -90 and 90" }).nullable().optional(),
  longitude: z.number({ required_error: "longitude is required", invalid_type_error: "longitude must be between -180 and 180" }).finite({ message: "longitude must be between -180 and 180" }).min(-180, { message: "longitude must be between -180 and 180" }).max(180, { message: "longitude must be between -180 and 180" }).nullable().optional(),
  timezone: z.string({ required_error: "timezone is required", invalid_type_error: "timezone must be a string" }).max(60, { message: "timezone must be at most 60 characters" }).nullable().optional(),
  isFlagship: z.boolean({ required_error: "isFlagship is required", invalid_type_error: "isFlagship must be true or false" }).nullable().optional(),
  isComingSoon: z.boolean({ required_error: "isComingSoon is required", invalid_type_error: "isComingSoon must be true or false" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  walkInWaitMinutes: z.number({ required_error: "walkInWaitMinutes is required", invalid_type_error: "walkInWaitMinutes must be a whole number" }).finite({ message: "walkInWaitMinutes must be a whole number" }).int({ message: "walkInWaitMinutes must be a whole number" }).min(0, { message: "walkInWaitMinutes must be at least 0" }).max(480, { message: "walkInWaitMinutes must be at most 480" }).nullable().optional(),
  walkInWaitVisible: z.boolean({ required_error: "walkInWaitVisible is required", invalid_type_error: "walkInWaitVisible must be true or false" }).nullable().optional(),
  parkingInfo: z.string({ required_error: "parkingInfo is required", invalid_type_error: "parkingInfo must be a string" }).max(1000, { message: "parkingInfo must be at most 1,000 characters" }).nullable().optional(),
  transitInfo: z.string({ required_error: "transitInfo is required", invalid_type_error: "transitInfo must be a string" }).max(1000, { message: "transitInfo must be at most 1,000 characters" }).nullable().optional(),
  accessibilityInfo: z.string({ required_error: "accessibilityInfo is required", invalid_type_error: "accessibilityInfo must be a string" }).max(1000, { message: "accessibilityInfo must be at most 1,000 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const updateLocationSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"dining-room\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  addressLine1: z.string({ required_error: "addressLine1 is required", invalid_type_error: "addressLine1 must be a string" }).min(1, { message: "addressLine1 must not be empty" }).max(200, { message: "addressLine1 must be at most 200 characters" }).nullable().optional(),
  addressLine2: z.string({ required_error: "addressLine2 is required", invalid_type_error: "addressLine2 must be a string" }).max(200, { message: "addressLine2 must be at most 200 characters" }).nullable().optional(),
  city: z.string({ required_error: "city is required", invalid_type_error: "city must be a string" }).min(1, { message: "city must not be empty" }).max(100, { message: "city must be at most 100 characters" }).nullable().optional(),
  state: z.string({ required_error: "state is required", invalid_type_error: "state must be a string" }).max(100, { message: "state must be at most 100 characters" }).nullable().optional(),
  postalCode: z.string({ required_error: "postalCode is required", invalid_type_error: "postalCode must be a string" }).max(20, { message: "postalCode must be at most 20 characters" }).nullable().optional(),
  country: z.string({ required_error: "country is required", invalid_type_error: "country must be a string" }).regex(/^[A-Z]{2}$/, { message: "country must be a 2-letter ISO code (for example \"US\")" }).nullable().optional(),
  phone: z.string({ required_error: "phone is required", invalid_type_error: "phone must be a string" }).min(3, { message: "phone must not be empty" }).max(32, { message: "phone must be at most 32 characters" }).nullable().optional(),
  email: z.string({ required_error: "email is required", invalid_type_error: "email must be a string" }).email({ message: "email must be a valid email address" }).max(254, { message: "email must be at most 254 characters" }).nullable().optional(),
  latitude: z.number({ required_error: "latitude is required", invalid_type_error: "latitude must be between -90 and 90" }).finite({ message: "latitude must be between -90 and 90" }).min(-90, { message: "latitude must be between -90 and 90" }).max(90, { message: "latitude must be between -90 and 90" }).nullable().optional(),
  longitude: z.number({ required_error: "longitude is required", invalid_type_error: "longitude must be between -180 and 180" }).finite({ message: "longitude must be between -180 and 180" }).min(-180, { message: "longitude must be between -180 and 180" }).max(180, { message: "longitude must be between -180 and 180" }).nullable().optional(),
  timezone: z.string({ required_error: "timezone is required", invalid_type_error: "timezone must be a string" }).max(60, { message: "timezone must be at most 60 characters" }).nullable().optional(),
  isFlagship: z.boolean({ required_error: "isFlagship is required", invalid_type_error: "isFlagship must be true or false" }).nullable().optional(),
  isComingSoon: z.boolean({ required_error: "isComingSoon is required", invalid_type_error: "isComingSoon must be true or false" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  walkInWaitMinutes: z.number({ required_error: "walkInWaitMinutes is required", invalid_type_error: "walkInWaitMinutes must be a whole number" }).finite({ message: "walkInWaitMinutes must be a whole number" }).int({ message: "walkInWaitMinutes must be a whole number" }).min(0, { message: "walkInWaitMinutes must be at least 0" }).max(480, { message: "walkInWaitMinutes must be at most 480" }).nullable().optional(),
  walkInWaitVisible: z.boolean({ required_error: "walkInWaitVisible is required", invalid_type_error: "walkInWaitVisible must be true or false" }).nullable().optional(),
  parkingInfo: z.string({ required_error: "parkingInfo is required", invalid_type_error: "parkingInfo must be a string" }).max(1000, { message: "parkingInfo must be at most 1,000 characters" }).nullable().optional(),
  transitInfo: z.string({ required_error: "transitInfo is required", invalid_type_error: "transitInfo must be a string" }).max(1000, { message: "transitInfo must be at most 1,000 characters" }).nullable().optional(),
  accessibilityInfo: z.string({ required_error: "accessibilityInfo is required", invalid_type_error: "accessibilityInfo must be a string" }).max(1000, { message: "accessibilityInfo must be at most 1,000 characters" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const walkInWaitSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  walkInWaitMinutes: z.number({ required_error: "walkInWaitMinutes is required", invalid_type_error: "walkInWaitMinutes must be a whole number" }).finite({ message: "walkInWaitMinutes must be a whole number" }).int({ message: "walkInWaitMinutes must be a whole number" }).min(0, { message: "walkInWaitMinutes must be at least 0" }).max(480, { message: "walkInWaitMinutes must be at most 480" }),
  walkInWaitVisible: z.boolean({ required_error: "walkInWaitVisible is required", invalid_type_error: "walkInWaitVisible must be true or false" }).nullable().optional(),
});

export const updateLocationSettingsSchema = strictObject({
  currency: z.string({ required_error: "currency is required", invalid_type_error: "currency must be a string" }).regex(/^[A-Z]{3}$/, { message: "currency must be a 3-letter ISO code (for example \"USD\")" }).nullable().optional(),
  orderingEnabled: z.boolean({ required_error: "orderingEnabled is required", invalid_type_error: "orderingEnabled must be true or false" }).nullable().optional(),
  orderingPaused: z.boolean({ required_error: "orderingPaused is required", invalid_type_error: "orderingPaused must be true or false" }).nullable().optional(),
  pickupEnabled: z.boolean({ required_error: "pickupEnabled is required", invalid_type_error: "pickupEnabled must be true or false" }).nullable().optional(),
  deliveryEnabled: z.boolean({ required_error: "deliveryEnabled is required", invalid_type_error: "deliveryEnabled must be true or false" }).nullable().optional(),
  reservationsEnabled: z.boolean({ required_error: "reservationsEnabled is required", invalid_type_error: "reservationsEnabled must be true or false" }).nullable().optional(),
  deliveryFeeCents: z.number({ required_error: "deliveryFeeCents is required", invalid_type_error: "deliveryFeeCents must be a whole number of cents" }).finite({ message: "deliveryFeeCents must be a whole number of cents" }).int({ message: "deliveryFeeCents must be a whole number of cents" }).min(0, { message: "deliveryFeeCents must be at least $0.00" }).max(1000000, { message: "deliveryFeeCents must be at most $10,000.00" }).nullable().optional(),
  deliveryMinimumCents: z.number({ required_error: "deliveryMinimumCents is required", invalid_type_error: "deliveryMinimumCents must be a whole number of cents" }).finite({ message: "deliveryMinimumCents must be a whole number of cents" }).int({ message: "deliveryMinimumCents must be a whole number of cents" }).min(0, { message: "deliveryMinimumCents must be at least $0.00" }).max(1000000, { message: "deliveryMinimumCents must be at most $10,000.00" }).nullable().optional(),
  deliveryRadiusMiles: z.number({ required_error: "deliveryRadiusMiles is required", invalid_type_error: "deliveryRadiusMiles must be a number" }).finite({ message: "deliveryRadiusMiles must be a number" }).min(0, { message: "deliveryRadiusMiles must be at least 0" }).max(200, { message: "deliveryRadiusMiles must be at most 200" }).nullable().optional(),
  deliveryEtaMinutes: z.number({ required_error: "deliveryEtaMinutes is required", invalid_type_error: "deliveryEtaMinutes must be a whole number" }).finite({ message: "deliveryEtaMinutes must be a whole number" }).int({ message: "deliveryEtaMinutes must be a whole number" }).min(0, { message: "deliveryEtaMinutes must be at least 0" }).max(600, { message: "deliveryEtaMinutes must be at most 600" }).nullable().optional(),
  freeDeliveryThresholdCents: z.number({ required_error: "freeDeliveryThresholdCents is required", invalid_type_error: "freeDeliveryThresholdCents must be a whole number of cents" }).finite({ message: "freeDeliveryThresholdCents must be a whole number of cents" }).int({ message: "freeDeliveryThresholdCents must be a whole number of cents" }).min(0, { message: "freeDeliveryThresholdCents must be at least $0.00" }).max(1000000, { message: "freeDeliveryThresholdCents must be at most $10,000.00" }).nullable().optional(),
  prepMinutesDefault: z.number({ required_error: "prepMinutesDefault is required", invalid_type_error: "prepMinutesDefault must be a whole number" }).finite({ message: "prepMinutesDefault must be a whole number" }).int({ message: "prepMinutesDefault must be a whole number" }).min(0, { message: "prepMinutesDefault must be at least 0" }).max(600, { message: "prepMinutesDefault must be at most 600" }).nullable().optional(),
  tipOptionsPercent: z.array(z.number({ required_error: "tipOptionsPercent is required", invalid_type_error: "each tip option must be a whole percentage" }).finite({ message: "each tip option must be a whole percentage" }).int({ message: "each tip option must be a whole percentage" }).min(0, { message: "each tip option must be at least 0" }).max(100, { message: "each tip option must be at most 100" }), { required_error: "tipOptionsPercent is required", invalid_type_error: "tipOptionsPercent must be an array of whole percentages" }).max(20, { message: "tipOptionsPercent must contain at most 20 entries" }).nullable().optional(),
  commissionRatePercent: z.number({ required_error: "commissionRatePercent is required", invalid_type_error: "commissionRatePercent must be a number" }).finite({ message: "commissionRatePercent must be a number" }).min(0, { message: "commissionRatePercent must be at least 0" }).max(100, { message: "commissionRatePercent must be at most 100" }).nullable().optional(),
  cardFeePercent: z.number({ required_error: "cardFeePercent is required", invalid_type_error: "cardFeePercent must be a number" }).finite({ message: "cardFeePercent must be a number" }).min(0, { message: "cardFeePercent must be at least 0" }).max(100, { message: "cardFeePercent must be at most 100" }).nullable().optional(),
  cardFeeFixedCents: z.number({ required_error: "cardFeeFixedCents is required", invalid_type_error: "cardFeeFixedCents must be a whole number of cents" }).finite({ message: "cardFeeFixedCents must be a whole number of cents" }).int({ message: "cardFeeFixedCents must be a whole number of cents" }).min(0, { message: "cardFeeFixedCents must be at least $0.00" }).max(1000000, { message: "cardFeeFixedCents must be at most $10,000.00" }).nullable().optional(),
  version: z.number({ required_error: "version is required", invalid_type_error: "version must be a whole number" }).finite({ message: "version must be a whole number" }).int({ message: "version must be a whole number" }).min(1, { message: "version must be at least 1" }).max(1000000000, { message: "version must be at most 1,000,000,000" }).nullable().optional(),
});

export const dayHoursSchema = strictObject({
  dayOfWeek: z.number({ required_error: "dayOfWeek is required", invalid_type_error: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).finite({ message: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).int({ message: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).min(0, { message: "dayOfWeek must be at least 0 (Sunday)" }).max(6, { message: "dayOfWeek must be at most 6 (Saturday)" }),
  isClosed: z.boolean({ required_error: "isClosed is required", invalid_type_error: "isClosed must be true or false" }).nullable().optional(),
  venueOpen: z.string({ required_error: "venueOpen is required", invalid_type_error: "venueOpen must be a string" }).regex(TIME_PATTERN, { message: "venueOpen must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  venueClose: z.string({ required_error: "venueClose is required", invalid_type_error: "venueClose must be a string" }).regex(TIME_PATTERN, { message: "venueClose must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  kitchenOpen: z.string({ required_error: "kitchenOpen is required", invalid_type_error: "kitchenOpen must be a string" }).regex(TIME_PATTERN, { message: "kitchenOpen must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  kitchenClose: z.string({ required_error: "kitchenClose is required", invalid_type_error: "kitchenClose must be a string" }).regex(TIME_PATTERN, { message: "kitchenClose must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
});

export const upsertHoursSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  days: z.array(dayHoursSchema, { required_error: "days is required", invalid_type_error: "days must be an array of day hours" }).max(7, { message: "days must contain at most 7 entries" }),
});

export const createSpecialDateSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  date: z.string({ required_error: "date is required", invalid_type_error: "date must be a string" }).regex(/^\d{4}-\d{2}-\d{2}$/, { message: "date must be in YYYY-MM-DD format" }),
  label: z.string({ required_error: "label is required", invalid_type_error: "label must be a string" }).min(1, { message: "label is required" }).max(120, { message: "label must be at most 120 characters" }),
  isClosed: z.boolean({ required_error: "isClosed is required", invalid_type_error: "isClosed must be true or false" }).nullable().optional(),
  venueOpen: z.string({ required_error: "venueOpen is required", invalid_type_error: "venueOpen must be a string" }).regex(TIME_PATTERN, { message: "venueOpen must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  venueClose: z.string({ required_error: "venueClose is required", invalid_type_error: "venueClose must be a string" }).regex(TIME_PATTERN, { message: "venueClose must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  kitchenClose: z.string({ required_error: "kitchenClose is required", invalid_type_error: "kitchenClose must be a string" }).regex(TIME_PATTERN, { message: "kitchenClose must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  note: z.string({ required_error: "note is required", invalid_type_error: "note must be a string" }).max(500, { message: "note must be at most 500 characters" }).nullable().optional(),
});

export const updateSpecialDateSchema = strictObject({
  date: z.string({ required_error: "date is required", invalid_type_error: "date must be a string" }).regex(/^\d{4}-\d{2}-\d{2}$/, { message: "date must be in YYYY-MM-DD format" }).nullable().optional(),
  label: z.string({ required_error: "label is required", invalid_type_error: "label must be a string" }).min(1, { message: "label must not be empty" }).max(120, { message: "label must be at most 120 characters" }).nullable().optional(),
  isClosed: z.boolean({ required_error: "isClosed is required", invalid_type_error: "isClosed must be true or false" }).nullable().optional(),
  venueOpen: z.string({ required_error: "venueOpen is required", invalid_type_error: "venueOpen must be a string" }).regex(TIME_PATTERN, { message: "venueOpen must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  venueClose: z.string({ required_error: "venueClose is required", invalid_type_error: "venueClose must be a string" }).regex(TIME_PATTERN, { message: "venueClose must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  kitchenClose: z.string({ required_error: "kitchenClose is required", invalid_type_error: "kitchenClose must be a string" }).regex(TIME_PATTERN, { message: "kitchenClose must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  note: z.string({ required_error: "note is required", invalid_type_error: "note must be a string" }).max(500, { message: "note must be at most 500 characters" }).nullable().optional(),
});

export const createServicePeriodSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(80, { message: "name must be at most 80 characters" }),
  dayOfWeek: z.number({ required_error: "dayOfWeek is required", invalid_type_error: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).finite({ message: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).int({ message: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).min(0, { message: "dayOfWeek must be at least 0 (Sunday)" }).max(6, { message: "dayOfWeek must be at most 6 (Saturday)" }),
  startTime: z.string({ required_error: "startTime is required", invalid_type_error: "startTime must be a string" }).regex(TIME_PATTERN, { message: "startTime must be a 24-hour time in HH:MM format (for example \"17:00\")" }),
  endTime: z.string({ required_error: "endTime is required", invalid_type_error: "endTime must be a string" }).regex(TIME_PATTERN, { message: "endTime must be a 24-hour time in HH:MM format (for example \"17:00\")" }),
  lastSeatingTime: z.string({ required_error: "lastSeatingTime is required", invalid_type_error: "lastSeatingTime must be a string" }).regex(TIME_PATTERN, { message: "lastSeatingTime must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  slotIntervalMinutes: z.number({ required_error: "slotIntervalMinutes is required", invalid_type_error: "slotIntervalMinutes must be a whole number" }).finite({ message: "slotIntervalMinutes must be a whole number" }).int({ message: "slotIntervalMinutes must be a whole number" }).min(5, { message: "slotIntervalMinutes must be at least 5" }).max(120, { message: "slotIntervalMinutes must be at most 120" }).nullable().optional(),
  defaultDurationMinutes: z.number({ required_error: "defaultDurationMinutes is required", invalid_type_error: "defaultDurationMinutes must be a whole number" }).finite({ message: "defaultDurationMinutes must be a whole number" }).int({ message: "defaultDurationMinutes must be a whole number" }).min(15, { message: "defaultDurationMinutes must be at least 15" }).max(600, { message: "defaultDurationMinutes must be at most 600" }).nullable().optional(),
  maxCoversPerSlot: z.number({ required_error: "maxCoversPerSlot is required", invalid_type_error: "maxCoversPerSlot must be a whole number" }).finite({ message: "maxCoversPerSlot must be a whole number" }).int({ message: "maxCoversPerSlot must be a whole number" }).min(1, { message: "maxCoversPerSlot must be at least 1" }).max(10000, { message: "maxCoversPerSlot must be at most 10,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const updateServicePeriodSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(80, { message: "name must be at most 80 characters" }).nullable().optional(),
  dayOfWeek: z.number({ required_error: "dayOfWeek is required", invalid_type_error: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).finite({ message: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).int({ message: "dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)" }).min(0, { message: "dayOfWeek must be at least 0 (Sunday)" }).max(6, { message: "dayOfWeek must be at most 6 (Saturday)" }).nullable().optional(),
  startTime: z.string({ required_error: "startTime is required", invalid_type_error: "startTime must be a string" }).regex(TIME_PATTERN, { message: "startTime must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  endTime: z.string({ required_error: "endTime is required", invalid_type_error: "endTime must be a string" }).regex(TIME_PATTERN, { message: "endTime must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  lastSeatingTime: z.string({ required_error: "lastSeatingTime is required", invalid_type_error: "lastSeatingTime must be a string" }).regex(TIME_PATTERN, { message: "lastSeatingTime must be a 24-hour time in HH:MM format (for example \"17:00\")" }).nullable().optional(),
  slotIntervalMinutes: z.number({ required_error: "slotIntervalMinutes is required", invalid_type_error: "slotIntervalMinutes must be a whole number" }).finite({ message: "slotIntervalMinutes must be a whole number" }).int({ message: "slotIntervalMinutes must be a whole number" }).min(5, { message: "slotIntervalMinutes must be at least 5" }).max(120, { message: "slotIntervalMinutes must be at most 120" }).nullable().optional(),
  defaultDurationMinutes: z.number({ required_error: "defaultDurationMinutes is required", invalid_type_error: "defaultDurationMinutes must be a whole number" }).finite({ message: "defaultDurationMinutes must be a whole number" }).int({ message: "defaultDurationMinutes must be a whole number" }).min(15, { message: "defaultDurationMinutes must be at least 15" }).max(600, { message: "defaultDurationMinutes must be at most 600" }).nullable().optional(),
  maxCoversPerSlot: z.number({ required_error: "maxCoversPerSlot is required", invalid_type_error: "maxCoversPerSlot must be a whole number" }).finite({ message: "maxCoversPerSlot must be a whole number" }).int({ message: "maxCoversPerSlot must be a whole number" }).min(1, { message: "maxCoversPerSlot must be at least 1" }).max(10000, { message: "maxCoversPerSlot must be at most 10,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const reservationPolicySchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  bookingWindowDays: z.number({ required_error: "bookingWindowDays is required", invalid_type_error: "bookingWindowDays must be a whole number" }).finite({ message: "bookingWindowDays must be a whole number" }).int({ message: "bookingWindowDays must be a whole number" }).min(1, { message: "bookingWindowDays must be at least 1" }).max(365, { message: "bookingWindowDays must be at most 365" }).nullable().optional(),
  minAdvanceMinutes: z.number({ required_error: "minAdvanceMinutes is required", invalid_type_error: "minAdvanceMinutes must be a whole number" }).finite({ message: "minAdvanceMinutes must be a whole number" }).int({ message: "minAdvanceMinutes must be a whole number" }).min(0, { message: "minAdvanceMinutes must be at least 0" }).max(525600, { message: "minAdvanceMinutes must be at most 525,600" }).nullable().optional(),
  maxOnlinePartySize: z.number({ required_error: "maxOnlinePartySize is required", invalid_type_error: "maxOnlinePartySize must be a whole number" }).finite({ message: "maxOnlinePartySize must be a whole number" }).int({ message: "maxOnlinePartySize must be a whole number" }).min(1, { message: "maxOnlinePartySize must be at least 1" }).max(100, { message: "maxOnlinePartySize must be at most 100" }).nullable().optional(),
  minPartySize: z.number({ required_error: "minPartySize is required", invalid_type_error: "minPartySize must be a whole number" }).finite({ message: "minPartySize must be a whole number" }).int({ message: "minPartySize must be a whole number" }).min(1, { message: "minPartySize must be at least 1" }).max(10000, { message: "minPartySize must be at most 10,000" }).nullable().optional(),
  depositPerGuestCents: z.number({ required_error: "depositPerGuestCents is required", invalid_type_error: "depositPerGuestCents must be a whole number of cents" }).finite({ message: "depositPerGuestCents must be a whole number of cents" }).int({ message: "depositPerGuestCents must be a whole number of cents" }).min(0, { message: "depositPerGuestCents must be at least $0.00" }).max(1000000, { message: "depositPerGuestCents must be at most $10,000.00" }).nullable().optional(),
  depositPartyThreshold: z.number({ required_error: "depositPartyThreshold is required", invalid_type_error: "depositPartyThreshold must be a whole number" }).finite({ message: "depositPartyThreshold must be a whole number" }).int({ message: "depositPartyThreshold must be a whole number" }).min(1, { message: "depositPartyThreshold must be at least 1" }).max(10000, { message: "depositPartyThreshold must be at most 10,000" }).nullable().optional(),
  depositAreaSlugs: z.array(z.string({ required_error: "depositAreaSlugs is required", invalid_type_error: "each deposit area slug must be a string" }).max(128, { message: "depositAreaSlugs must be at most 128 characters" }), { required_error: "depositAreaSlugs is required", invalid_type_error: "depositAreaSlugs must be an array of area slugs" }).max(100, { message: "depositAreaSlugs must contain at most 100 entries" }).nullable().optional(),
  graceMinutes: z.number({ required_error: "graceMinutes is required", invalid_type_error: "graceMinutes must be a whole number" }).finite({ message: "graceMinutes must be a whole number" }).int({ message: "graceMinutes must be a whole number" }).min(0, { message: "graceMinutes must be at least 0" }).max(240, { message: "graceMinutes must be at most 240" }).nullable().optional(),
  slotIntervalMinutes: z.number({ required_error: "slotIntervalMinutes is required", invalid_type_error: "slotIntervalMinutes must be a whole number" }).finite({ message: "slotIntervalMinutes must be a whole number" }).int({ message: "slotIntervalMinutes must be a whole number" }).min(5, { message: "slotIntervalMinutes must be at least 5" }).max(120, { message: "slotIntervalMinutes must be at most 120" }).nullable().optional(),
  defaultDurationMinutes: z.number({ required_error: "defaultDurationMinutes is required", invalid_type_error: "defaultDurationMinutes must be a whole number" }).finite({ message: "defaultDurationMinutes must be a whole number" }).int({ message: "defaultDurationMinutes must be a whole number" }).min(15, { message: "defaultDurationMinutes must be at least 15" }).max(600, { message: "defaultDurationMinutes must be at most 600" }).nullable().optional(),
  waitlistHoldMinutes: z.number({ required_error: "waitlistHoldMinutes is required", invalid_type_error: "waitlistHoldMinutes must be a whole number" }).finite({ message: "waitlistHoldMinutes must be a whole number" }).int({ message: "waitlistHoldMinutes must be a whole number" }).min(1, { message: "waitlistHoldMinutes must be at least 1" }).max(10080, { message: "waitlistHoldMinutes must be at most 10,080" }).nullable().optional(),
  waitlistExtensionMinutes: z.number({ required_error: "waitlistExtensionMinutes is required", invalid_type_error: "waitlistExtensionMinutes must be a whole number" }).finite({ message: "waitlistExtensionMinutes must be a whole number" }).int({ message: "waitlistExtensionMinutes must be a whole number" }).min(0, { message: "waitlistExtensionMinutes must be at least 0" }).max(10080, { message: "waitlistExtensionMinutes must be at most 10,080" }).nullable().optional(),
  dressCode: z.string({ required_error: "dressCode is required", invalid_type_error: "dressCode must be a string" }).max(500, { message: "dressCode must be at most 500 characters" }).nullable().optional(),
  childrenPolicy: z.string({ required_error: "childrenPolicy is required", invalid_type_error: "childrenPolicy must be a string" }).max(500, { message: "childrenPolicy must be at most 500 characters" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const cancellationPolicySchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  freeCancelHours: z.number({ required_error: "freeCancelHours is required", invalid_type_error: "freeCancelHours must be a whole number" }).finite({ message: "freeCancelHours must be a whole number" }).int({ message: "freeCancelHours must be a whole number" }).min(0, { message: "freeCancelHours must be at least 0" }).max(720, { message: "freeCancelHours must be at most 720" }).nullable().optional(),
  lateCancelFeeCents: z.number({ required_error: "lateCancelFeeCents is required", invalid_type_error: "lateCancelFeeCents must be a whole number of cents" }).finite({ message: "lateCancelFeeCents must be a whole number of cents" }).int({ message: "lateCancelFeeCents must be a whole number of cents" }).min(0, { message: "lateCancelFeeCents must be at least $0.00" }).max(1000000, { message: "lateCancelFeeCents must be at most $10,000.00" }).nullable().optional(),
  noShowForfeitsDeposit: z.boolean({ required_error: "noShowForfeitsDeposit is required", invalid_type_error: "noShowForfeitsDeposit must be true or false" }).nullable().optional(),
  noShowFeeCents: z.number({ required_error: "noShowFeeCents is required", invalid_type_error: "noShowFeeCents must be a whole number of cents" }).finite({ message: "noShowFeeCents must be a whole number of cents" }).int({ message: "noShowFeeCents must be a whole number of cents" }).min(0, { message: "noShowFeeCents must be at least $0.00" }).max(1000000, { message: "noShowFeeCents must be at most $10,000.00" }).nullable().optional(),
  policyText: z.string({ required_error: "policyText is required", invalid_type_error: "policyText must be a string" }).max(5000, { message: "policyText must be at most 5,000 characters" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const createTaxSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  rateMilliPercent: z.number({ required_error: "rateMilliPercent is required", invalid_type_error: "rateMilliPercent must be a whole number (8875 = 8.875%)" }).finite({ message: "rateMilliPercent must be a whole number (8875 = 8.875%)" }).int({ message: "rateMilliPercent must be a whole number (8875 = 8.875%)" }).min(0, { message: "rateMilliPercent must be at least 0" }).max(100000, { message: "rateMilliPercent must be at most 100,000 (100%)" }),
  appliesTo: z.array(z.string({ required_error: "appliesTo is required", invalid_type_error: "each appliesTo entry must be a string" }).max(64, { message: "appliesTo must be at most 64 characters" }), { required_error: "appliesTo is required", invalid_type_error: "appliesTo must be an array of strings" }).max(20, { message: "appliesTo must contain at most 20 entries" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  effectiveFrom: z.string({ required_error: "effectiveFrom is required", invalid_type_error: "effectiveFrom must be a string" }).max(40, { message: "effectiveFrom must be at most 40 characters" }).nullable().optional(),
  effectiveTo: z.string({ required_error: "effectiveTo is required", invalid_type_error: "effectiveTo must be a string" }).max(40, { message: "effectiveTo must be at most 40 characters" }).nullable().optional(),
});

export const updateTaxSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  rateMilliPercent: z.number({ required_error: "rateMilliPercent is required", invalid_type_error: "rateMilliPercent must be a whole number (8875 = 8.875%)" }).finite({ message: "rateMilliPercent must be a whole number (8875 = 8.875%)" }).int({ message: "rateMilliPercent must be a whole number (8875 = 8.875%)" }).min(0, { message: "rateMilliPercent must be at least 0" }).max(100000, { message: "rateMilliPercent must be at most 100,000 (100%)" }).nullable().optional(),
  appliesTo: z.array(z.string({ required_error: "appliesTo is required", invalid_type_error: "each appliesTo entry must be a string" }).max(64, { message: "appliesTo must be at most 64 characters" }), { required_error: "appliesTo is required", invalid_type_error: "appliesTo must be an array of strings" }).max(20, { message: "appliesTo must contain at most 20 entries" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  effectiveFrom: z.string({ required_error: "effectiveFrom is required", invalid_type_error: "effectiveFrom must be a string" }).max(40, { message: "effectiveFrom must be at most 40 characters" }).nullable().optional(),
  effectiveTo: z.string({ required_error: "effectiveTo is required", invalid_type_error: "effectiveTo must be a string" }).max(40, { message: "effectiveTo must be at most 40 characters" }).nullable().optional(),
});

export const createFeeSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  key: z.string({ required_error: "key is required", invalid_type_error: "key must be a string" }).max(80, { message: "key must be at most 80 characters" }).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "key must use lowercase letters, numbers and single hyphens" }),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  type: enumSchema(["FIXED", "PERCENT"] as const, "type must be FIXED or PERCENT").nullable().optional(),
  amountCents: z.number({ required_error: "amountCents is required", invalid_type_error: "amountCents must be a whole number of cents" }).finite({ message: "amountCents must be a whole number of cents" }).int({ message: "amountCents must be a whole number of cents" }).min(0, { message: "amountCents must be at least $0.00" }).max(1000000, { message: "amountCents must be at most $10,000.00" }).nullable().optional(),
  percentMilli: z.number({ required_error: "percentMilli is required", invalid_type_error: "percentMilli must be a whole number (2500 = 2.5%)" }).finite({ message: "percentMilli must be a whole number (2500 = 2.5%)" }).int({ message: "percentMilli must be a whole number (2500 = 2.5%)" }).min(0, { message: "percentMilli must be at least 0" }).max(100000, { message: "percentMilli must be at most 100,000 (100%)" }).nullable().optional(),
  appliesTo: z.array(z.string({ required_error: "appliesTo is required", invalid_type_error: "each appliesTo entry must be a string" }).max(64, { message: "appliesTo must be at most 64 characters" }), { required_error: "appliesTo is required", invalid_type_error: "appliesTo must be an array of strings" }).max(20, { message: "appliesTo must contain at most 20 entries" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const updateFeeSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  type: enumSchema(["FIXED", "PERCENT"] as const, "type must be FIXED or PERCENT").nullable().optional(),
  amountCents: z.number({ required_error: "amountCents is required", invalid_type_error: "amountCents must be a whole number of cents" }).finite({ message: "amountCents must be a whole number of cents" }).int({ message: "amountCents must be a whole number of cents" }).min(0, { message: "amountCents must be at least $0.00" }).max(1000000, { message: "amountCents must be at most $10,000.00" }).nullable().optional(),
  percentMilli: z.number({ required_error: "percentMilli is required", invalid_type_error: "percentMilli must be a whole number (2500 = 2.5%)" }).finite({ message: "percentMilli must be a whole number (2500 = 2.5%)" }).int({ message: "percentMilli must be a whole number (2500 = 2.5%)" }).min(0, { message: "percentMilli must be at least 0" }).max(100000, { message: "percentMilli must be at most 100,000 (100%)" }).nullable().optional(),
  appliesTo: z.array(z.string({ required_error: "appliesTo is required", invalid_type_error: "each appliesTo entry must be a string" }).max(64, { message: "appliesTo must be at most 64 characters" }), { required_error: "appliesTo is required", invalid_type_error: "appliesTo must be an array of strings" }).max(20, { message: "appliesTo must contain at most 20 entries" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const createDiningAreaSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"dining-room\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  capacity: z.number({ required_error: "capacity is required", invalid_type_error: "capacity must be a whole number of seats" }).finite({ message: "capacity must be a whole number of seats" }).int({ message: "capacity must be a whole number of seats" }).min(1, { message: "capacity must be at least 1" }).max(1000, { message: "capacity must be at most 1,000" }),
  requiresDeposit: z.boolean({ required_error: "requiresDeposit is required", invalid_type_error: "requiresDeposit must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const updateDiningAreaSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"dining-room\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  capacity: z.number({ required_error: "capacity is required", invalid_type_error: "capacity must be a whole number of seats" }).finite({ message: "capacity must be a whole number of seats" }).int({ message: "capacity must be a whole number of seats" }).min(1, { message: "capacity must be at least 1" }).max(1000, { message: "capacity must be at most 1,000" }).nullable().optional(),
  requiresDeposit: z.boolean({ required_error: "requiresDeposit is required", invalid_type_error: "requiresDeposit must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const createTableSchema = strictObject({
  areaId: z.string({ required_error: "areaId is required", invalid_type_error: "areaId must be a string" }).min(1, { message: "areaId is required" }).max(60, { message: "areaId must be at most 60 characters" }),
  label: z.string({ required_error: "label is required", invalid_type_error: "label must be a string" }).min(1, { message: "label is required" }).max(40, { message: "label must be at most 40 characters" }),
  seats: z.number({ required_error: "seats is required", invalid_type_error: "seats must be a whole number" }).finite({ message: "seats must be a whole number" }).int({ message: "seats must be a whole number" }).min(1, { message: "seats must be at least 1" }).max(50, { message: "seats must be at most 50" }),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  isCombinable: z.boolean({ required_error: "isCombinable is required", invalid_type_error: "isCombinable must be true or false" }).nullable().optional(),
  minSeats: z.number({ required_error: "minSeats is required", invalid_type_error: "minSeats must be a whole number" }).finite({ message: "minSeats must be a whole number" }).int({ message: "minSeats must be a whole number" }).min(1, { message: "minSeats must be at least 1" }).max(10000, { message: "minSeats must be at most 10,000" }).nullable().optional(),
  maxSeats: z.number({ required_error: "maxSeats is required", invalid_type_error: "maxSeats must be a whole number" }).finite({ message: "maxSeats must be a whole number" }).int({ message: "maxSeats must be a whole number" }).min(1, { message: "maxSeats must be at least 1" }).max(10000, { message: "maxSeats must be at most 10,000" }).nullable().optional(),
});

export const updateTableSchema = strictObject({
  areaId: z.string({ required_error: "areaId is required", invalid_type_error: "areaId must be a string" }).min(1, { message: "areaId must not be empty" }).max(60, { message: "areaId must be at most 60 characters" }).nullable().optional(),
  label: z.string({ required_error: "label is required", invalid_type_error: "label must be a string" }).min(1, { message: "label must not be empty" }).max(40, { message: "label must be at most 40 characters" }).nullable().optional(),
  seats: z.number({ required_error: "seats is required", invalid_type_error: "seats must be a whole number" }).finite({ message: "seats must be a whole number" }).int({ message: "seats must be a whole number" }).min(1, { message: "seats must be at least 1" }).max(50, { message: "seats must be at most 50" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  isCombinable: z.boolean({ required_error: "isCombinable is required", invalid_type_error: "isCombinable must be true or false" }).nullable().optional(),
  minSeats: z.number({ required_error: "minSeats is required", invalid_type_error: "minSeats must be a whole number" }).finite({ message: "minSeats must be a whole number" }).int({ message: "minSeats must be a whole number" }).min(1, { message: "minSeats must be at least 1" }).max(10000, { message: "minSeats must be at most 10,000" }).nullable().optional(),
  maxSeats: z.number({ required_error: "maxSeats is required", invalid_type_error: "maxSeats must be a whole number" }).finite({ message: "maxSeats must be a whole number" }).int({ message: "maxSeats must be a whole number" }).min(1, { message: "maxSeats must be at least 1" }).max(10000, { message: "maxSeats must be at most 10,000" }).nullable().optional(),
});

export const createTableCombinationSchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
  areaId: z.string({ required_error: "areaId is required", invalid_type_error: "areaId must be a string" }).max(60, { message: "areaId must be at most 60 characters" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  minParty: z.number({ required_error: "minParty is required", invalid_type_error: "minParty must be a whole number" }).finite({ message: "minParty must be a whole number" }).int({ message: "minParty must be a whole number" }).min(1, { message: "minParty must be at least 1" }).max(10000, { message: "minParty must be at most 10,000" }).nullable().optional(),
  maxParty: z.number({ required_error: "maxParty is required", invalid_type_error: "maxParty must be a whole number" }).finite({ message: "maxParty must be a whole number" }).int({ message: "maxParty must be a whole number" }).min(1, { message: "maxParty must be at least 1" }).max(100, { message: "maxParty must be at most 100" }),
  tableIds: z.array(z.string({ required_error: "tableIds is required", invalid_type_error: "each tableId must be a string" }).max(128, { message: "tableIds must be at most 128 characters" }), { required_error: "tableIds is required", invalid_type_error: "tableIds must be an array of table ids" }).max(100, { message: "tableIds must contain at most 100 entries" }),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const updateTableCombinationSchema = strictObject({
  areaId: z.string({ required_error: "areaId is required", invalid_type_error: "areaId must be a string" }).max(60, { message: "areaId must be at most 60 characters" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  minParty: z.number({ required_error: "minParty is required", invalid_type_error: "minParty must be a whole number" }).finite({ message: "minParty must be a whole number" }).int({ message: "minParty must be a whole number" }).min(1, { message: "minParty must be at least 1" }).max(10000, { message: "minParty must be at most 10,000" }).nullable().optional(),
  maxParty: z.number({ required_error: "maxParty is required", invalid_type_error: "maxParty must be a whole number" }).finite({ message: "maxParty must be a whole number" }).int({ message: "maxParty must be a whole number" }).min(1, { message: "maxParty must be at least 1" }).max(100, { message: "maxParty must be at most 100" }).nullable().optional(),
  tableIds: z.array(z.string({ required_error: "tableIds is required", invalid_type_error: "each tableId must be a string" }).max(128, { message: "tableIds must be at most 128 characters" }), { required_error: "tableIds is required", invalid_type_error: "tableIds must be an array of table ids" }).max(100, { message: "tableIds must contain at most 100 entries" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(1000000, { message: "sortOrder must be at most 1,000,000" }).nullable().optional(),
});

export const availabilityDataQuerySchema = strictObject({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).optional(),
  partySize: z.preprocess((v) => (typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v.trim()) : v), z.number({ required_error: "partySize is required", invalid_type_error: "partySize must be a whole number" }).finite({ message: "partySize must be a whole number" }).int({ message: "partySize must be a whole number" }).min(1, { message: "partySize must be at least 1" }).max(100, { message: "partySize must be at most 100" })).optional(),
});

export const locationScopedQuerySchema = listQuerySchema({
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).optional(),
});

export const tablesListQuerySchema = listQuerySchema({
  areaId: z.string({ required_error: "areaId is required", invalid_type_error: "areaId must be a string" }).max(60, { message: "areaId must be at most 60 characters" }).optional(),
});

/** Direct ListQueryDto routes (pagination + sort/search only). */
export const plainListQuerySchema = listQuerySchema({});
