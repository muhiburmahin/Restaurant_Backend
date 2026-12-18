/**
 * Enquiries validation — checks enquiry, estimate, quote and settings
 * requests before they reach the service.
 */
import { z } from 'zod';
import { enumSchema, listQuerySchema, strictObject } from '../../common/validation/zod-helpers';
import { isSafeImageUrl } from '../../common/utils/security.util';
import { SLUG_PATTERN } from '../../common/dto/validators';

/**
 * Round-7 Zod schemas mirroring the enquiries DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const estimateSchema = strictObject({
  type: enumSchema(["PRIVATE_DINING", "CATERING", "EVENT_HOSTING", "CORPORATE_GIFT", "MEDIA_PRESS", "CONTACT"] as const, "type must be one of PRIVATE_DINING, CATERING, EVENT_HOSTING, CORPORATE_GIFT, MEDIA_PRESS, CONTACT"),
  guests: z.number({ required_error: "guests is required", invalid_type_error: "guests must be a whole number" }).finite({ message: "guests must be a whole number" }).int({ message: "guests must be a whole number" }).min(1, { message: "guests must be at least 1" }).max(10000, { message: "guests must be at most 10,000" }),
  suiteId: z.string({ required_error: "suiteId is required", invalid_type_error: "suiteId must be a string" }).max(128, { message: "suiteId must be at most 128 characters" }).nullable().optional(),
  setMenuId: z.string({ required_error: "setMenuId is required", invalid_type_error: "setMenuId must be a string" }).max(128, { message: "setMenuId must be at most 128 characters" }).nullable().optional(),
  winePairing: z.boolean({ required_error: "winePairing is required", invalid_type_error: "winePairing must be true or false" }).nullable().optional(),
  cateringPackageId: z.string({ required_error: "cateringPackageId is required", invalid_type_error: "cateringPackageId must be a string" }).max(128, { message: "cateringPackageId must be at most 128 characters" }).nullable().optional(),
  addOnSlugs: z.array(z.string({ required_error: "addOnSlugs is required", invalid_type_error: "addOnSlugs must be a string" }).max(128, { message: "addOnSlugs must be at most 128 characters" }), { required_error: "addOnSlugs is required", invalid_type_error: "addOnSlugs must be an array" }).max(100, { message: "addOnSlugs must contain at most 100 entries" }).nullable().optional(),
});

export const createEnquirySchema = strictObject({
  type: enumSchema(["PRIVATE_DINING", "CATERING", "EVENT_HOSTING", "CORPORATE_GIFT", "MEDIA_PRESS", "CONTACT"] as const, "type must be one of PRIVATE_DINING, CATERING, EVENT_HOSTING, CORPORATE_GIFT, MEDIA_PRESS, CONTACT"),
  guestName: z.string({ required_error: "guestName is required", invalid_type_error: "guestName must be a string" }).max(120, { message: "guestName must be at most 120 characters" }),
  guestEmail: z.string({ required_error: "guestEmail is required", invalid_type_error: "guestEmail must be a string" }).email({ message: "guestEmail must be a valid email address" }),
  guestPhone: z.string({ required_error: "guestPhone is required", invalid_type_error: "guestPhone must be a string" }).max(30, { message: "guestPhone must be at most 30 characters" }).nullable().optional(),
  companyName: z.string({ required_error: "companyName is required", invalid_type_error: "companyName must be a string" }).max(160, { message: "companyName must be at most 160 characters" }).nullable().optional(),
  eventDate: z.string({ required_error: "eventDate is required", invalid_type_error: "eventDate must be a string" }).max(64, { message: "eventDate must be at most 64 characters" }).nullable().optional(),
  guests: z.number({ required_error: "guests is required", invalid_type_error: "guests must be a whole number" }).finite({ message: "guests must be a whole number" }).int({ message: "guests must be a whole number" }).min(1, { message: "guests must be at least 1" }).max(10000, { message: "guests must be at most 10,000" }).nullable().optional(),
  occasion: z.string({ required_error: "occasion is required", invalid_type_error: "occasion must be a string" }).max(120, { message: "occasion must be at most 120 characters" }).nullable().optional(),
  budgetRange: z.string({ required_error: "budgetRange is required", invalid_type_error: "budgetRange must be a string" }).max(80, { message: "budgetRange must be at most 80 characters" }).nullable().optional(),
  suiteId: z.string({ required_error: "suiteId is required", invalid_type_error: "suiteId must be a string" }).max(128, { message: "suiteId must be at most 128 characters" }).nullable().optional(),
  setMenuId: z.string({ required_error: "setMenuId is required", invalid_type_error: "setMenuId must be a string" }).max(128, { message: "setMenuId must be at most 128 characters" }).nullable().optional(),
  winePairing: z.boolean({ required_error: "winePairing is required", invalid_type_error: "winePairing must be true or false" }).nullable().optional(),
  cateringPackageId: z.string({ required_error: "cateringPackageId is required", invalid_type_error: "cateringPackageId must be a string" }).max(128, { message: "cateringPackageId must be at most 128 characters" }).nullable().optional(),
  addOnSlugs: z.array(z.string({ required_error: "addOnSlugs is required", invalid_type_error: "addOnSlugs must be a string" }).max(128, { message: "addOnSlugs must be at most 128 characters" }), { required_error: "addOnSlugs is required", invalid_type_error: "addOnSlugs must be an array" }).max(100, { message: "addOnSlugs must contain at most 100 entries" }).nullable().optional(),
  venueArea: z.string({ required_error: "venueArea is required", invalid_type_error: "venueArea must be a string" }).max(200, { message: "venueArea must be at most 200 characters" }).nullable().optional(),
  dietaryNote: z.string({ required_error: "dietaryNote is required", invalid_type_error: "dietaryNote must be a string" }).max(1000, { message: "dietaryNote must be at most 1,000 characters" }).nullable().optional(),
  message: z.string({ required_error: "message is required", invalid_type_error: "message must be a string" }).max(5000, { message: "message must be at most 5,000 characters" }).nullable().optional(),
});

export const enquiryQuerySchema = listQuerySchema({
  type: z.string({ required_error: "type is required", invalid_type_error: "type must be a string" }).max(64, { message: "type must be at most 64 characters" }).optional(),
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).optional(),
  assignedToId: z.string({ required_error: "assignedToId is required", invalid_type_error: "assignedToId must be a string" }).max(128, { message: "assignedToId must be at most 128 characters" }).optional(),
  overdue: z.string({ required_error: "overdue is required", invalid_type_error: "overdue must be a string" }).max(64, { message: "overdue must be at most 64 characters" }).optional(),
});

export const updateEnquirySchema = strictObject({
  status: z.string({ required_error: "status is required", invalid_type_error: "status must be a string" }).max(64, { message: "status must be at most 64 characters" }).nullable().optional(),
  assignedToId: z.string({ required_error: "assignedToId is required", invalid_type_error: "assignedToId must be a string" }).max(128, { message: "assignedToId must be at most 128 characters" }).nullable().optional(),
  lostReason: z.string({ required_error: "lostReason is required", invalid_type_error: "lostReason must be a string" }).max(200, { message: "lostReason must be at most 200 characters" }).nullable().optional(),
});

export const quoteSchema = strictObject({
  guests: z.number({ required_error: "guests is required", invalid_type_error: "guests must be a whole number" }).finite({ message: "guests must be a whole number" }).int({ message: "guests must be a whole number" }).min(1, { message: "guests must be at least 1" }).max(10000, { message: "guests must be at most 10,000" }).nullable().optional(),
  perPersonCents: z.number({ required_error: "perPersonCents is required", invalid_type_error: "perPersonCents must be a whole number" }).finite({ message: "perPersonCents must be a whole number" }).int({ message: "perPersonCents must be a whole number" }).min(0, { message: "perPersonCents must be at least $0.00" }).max(100000000, { message: "perPersonCents must be at most $1,000,000.00" }).nullable().optional(),
  roomFeeCents: z.number({ required_error: "roomFeeCents is required", invalid_type_error: "roomFeeCents must be a whole number" }).finite({ message: "roomFeeCents must be a whole number" }).int({ message: "roomFeeCents must be a whole number" }).min(0, { message: "roomFeeCents must be at least $0.00" }).max(100000000, { message: "roomFeeCents must be at most $1,000,000.00" }).nullable().optional(),
  minimumSpendCents: z.number({ required_error: "minimumSpendCents is required", invalid_type_error: "minimumSpendCents must be a whole number" }).finite({ message: "minimumSpendCents must be a whole number" }).int({ message: "minimumSpendCents must be a whole number" }).min(0, { message: "minimumSpendCents must be at least $0.00" }).max(100000000, { message: "minimumSpendCents must be at most $1,000,000.00" }).nullable().optional(),
  serviceFeePercent: z.number({ required_error: "serviceFeePercent is required", invalid_type_error: "serviceFeePercent must be a whole number" }).finite({ message: "serviceFeePercent must be a whole number" }).int({ message: "serviceFeePercent must be a whole number" }).min(0, { message: "serviceFeePercent must be at least 0" }).max(100, { message: "serviceFeePercent must be at most 100" }).nullable().optional(),
  depositPercent: z.number({ required_error: "depositPercent is required", invalid_type_error: "depositPercent must be a whole number" }).finite({ message: "depositPercent must be a whole number" }).int({ message: "depositPercent must be a whole number" }).min(0, { message: "depositPercent must be at least 0" }).max(100, { message: "depositPercent must be at most 100" }).nullable().optional(),
  addOnSlugs: z.array(z.string({ required_error: "addOnSlugs is required", invalid_type_error: "addOnSlugs must be a string" }).max(128, { message: "addOnSlugs must be at most 128 characters" }), { required_error: "addOnSlugs is required", invalid_type_error: "addOnSlugs must be an array" }).max(100, { message: "addOnSlugs must contain at most 100 entries" }).nullable().optional(),
  sendToGuest: z.boolean({ required_error: "sendToGuest is required", invalid_type_error: "sendToGuest must be true or false" }).nullable().optional(),
});

export const enquiriesConfigSchema = strictObject({
  depositPercent: z.number({ required_error: "depositPercent is required", invalid_type_error: "depositPercent must be a whole number" }).finite({ message: "depositPercent must be a whole number" }).int({ message: "depositPercent must be a whole number" }).min(0, { message: "depositPercent must be at least 0" }).max(100, { message: "depositPercent must be at most 100" }).nullable().optional(),
  cateringServiceFeePercent: z.number({ required_error: "cateringServiceFeePercent is required", invalid_type_error: "cateringServiceFeePercent must be a whole number" }).finite({ message: "cateringServiceFeePercent must be a whole number" }).int({ message: "cateringServiceFeePercent must be a whole number" }).min(0, { message: "cateringServiceFeePercent must be at least 0" }).max(100, { message: "cateringServiceFeePercent must be at most 100" }).nullable().optional(),
  slaHours: z.number({ required_error: "slaHours is required", invalid_type_error: "slaHours must be a whole number" }).finite({ message: "slaHours must be a whole number" }).int({ message: "slaHours must be a whole number" }).min(1, { message: "slaHours must be at least 1" }).max(168, { message: "slaHours must be at most 168" }).nullable().optional(),
});

export const createSuiteSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"hearth-suite\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(2000, { message: "description must be at most 2,000 characters" }).nullable().optional(),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(500, { message: "imageUrl must be at most 500 characters" }).refine(isSafeImageUrl, { message: "imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)" }).nullable().optional(),
  imageAlt: z.string({ required_error: "imageAlt is required", invalid_type_error: "imageAlt must be a string" }).max(200, { message: "imageAlt must be at most 200 characters" }).nullable().optional(),
  seatedCapacity: z.number({ required_error: "seatedCapacity is required", invalid_type_error: "seatedCapacity must be a whole number" }).finite({ message: "seatedCapacity must be a whole number" }).int({ message: "seatedCapacity must be a whole number" }).min(1, { message: "seatedCapacity must be at least 1" }).max(10000, { message: "seatedCapacity must be at most 10,000" }),
  standingCapacity: z.number({ required_error: "standingCapacity is required", invalid_type_error: "standingCapacity must be a whole number" }).finite({ message: "standingCapacity must be a whole number" }).int({ message: "standingCapacity must be a whole number" }).min(1, { message: "standingCapacity must be at least 1" }).max(10000, { message: "standingCapacity must be at most 10,000" }),
  hoursLabel: z.string({ required_error: "hoursLabel is required", invalid_type_error: "hoursLabel must be a string" }).max(120, { message: "hoursLabel must be at most 120 characters" }).nullable().optional(),
  minimumSpendCents: z.number({ required_error: "minimumSpendCents is required", invalid_type_error: "minimumSpendCents must be a whole number" }).finite({ message: "minimumSpendCents must be a whole number" }).int({ message: "minimumSpendCents must be a whole number" }).min(0, { message: "minimumSpendCents must be at least $0.00" }).max(10000000, { message: "minimumSpendCents must be at most $100,000.00" }).nullable().optional(),
  roomFeeCents: z.number({ required_error: "roomFeeCents is required", invalid_type_error: "roomFeeCents must be a whole number" }).finite({ message: "roomFeeCents must be a whole number" }).int({ message: "roomFeeCents must be a whole number" }).min(0, { message: "roomFeeCents must be at least $0.00" }).max(10000000, { message: "roomFeeCents must be at most $100,000.00" }).nullable().optional(),
  features: z.array(z.string({ required_error: "features is required", invalid_type_error: "features must be a string" }).max(120, { message: "features must be at most 120 characters" }), { required_error: "features is required", invalid_type_error: "features must be an array" }).max(50, { message: "features must contain at most 50 entries" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
});

export const updateSuiteSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"hearth-suite\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(2000, { message: "description must be at most 2,000 characters" }).nullable().optional(),
  imageUrl: z.string({ required_error: "imageUrl is required", invalid_type_error: "imageUrl must be a string" }).max(500, { message: "imageUrl must be at most 500 characters" }).refine(isSafeImageUrl, { message: "imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)" }).nullable().optional(),
  imageAlt: z.string({ required_error: "imageAlt is required", invalid_type_error: "imageAlt must be a string" }).max(200, { message: "imageAlt must be at most 200 characters" }).nullable().optional(),
  seatedCapacity: z.number({ required_error: "seatedCapacity is required", invalid_type_error: "seatedCapacity must be a whole number" }).finite({ message: "seatedCapacity must be a whole number" }).int({ message: "seatedCapacity must be a whole number" }).min(1, { message: "seatedCapacity must be at least 1" }).max(10000, { message: "seatedCapacity must be at most 10,000" }).nullable().optional(),
  standingCapacity: z.number({ required_error: "standingCapacity is required", invalid_type_error: "standingCapacity must be a whole number" }).finite({ message: "standingCapacity must be a whole number" }).int({ message: "standingCapacity must be a whole number" }).min(1, { message: "standingCapacity must be at least 1" }).max(10000, { message: "standingCapacity must be at most 10,000" }).nullable().optional(),
  hoursLabel: z.string({ required_error: "hoursLabel is required", invalid_type_error: "hoursLabel must be a string" }).max(120, { message: "hoursLabel must be at most 120 characters" }).nullable().optional(),
  minimumSpendCents: z.number({ required_error: "minimumSpendCents is required", invalid_type_error: "minimumSpendCents must be a whole number" }).finite({ message: "minimumSpendCents must be a whole number" }).int({ message: "minimumSpendCents must be a whole number" }).min(0, { message: "minimumSpendCents must be at least $0.00" }).max(10000000, { message: "minimumSpendCents must be at most $100,000.00" }).nullable().optional(),
  roomFeeCents: z.number({ required_error: "roomFeeCents is required", invalid_type_error: "roomFeeCents must be a whole number" }).finite({ message: "roomFeeCents must be a whole number" }).int({ message: "roomFeeCents must be a whole number" }).min(0, { message: "roomFeeCents must be at least $0.00" }).max(10000000, { message: "roomFeeCents must be at most $100,000.00" }).nullable().optional(),
  features: z.array(z.string({ required_error: "features is required", invalid_type_error: "features must be a string" }).max(120, { message: "features must be at most 120 characters" }), { required_error: "features is required", invalid_type_error: "features must be an array" }).max(50, { message: "features must contain at most 50 entries" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
  locationId: z.string({ required_error: "locationId is required", invalid_type_error: "locationId must be a string" }).max(60, { message: "locationId must be at most 60 characters" }).nullable().optional(),
});

export const createSetMenuSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(2000, { message: "description must be at most 2,000 characters" }).nullable().optional(),
  coursesSummary: z.string({ required_error: "coursesSummary is required", invalid_type_error: "coursesSummary must be a string" }).max(500, { message: "coursesSummary must be at most 500 characters" }).nullable().optional(),
  pricePerPersonCents: z.number({ required_error: "pricePerPersonCents is required", invalid_type_error: "pricePerPersonCents must be a whole number" }).finite({ message: "pricePerPersonCents must be a whole number" }).int({ message: "pricePerPersonCents must be a whole number" }).min(0, { message: "pricePerPersonCents must be at least $0.00" }).max(1000000, { message: "pricePerPersonCents must be at most $10,000.00" }),
  winePairingCents: z.number({ required_error: "winePairingCents is required", invalid_type_error: "winePairingCents must be a whole number" }).finite({ message: "winePairingCents must be a whole number" }).int({ message: "winePairingCents must be a whole number" }).min(0, { message: "winePairingCents must be at least $0.00" }).max(1000000, { message: "winePairingCents must be at most $10,000.00" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const updateSetMenuSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(2000, { message: "description must be at most 2,000 characters" }).nullable().optional(),
  coursesSummary: z.string({ required_error: "coursesSummary is required", invalid_type_error: "coursesSummary must be a string" }).max(500, { message: "coursesSummary must be at most 500 characters" }).nullable().optional(),
  pricePerPersonCents: z.number({ required_error: "pricePerPersonCents is required", invalid_type_error: "pricePerPersonCents must be a whole number" }).finite({ message: "pricePerPersonCents must be a whole number" }).int({ message: "pricePerPersonCents must be a whole number" }).min(0, { message: "pricePerPersonCents must be at least $0.00" }).max(1000000, { message: "pricePerPersonCents must be at most $10,000.00" }).nullable().optional(),
  winePairingCents: z.number({ required_error: "winePairingCents is required", invalid_type_error: "winePairingCents must be a whole number" }).finite({ message: "winePairingCents must be a whole number" }).int({ message: "winePairingCents must be a whole number" }).min(0, { message: "winePairingCents must be at least $0.00" }).max(1000000, { message: "winePairingCents must be at most $10,000.00" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const createCateringPackageSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(2000, { message: "description must be at most 2,000 characters" }).nullable().optional(),
  serviceStyle: enumSchema(["DROP_OFF", "FULL_SERVICE"] as const, "serviceStyle must be DROP_OFF or FULL_SERVICE"),
  pricePerPersonCents: z.number({ required_error: "pricePerPersonCents is required", invalid_type_error: "pricePerPersonCents must be a whole number" }).finite({ message: "pricePerPersonCents must be a whole number" }).int({ message: "pricePerPersonCents must be a whole number" }).min(0, { message: "pricePerPersonCents must be at least $0.00" }).max(1000000, { message: "pricePerPersonCents must be at most $10,000.00" }),
  minimumGuests: z.number({ required_error: "minimumGuests is required", invalid_type_error: "minimumGuests must be a whole number" }).finite({ message: "minimumGuests must be a whole number" }).int({ message: "minimumGuests must be a whole number" }).min(1, { message: "minimumGuests must be at least 1" }).max(10000, { message: "minimumGuests must be at most 10,000" }).nullable().optional(),
  includes: z.array(z.string({ required_error: "includes is required", invalid_type_error: "includes must be a string" }).max(120, { message: "includes must be at most 120 characters" }), { required_error: "includes is required", invalid_type_error: "includes must be an array" }).max(50, { message: "includes must contain at most 50 entries" }).nullable().optional(),
  isPopular: z.boolean({ required_error: "isPopular is required", invalid_type_error: "isPopular must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const updateCateringPackageSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  description: z.string({ required_error: "description is required", invalid_type_error: "description must be a string" }).max(2000, { message: "description must be at most 2,000 characters" }).nullable().optional(),
  serviceStyle: enumSchema(["DROP_OFF", "FULL_SERVICE"] as const, "serviceStyle must be DROP_OFF or FULL_SERVICE").nullable().optional(),
  pricePerPersonCents: z.number({ required_error: "pricePerPersonCents is required", invalid_type_error: "pricePerPersonCents must be a whole number" }).finite({ message: "pricePerPersonCents must be a whole number" }).int({ message: "pricePerPersonCents must be a whole number" }).min(0, { message: "pricePerPersonCents must be at least $0.00" }).max(1000000, { message: "pricePerPersonCents must be at most $10,000.00" }).nullable().optional(),
  minimumGuests: z.number({ required_error: "minimumGuests is required", invalid_type_error: "minimumGuests must be a whole number" }).finite({ message: "minimumGuests must be a whole number" }).int({ message: "minimumGuests must be a whole number" }).min(1, { message: "minimumGuests must be at least 1" }).max(10000, { message: "minimumGuests must be at most 10,000" }).nullable().optional(),
  includes: z.array(z.string({ required_error: "includes is required", invalid_type_error: "includes must be a string" }).max(120, { message: "includes must be at most 120 characters" }), { required_error: "includes is required", invalid_type_error: "includes must be an array" }).max(50, { message: "includes must contain at most 50 entries" }).nullable().optional(),
  isPopular: z.boolean({ required_error: "isPopular is required", invalid_type_error: "isPopular must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const createEnquiryAddOnSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"hearth-suite\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name is required" }).max(120, { message: "name must be at most 120 characters" }),
  appliesTo: z.array(enumSchema(["PRIVATE_DINING", "CATERING", "EVENT_HOSTING", "CORPORATE_GIFT", "MEDIA_PRESS", "CONTACT"] as const, "appliesTo must be one of PRIVATE_DINING, CATERING, EVENT_HOSTING, CORPORATE_GIFT, MEDIA_PRESS, CONTACT"), { required_error: "appliesTo is required", invalid_type_error: "appliesTo must be an array" }).min(1, { message: "appliesTo must contain at least 1 entries" }).max(6, { message: "appliesTo must contain at most 6 entries" }),
  priceCents: z.number({ required_error: "priceCents is required", invalid_type_error: "priceCents must be a whole number" }).finite({ message: "priceCents must be a whole number" }).int({ message: "priceCents must be a whole number" }).min(0, { message: "priceCents must be at least $0.00" }).max(1000000, { message: "priceCents must be at most $10,000.00" }),
  isPerPerson: z.boolean({ required_error: "isPerPerson is required", invalid_type_error: "isPerPerson must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});

export const updateEnquiryAddOnSchema = strictObject({
  slug: z.string({ required_error: "slug is required", invalid_type_error: "slug must be a string" }).max(80, { message: "slug must be at most 80 characters" }).regex(SLUG_PATTERN, { message: "slug must use lowercase letters, numbers and single hyphens (for example \"hearth-suite\")" }).nullable().optional(),
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).min(1, { message: "name must not be empty" }).max(120, { message: "name must be at most 120 characters" }).nullable().optional(),
  appliesTo: z.array(enumSchema(["PRIVATE_DINING", "CATERING", "EVENT_HOSTING", "CORPORATE_GIFT", "MEDIA_PRESS", "CONTACT"] as const, "appliesTo must be one of PRIVATE_DINING, CATERING, EVENT_HOSTING, CORPORATE_GIFT, MEDIA_PRESS, CONTACT"), { required_error: "appliesTo is required", invalid_type_error: "appliesTo must be an array" }).min(1, { message: "appliesTo must contain at least 1 entries" }).max(6, { message: "appliesTo must contain at most 6 entries" }).nullable().optional(),
  priceCents: z.number({ required_error: "priceCents is required", invalid_type_error: "priceCents must be a whole number" }).finite({ message: "priceCents must be a whole number" }).int({ message: "priceCents must be a whole number" }).min(0, { message: "priceCents must be at least $0.00" }).max(1000000, { message: "priceCents must be at most $10,000.00" }).nullable().optional(),
  isPerPerson: z.boolean({ required_error: "isPerPerson is required", invalid_type_error: "isPerPerson must be true or false" }).nullable().optional(),
  sortOrder: z.number({ required_error: "sortOrder is required", invalid_type_error: "sortOrder must be a whole number" }).finite({ message: "sortOrder must be a whole number" }).int({ message: "sortOrder must be a whole number" }).min(0, { message: "sortOrder must be at least 0" }).max(100000, { message: "sortOrder must be at most 100,000" }).nullable().optional(),
  isActive: z.boolean({ required_error: "isActive is required", invalid_type_error: "isActive must be true or false" }).nullable().optional(),
});
