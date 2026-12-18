import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';
import { USER_STATUS_VALUES } from '../auth/dto/auth-response.dto';
import { DIETARY_TAG_CODE_VALUES } from '../menu/dto/public-response.dto';
import {
  ORDER_STATUS_VALUES,
  ORDER_TYPE_VALUES,
} from '../orders/orders.dto';
import { PAYMENT_STATUS_VALUES } from '../payments/payments.dto';
import { RESERVATION_STATUS_VALUES } from '../reservations/reservations.dto';
import {
  LOYALTY_TIER_VALUES,
  LoyaltyTransactionResponseDto,
} from '../loyalty/loyalty-response.dto';
import { CUSTOMER_SEGMENTS } from './customers.dto';

/**
 * Customer response DTOs (round 23A) — OpenAPI documentation of the
 * exact shapes returned by CustomersAdmin / CustomersPreferences /
 * CustomersPrivacy. Documentation only. Enum values mirror
 * prisma/schema.prisma, reused from sibling DTO files where they
 * already exist. Profile / consent / loyalty-transaction rows are
 * returned verbatim (full Prisma rows, timestamps included).
 *
 * Data export is the one deliberate exception to field-for-field:
 * its ~20 collections are full rows of models owned by other
 * modules, so they are documented as arrays of row objects (the
 * selected-field collections name their fields) while the customer
 * block, counts and notes are typed exactly.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';

export const CONSENT_TYPE_VALUES = [
  'EMAIL_MARKETING', 'SMS_MARKETING', 'SMS_TRANSACTIONAL',
  'EMAIL_TRANSACTIONAL', 'COOKIES', 'DATA_PROCESSING',
] as const;

/** Full CustomerProfile row. */
export class CustomerProfileResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) userId!: string;
  @ApiProperty({ enum: DIETARY_TAG_CODE_VALUES, isArray: true, example: ['VEGETARIAN'] }) dietaryTags!: Array<(typeof DIETARY_TAG_CODE_VALUES)[number]>;
  @ApiProperty({ type: 'string', nullable: true }) allergenNotes!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) seatingPreference!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) birthday!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) anniversary!: string | null;
  @ApiProperty({ example: false, description: 'SMS marketing consent (opt-in only)' }) consentSms!: boolean;
  @ApiProperty({ example: false, description: 'Email marketing consent (opt-in only)' }) consentEmail!: boolean;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ type: 'string', nullable: true }) adminNotes!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) noShowCount!: number;
  @ApiProperty({ type: 'integer', example: 3 }) visitCount!: number;
  @ApiProperty({ type: 'integer', example: 42000 }) lifetimeSpendCents!: number;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastVisitAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
}

/** Profile subset selected by the admin customer list. */
export class CustomerListProfileResponseDto {
  @ApiProperty({ type: 'integer', example: 3 }) visitCount!: number;
  @ApiProperty({ type: 'integer', example: 42000 }) lifetimeSpendCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) noShowCount!: number;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastVisitAt!: string | null;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ example: false }) consentSms!: boolean;
  @ApiProperty({ example: false }) consentEmail!: boolean;
  @ApiProperty({ type: 'string', nullable: true }) allergenNotes!: string | null;
  @ApiProperty({ enum: DIETARY_TAG_CODE_VALUES, isArray: true, example: [] }) dietaryTags!: Array<(typeof DIETARY_TAG_CODE_VALUES)[number]>;
  @ApiProperty({ type: 'string', nullable: true }) seatingPreference!: string | null;
}

/** Loyalty subset selected by the admin customer list. */
export class CustomerListLoyaltyResponseDto {
  @ApiProperty({ type: 'integer', example: 750 }) pointsBalance!: number;
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) tier!: (typeof LOYALTY_TIER_VALUES)[number];
}

/** Admin customer list item, with computed segment membership. */
export class CustomerListItemResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ example: 'Jordan' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Lee' }) lastName!: string | null;
  @ApiProperty({ enum: USER_STATUS_VALUES, example: 'ACTIVE' }) status!: (typeof USER_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastActiveAt!: string | null;
  @ApiProperty({ type: CustomerListProfileResponseDto, nullable: true }) profile!: CustomerListProfileResponseDto | null;
  @ApiProperty({ type: CustomerListLoyaltyResponseDto, nullable: true }) loyaltyAccount!: CustomerListLoyaltyResponseDto | null;
  @ApiProperty({ enum: CUSTOMER_SEGMENTS, isArray: true, example: ['all', 'repeat'], description: 'Segments this customer belongs to (always includes all)' }) segments!: Array<(typeof CUSTOMER_SEGMENTS)[number]>;
}

/** data of GET /admin/customers. */
export class CustomerListResponseDto {
  @ApiProperty({ type: [CustomerListItemResponseDto] }) items!: CustomerListItemResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** One segment's customer count. */
export class CustomerSegmentCountResponseDto {
  @ApiProperty({ enum: CUSTOMER_SEGMENTS, example: 'repeat' }) segment!: (typeof CUSTOMER_SEGMENTS)[number];
  @ApiProperty({ type: 'integer', example: 42 }) count!: number;
}

/** data of GET /admin/customers/segments (one entry per segment, in segment order). */
export class CustomerSegmentsResponseDto {
  @ApiProperty({ type: [CustomerSegmentCountResponseDto] }) segments!: CustomerSegmentCountResponseDto[];
}

/** data of POST /admin/customers (invited guest record, status INVITED). */
export class CustomerCreatedResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com', description: 'Placeholder address when no email was given' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ example: 'Jordan' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Lee' }) lastName!: string | null;
  @ApiProperty({ enum: USER_STATUS_VALUES, example: 'INVITED' }) status!: (typeof USER_STATUS_VALUES)[number];
}

/** Full ConsentRecord row. */
export class ConsentRecordResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true }) userId!: string | null;
  @ApiProperty({ format: 'email', type: 'string', nullable: true }) email!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) phone!: string | null;
  @ApiProperty({ enum: CONSENT_TYPE_VALUES, example: 'EMAIL_MARKETING' }) type!: (typeof CONSENT_TYPE_VALUES)[number];
  @ApiProperty({ example: true }) granted!: boolean;
  @ApiProperty({ type: 'string', nullable: true, example: 'account-settings' }) source!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) ipAddress!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) userAgent!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) recordedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) withdrawnAt!: string | null;
}

/** Full LoyaltyAccount row plus latest transactions (customer detail). */
export class CustomerDetailLoyaltyResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) userId!: string;
  @ApiProperty({ type: 'integer', example: 750 }) pointsBalance!: number;
  @ApiProperty({ type: 'integer', example: 1600 }) lifetimePoints!: number;
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) tier!: (typeof LOYALTY_TIER_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: [LoyaltyTransactionResponseDto], description: 'Newest first, at most 50' }) transactions!: LoyaltyTransactionResponseDto[];
}

/** Reservation summary inside the customer detail (latest 200). */
export class CustomerDetailReservationResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-RES-1001-X7K2' }) code!: string;
  @ApiProperty({ type: 'integer', example: 4 }) partySize!: number;
  @ApiProperty({ type: 'string', format: 'date-time' }) startsAt!: string;
  @ApiProperty({ enum: RESERVATION_STATUS_VALUES, example: 'COMPLETED' }) status!: (typeof RESERVATION_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true }) occasion!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) allergyNote!: string | null;
}

/** Order summary inside the customer detail (latest 200). */
export class CustomerDetailOrderResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-ORD-1001-X7K2' }) code!: string;
  @ApiProperty({ enum: ORDER_TYPE_VALUES, example: 'PICKUP' }) type!: (typeof ORDER_TYPE_VALUES)[number];
  @ApiProperty({ enum: ORDER_STATUS_VALUES, example: 'COLLECTED' }) status!: (typeof ORDER_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 9146 }) totalCents!: number;
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PAID' }) paymentStatus!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time' }) placedAt!: string;
}

/** data of GET /admin/customers/:id. */
export class CustomerDetailResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ example: 'Jordan' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Lee' }) lastName!: string | null;
  @ApiProperty({ enum: USER_STATUS_VALUES, example: 'ACTIVE' }) status!: (typeof USER_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastLoginAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastActiveAt!: string | null;
  @ApiProperty({ type: CustomerProfileResponseDto, nullable: true }) profile!: CustomerProfileResponseDto | null;
  @ApiProperty({ type: CustomerDetailLoyaltyResponseDto, nullable: true }) loyaltyAccount!: CustomerDetailLoyaltyResponseDto | null;
  @ApiProperty({ type: [ConsentRecordResponseDto], description: 'Newest first, at most 50' }) consentRecords!: ConsentRecordResponseDto[];
  @ApiProperty({ type: [CustomerDetailReservationResponseDto], description: 'Account-linked only, newest first, at most 200' }) reservations!: CustomerDetailReservationResponseDto[];
  @ApiProperty({ type: [CustomerDetailOrderResponseDto], description: 'Account-linked only, newest first, at most 200' }) orders!: CustomerDetailOrderResponseDto[];
}

/** data of PATCH /admin/customers/:id. */
export class CustomerUpdatedResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ example: 'Jordan' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Lee' }) lastName!: string | null;
  @ApiProperty({ type: CustomerProfileResponseDto, description: 'Profile after the update (created on first update if missing)' }) profile!: CustomerProfileResponseDto;
}

/** Identity block inside the account preferences view. */
export class PreferencesUserResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ example: 'Jordan' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Lee' }) lastName!: string | null;
}

/** data of GET /account/preferences (profile auto-created when missing). */
export class MyPreferencesResponseDto {
  @ApiProperty({ type: PreferencesUserResponseDto }) user!: PreferencesUserResponseDto;
  @ApiProperty({ type: CustomerProfileResponseDto }) preferences!: CustomerProfileResponseDto;
}

/** data of PATCH /account/preferences. */
export class UpdatedPreferencesResponseDto {
  @ApiProperty({ type: CustomerProfileResponseDto }) preferences!: CustomerProfileResponseDto;
}

/**
 * data of POST /admin/customers/:id/anonymize and …/delete (same
 * path). scrubbedCounts keys name each scrubbed collection; a
 * resumed run (core scrub already committed) reports the counts
 * from the resumed audit scrub only.
 */
export class AnonymizeCustomerResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: [true], example: true }) anonymized!: true;
  @ApiProperty({ example: false, description: 'True when this call resumed an interrupted anonymize' }) resumed!: boolean;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { profile: 1, orders: 3 },
    description: 'Rows scrubbed per collection (keys vary with what existed)',
  })
  scrubbedCounts!: Record<string, number>;
}

/** Loyalty block inside the data export (selected fields + all transactions). */
export class CustomerExportLoyaltyResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'integer', example: 750 }) pointsBalance!: number;
  @ApiProperty({ type: 'integer', example: 1600 }) lifetimePoints!: number;
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) tier!: (typeof LOYALTY_TIER_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: [LoyaltyTransactionResponseDto], description: 'Complete history (cursor-fetched)' }) transactions!: LoyaltyTransactionResponseDto[];
}

const fullRows = (model: string) => ({
  type: 'array' as const,
  items: { type: 'object' as const, additionalProperties: true },
  description: `Complete ${model} rows (cursor-fetched, secrets never exported)`,
});

const selectedRows = (fields: string) => ({
  type: 'array' as const,
  items: { type: 'object' as const, additionalProperties: true },
  description: `Complete collection (cursor-fetched); each row carries only: ${fields}`,
});

/** Customer block inside the data export. */
export class CustomerExportCustomerResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ example: 'Jordan' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Lee' }) lastName!: string | null;
  @ApiProperty({ enum: USER_STATUS_VALUES, example: 'ACTIVE' }) status!: (typeof USER_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true }) avatarUrl!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) emailVerifiedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastLoginAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastActiveAt!: string | null;
  @ApiProperty({ type: CustomerProfileResponseDto, nullable: true }) profile!: CustomerProfileResponseDto | null;
  @ApiProperty({ type: CustomerExportLoyaltyResponseDto, nullable: true }) loyaltyAccount!: CustomerExportLoyaltyResponseDto | null;
  @ApiProperty({ type: [ConsentRecordResponseDto], description: 'Complete history, matched by account id, email or phone' }) consentRecords!: ConsentRecordResponseDto[];
  @ApiProperty(fullRows('Reservation')) reservations!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('Order')) orders!: Array<Record<string, unknown>>;
}

/** Full per-collection totals inside the data export. */
export class CustomerExportCountsResponseDto {
  @ApiProperty({ type: 'integer', example: 0 }) reservations!: number;
  @ApiProperty({ type: 'integer', example: 0 }) orders!: number;
  @ApiProperty({ type: 'integer', example: 0 }) reviews!: number;
  @ApiProperty({ type: 'integer', example: 0 }) giftCards!: number;
  @ApiProperty({ type: 'integer', example: 0 }) eventBookings!: number;
  @ApiProperty({ type: 'integer', example: 0 }) loyaltyTransactions!: number;
  @ApiProperty({ type: 'integer', example: 0 }) consentRecords!: number;
  @ApiProperty({ type: 'integer', example: 0 }) contactMessages!: number;
  @ApiProperty({ type: 'integer', example: 0 }) reservationGuests!: number;
  @ApiProperty({ type: 'integer', example: 0 }) reservationNotes!: number;
  @ApiProperty({ type: 'integer', example: 0 }) orderItems!: number;
  @ApiProperty({ type: 'integer', example: 0 }) payments!: number;
  @ApiProperty({ type: 'integer', example: 0 }) giftCardTransactions!: number;
  @ApiProperty({ type: 'integer', example: 0 }) giftCardDeliveries!: number;
  @ApiProperty({ type: 'integer', example: 0 }) authSessions!: number;
  @ApiProperty({ type: 'integer', example: 0 }) reviewHelpfulVotes!: number;
  @ApiProperty({ type: 'integer', example: 0 }) newsletterSubscriptions!: number;
  @ApiProperty({ type: 'integer', example: 0 }) jobApplications!: number;
  @ApiProperty({ type: 'integer', example: 0 }) waitlistEntries!: number;
  @ApiProperty({ type: 'integer', example: 0 }) notificationLogs!: number;
  @ApiProperty({ type: 'integer', example: 0 }) enquiries!: number;
}

/**
 * data of GET /admin/customers/:id/data-export — complete personal
 * data export (audited). Collections are full rows of their models;
 * giftCards/payments/authSessions/reviewHelpfulVotes are
 * field-selected so secrets (code/PIN/token hashes) never leave.
 */
export class CustomerDataExportResponseDto {
  @ApiProperty({ type: 'string', format: 'date-time' }) exportedAt!: string;
  @ApiProperty({ type: CustomerExportCustomerResponseDto }) customer!: CustomerExportCustomerResponseDto;
  @ApiProperty(fullRows('Review')) reviews!: Array<Record<string, unknown>>;
  @ApiProperty(selectedRows('id, code, codeLast4, initialAmountCents, balanceCents, status, recipientName, recipientEmail, senderName, message, occasion, deliveryMethod, scheduledAt, buyerEmail, isCorporate, expiresAt, createdAt')) giftCards!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('EventBooking')) eventBookings!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('ContactMessage')) contactMessages!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('ReservationGuest')) reservationGuests!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('ReservationNote')) reservationNotes!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('OrderItem')) orderItems!: Array<Record<string, unknown>>;
  @ApiProperty(selectedRows('id, purpose, provider, status, amountCents, currency, orderId, reservationId, giftCardId, eventBookingId, createdAt')) payments!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('GiftCardTransaction')) giftCardTransactions!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('GiftCardDelivery')) giftCardDeliveries!: Array<Record<string, unknown>>;
  @ApiProperty(selectedRows('id, deviceLabel, userAgent, ipAddress, createdAt, lastUsedAt, expiresAt, revokedAt')) authSessions!: Array<Record<string, unknown>>;
  @ApiProperty(selectedRows('id, reviewId, createdAt')) reviewHelpfulVotes!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('NewsletterSubscriber')) newsletterSubscriptions!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('JobApplication')) jobApplications!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('WaitlistEntry')) waitlistEntries!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('NotificationLog')) notificationLogs!: Array<Record<string, unknown>>;
  @ApiProperty(fullRows('Enquiry')) enquiries!: Array<Record<string, unknown>>;
  @ApiProperty({ type: CustomerExportCountsResponseDto }) counts!: CustomerExportCountsResponseDto;
  @ApiProperty({ type: [String], description: 'Matching rules and completeness notes for the export' }) notes!: string[];
}
