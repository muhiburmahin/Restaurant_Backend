import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';
import {
  PAYMENT_PURPOSE_VALUES,
  PAYMENT_STATUS_VALUES,
} from '../payments/payments.dto';

/**
 * Enquiries response DTOs (round 24D) — OpenAPI documentation of the
 * exact shapes returned by EnquiriesService /
 * EnquiriesCatalogueService. Documentation only. Catalogue rows are
 * full Prisma rows; admin catalogue rows add referenceCount.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS = '2026-12-18T00:00:00.000Z';

export const ENQUIRY_TYPE_VALUES = [
  'PRIVATE_DINING',
  'CATERING',
  'EVENT_HOSTING',
  'CORPORATE_GIFT',
  'MEDIA_PRESS',
  'CONTACT',
] as const;

export const ENQUIRY_STATUS_VALUES = [
  'NEW',
  'CONTACTED',
  'QUOTED',
  'BOOKED',
  'LOST',
  'SPAM',
  'ARCHIVED',
] as const;

const PAYMENT_PROVIDER_VALUES = [
  'STRIPE',
  'CASH',
  'CARD_AT_COUNTER',
  'GIFT_CARD',
  'LOYALTY_POINTS',
  'STUB_DEMO',
] as const;

/** Full Suite row (public list = active only; admin adds referenceCount). */
export class SuiteResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true }) locationId!: string | null;
  @ApiProperty({ example: 'hearth-suite' }) slug!: string;
  @ApiProperty({ example: 'Hearth Suite' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true }) description!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) imageUrl!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) imageAlt!: string | null;
  @ApiProperty({ type: 'integer', example: 14 }) seatedCapacity!: number;
  @ApiProperty({ type: 'integer', example: 25 }) standingCapacity!: number;
  @ApiProperty({ type: 'string', nullable: true, example: '3 hours' }) hoursLabel!: string | null;
  @ApiProperty({ type: 'integer', example: 150000 }) minimumSpendCents!: number;
  @ApiProperty({ type: 'integer', example: 25000 }) roomFeeCents!: number;
  @ApiProperty({ type: [String], example: ['Private bar'] }) features!: string[];
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) deletedAt!: string | null;
}

/** Full SetMenu row. */
export class SetMenuResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Oak tasting menu' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true }) description!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) coursesSummary!: string | null;
  @ApiProperty({ type: 'integer', example: 8500 }) pricePerPersonCents!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: 4500, description: 'Null = wine pairing not offered' }) winePairingCents!: number | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) deletedAt!: string | null;
}

/** Full CateringPackage row. */
export class CateringPackageResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Family-style drop-off' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true }) description!: string | null;
  @ApiProperty({ example: 'DROP_OFF', description: 'Open string (DROP_OFF / FULL_SERVICE by convention)' }) serviceStyle!: string;
  @ApiProperty({ type: 'integer', example: 4200 }) pricePerPersonCents!: number;
  @ApiProperty({ type: 'integer', example: 10 }) minimumGuests!: number;
  @ApiProperty({ type: [String], example: ['Chafing dishes'] }) includes!: string[];
  @ApiProperty({ example: false }) isPopular!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) deletedAt!: string | null;
}

/** Full EnquiryAddOn row (estimator add-on). */
export class EnquiryAddOnResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'raw-bar' }) slug!: string;
  @ApiProperty({ example: 'Raw bar' }) name!: string;
  @ApiProperty({ type: [String], enum: ENQUIRY_TYPE_VALUES, example: ['PRIVATE_DINING'] }) appliesTo!: Array<(typeof ENQUIRY_TYPE_VALUES)[number]>;
  @ApiProperty({ type: 'integer', example: 1800, description: 'Flat, or per-person when isPerPerson' }) priceCents!: number;
  @ApiProperty({ example: true }) isPerPerson!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
}

/** Admin catalogue rows: full row + enquiry reference count. */
export class AdminSuiteResponseDto extends SuiteResponseDto {
  @ApiProperty({ type: 'integer', example: 3, description: 'Enquiries referencing this suite (0 on create)' }) referenceCount!: number;
}
export class AdminSetMenuResponseDto extends SetMenuResponseDto {
  @ApiProperty({ type: 'integer', example: 3 }) referenceCount!: number;
}
export class AdminCateringPackageResponseDto extends CateringPackageResponseDto {
  @ApiProperty({ type: 'integer', example: 3 }) referenceCount!: number;
}
export class AdminEnquiryAddOnResponseDto extends EnquiryAddOnResponseDto {
  @ApiProperty({ type: 'integer', example: 3, description: 'Enquiries whose addOnSlugs contain this slug' }) referenceCount!: number;
}

export class AdminSuiteListResponseDto {
  @ApiProperty({ type: [AdminSuiteResponseDto] }) items!: AdminSuiteResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}
export class AdminSetMenuListResponseDto {
  @ApiProperty({ type: [AdminSetMenuResponseDto] }) items!: AdminSetMenuResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}
export class AdminCateringPackageListResponseDto {
  @ApiProperty({ type: [AdminCateringPackageResponseDto] }) items!: AdminCateringPackageResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}
export class AdminEnquiryAddOnListResponseDto {
  @ApiProperty({ type: [AdminEnquiryAddOnResponseDto] }) items!: AdminEnquiryAddOnResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/**
 * data of DELETE admin catalogue rows (suite/set-menu/package/add-on):
 * hard-deleted when unreferenced, otherwise deactivated — isActive is
 * present only on the deactivated branch.
 */
export class CatalogueDeleteResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: true, description: 'False when enquiries reference the row (deactivated instead)' }) deleted!: boolean;
  @ApiProperty({ example: false }) deactivated!: boolean;
  @ApiPropertyOptional({ enum: [false], example: false, description: 'Present only when deactivated' }) isActive?: false;
  @ApiProperty({ type: 'integer', example: 0 }) referenceCount!: number;
}

/** data of GET /public/private-dining (active rows, sortOrder asc). */
export class PrivateDiningDataResponseDto {
  @ApiProperty({ type: [SuiteResponseDto] }) suites!: SuiteResponseDto[];
  @ApiProperty({ type: [SetMenuResponseDto] }) setMenus!: SetMenuResponseDto[];
  @ApiProperty({ type: [EnquiryAddOnResponseDto], description: 'Add-ons applying to PRIVATE_DINING' }) addOns!: EnquiryAddOnResponseDto[];
}

/** data of GET /public/catering (active rows, sortOrder asc). */
export class CateringDataResponseDto {
  @ApiProperty({ type: [CateringPackageResponseDto] }) packages!: CateringPackageResponseDto[];
  @ApiProperty({ type: [EnquiryAddOnResponseDto], description: 'Add-ons applying to CATERING' }) addOns!: EnquiryAddOnResponseDto[];
}

/** One priced add-on line inside an estimate. */
export class EstimateAddOnLineDto {
  @ApiProperty({ example: 'raw-bar' }) slug!: string;
  @ApiProperty({ example: 'Raw bar' }) name!: string;
  @ApiProperty({ type: 'integer', example: 25200 }) totalCents!: number;
}

/** Estimator maths result (computeEstimate); all money in cents. */
export class EnquiryEstimateDto {
  @ApiProperty({ type: 'integer', example: 14 }) guests!: number;
  @ApiProperty({ type: 'integer', example: 8500 }) perPersonCents!: number;
  @ApiProperty({ type: 'integer', example: 119000 }) foodAndBeverageCents!: number;
  @ApiProperty({ type: [EstimateAddOnLineDto] }) addOns!: EstimateAddOnLineDto[];
  @ApiProperty({ type: 'integer', example: 25200 }) addOnsTotalCents!: number;
  @ApiProperty({ type: 'integer', example: 25000 }) roomFeeCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) serviceFeePercent!: number;
  @ApiProperty({ type: 'integer', example: 0 }) serviceFeeCents!: number;
  @ApiProperty({ type: 'integer', example: 169200 }) subtotalCents!: number;
  @ApiProperty({ type: 'integer', example: 150000 }) minimumSpendCents!: number;
  @ApiProperty({ type: 'integer', example: 0 }) minimumSpendShortfallCents!: number;
  @ApiProperty({ type: 'integer', example: 169200 }) estimatedTotalCents!: number;
  @ApiProperty({ type: 'integer', example: 25 }) depositPercent!: number;
  @ApiProperty({ type: 'integer', example: 42300 }) depositCents!: number;
  @ApiProperty({ example: 'per-person × guests + add-ons + room fee + 0% service fee, subject to the minimum spend; deposit 25% of the estimated total. Final quote after enquiry.' }) formula!: string;
}

/** data of POST /public/enquiries/estimate. */
export class EstimateResponseDto extends EnquiryEstimateDto {
  @ApiProperty({ type: 'string', nullable: true, example: 'Oak tasting menu', description: 'Set-menu or catering-package name' }) packageName!: string | null;
}

/** data of POST /public/enquiries (201). estimate is null when the enquiry carried no priceable selection. */
export class CreateEnquiryResponseDto {
  @ApiProperty({ example: 'EO-PD-1001-X7K2', description: 'Human reference code' }) reference!: string;
  @ApiProperty({ enum: ENQUIRY_TYPE_VALUES, example: 'PRIVATE_DINING' }) type!: (typeof ENQUIRY_TYPE_VALUES)[number];
  @ApiProperty({ enum: ENQUIRY_STATUS_VALUES, example: 'NEW' }) status!: (typeof ENQUIRY_STATUS_VALUES)[number];
  @ApiProperty({ type: EstimateResponseDto, nullable: true }) estimate!: EstimateResponseDto | null;
  @ApiProperty({ example: 'We reply within 4 hours.' }) replyPromise!: string;
  @ApiProperty({ type: [String] }) nextSteps!: string[];
}

/** Enquiry config (GET/PATCH /admin/enquiries/config). */
export class EnquiriesConfigResponseDto {
  @ApiProperty({ type: 'integer', example: 25 }) depositPercent!: number;
  @ApiProperty({ type: 'integer', example: 18 }) cateringServiceFeePercent!: number;
  @ApiProperty({ type: 'integer', example: 4 }) slaHours!: number;
}

/** Assignee projection inside admin enquiry views. */
export class EnquiryAssigneeDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Alex' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Morgan' }) lastName!: string | null;
  @ApiProperty({ format: 'email', example: 'host@example.com' }) email!: string;
}

/** Suite projection inside the admin enquiry list. */
export class EnquirySuiteSummaryDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Hearth Suite' }) name!: string;
}

/**
 * Full Enquiry row + SLA fields (withSla). estimate is the stored
 * estimator snapshot (EnquiryEstimateDto + packageName) or null.
 */
export class EnquiryAdminViewDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-PD-1001-X7K2' }) code!: string;
  @ApiProperty({ enum: ENQUIRY_TYPE_VALUES, example: 'PRIVATE_DINING' }) type!: (typeof ENQUIRY_TYPE_VALUES)[number];
  @ApiProperty({ enum: ENQUIRY_STATUS_VALUES, example: 'NEW' }) status!: (typeof ENQUIRY_STATUS_VALUES)[number];
  @ApiProperty({ example: 'Jordan Lee' }) guestName!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) guestEmail!: string;
  @ApiProperty({ type: 'string', nullable: true }) guestPhone!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) companyName!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) eventDate!: string | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 14 }) guests!: number | null;
  @ApiProperty({ type: 'string', nullable: true }) occasion!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) budgetRange!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) suiteId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Set-menu / catering-package name snapshot' }) packageName!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) setMenuId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) cateringPackageId!: string | null;
  @ApiProperty({ type: [String], example: ['raw-bar'] }) addOnSlugs!: string[];
  @ApiProperty({ type: 'string', nullable: true }) venueArea!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) dietaryNote!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) message!: string | null;
  @ApiProperty({ type: EnquiryEstimateDto, nullable: true, description: 'Stored estimator snapshot (may also carry packageName from creation); null when never estimated/quoted' }) estimate!: EnquiryEstimateDto | null;
  @ApiProperty({ type: 'integer', nullable: true }) quoteTotalCents!: number | null;
  @ApiProperty({ type: 'integer', nullable: true }) depositDueCents!: number | null;
  @ApiProperty({ type: 'string', nullable: true }) assignedToId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'price' }) lostReason!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) firstReplyAt!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
  @ApiProperty({ type: 'integer', example: 1 }) version!: number;
  @ApiProperty({ format: 'date-time', example: TS, description: 'createdAt + slaHours' }) slaDueAt!: string;
  @ApiProperty({ type: 'integer', example: 4 }) slaHours!: number;
  @ApiProperty({ example: false, description: 'Awaiting first reply past slaDueAt' }) isOverdue!: boolean;
  @ApiProperty({ type: 'integer', example: 35 }) elapsedMinutes!: number;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Null until first reply' }) firstReplyMinutes!: number | null;
}

/** Admin list item: enquiry view + suite/assignee projections. */
export class EnquiryListItemDto extends EnquiryAdminViewDto {
  @ApiProperty({ type: EnquirySuiteSummaryDto, nullable: true }) suite!: EnquirySuiteSummaryDto | null;
  @ApiProperty({ type: EnquiryAssigneeDto, nullable: true }) assignedTo!: EnquiryAssigneeDto | null;
}

/** data of GET /admin/enquiries. statusCounts omits statuses with no rows. */
export class EnquiryListResponseDto {
  @ApiProperty({ type: [EnquiryListItemDto] }) items!: EnquiryListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, example: { NEW: 3, QUOTED: 1 }, description: 'Count per status across all enquiries (unfiltered); absent = 0' }) statusCounts!: Record<string, number>;
}

/** Payment row inside enquiry detail (providerMeta stripped). */
export class EnquiryPaymentDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: PAYMENT_PURPOSE_VALUES, example: 'ENQUIRY_DEPOSIT' }) purpose!: (typeof PAYMENT_PURPOSE_VALUES)[number];
  @ApiProperty({ enum: PAYMENT_PROVIDER_VALUES, example: 'STRIPE' }) provider!: (typeof PAYMENT_PROVIDER_VALUES)[number];
  @ApiProperty({ enum: PAYMENT_STATUS_VALUES, example: 'PENDING' }) status!: (typeof PAYMENT_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 42300 }) amountCents!: number;
  @ApiProperty({ example: 'usd' }) currency!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Provider reference (Stripe PaymentIntent id)' }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) reservationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) giftCardId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) eventBookingId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) enquiryId!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
}

/** data of GET /admin/enquiries/:id (full suite row + payments). */
export class EnquiryDetailResponseDto extends EnquiryAdminViewDto {
  @ApiProperty({ type: SuiteResponseDto, nullable: true }) suite!: SuiteResponseDto | null;
  @ApiProperty({ type: EnquiryAssigneeDto, nullable: true }) assignedTo!: EnquiryAssigneeDto | null;
  @ApiProperty({ type: [EnquiryPaymentDto] }) payments!: EnquiryPaymentDto[];
}

/** data of POST /admin/enquiries/:id/quote (201): enquiry view, estimate replaced by the fresh quote maths (no packageName). */
export class QuoteEnquiryResponseDto extends EnquiryAdminViewDto {
  @ApiProperty({ type: EnquiryEstimateDto }) declare estimate: EnquiryEstimateDto;
}
