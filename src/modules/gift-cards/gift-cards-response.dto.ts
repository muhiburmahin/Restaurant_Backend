import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';

/**
 * Gift-card response DTOs (round 24C) — OpenAPI documentation of the
 * exact shapes returned by the gift-cards purchase / redeem / admin
 * commands. Documentation only.
 *
 * Secret semantics: a card's redemptionCode is shown exactly once,
 * in the issuance response, and is never stored (only its hash is).
 * It is therefore NEVER typed as always-present: admin issue returns
 * it as a string on first issuance and null on an idempotent replay;
 * corporate-order cards carry it only when no recipient was given
 * (recipient cards are emailed their code instead), and replayed
 * corporate batches omit it entirely.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS_EXAMPLE = '2026-12-18T00:00:00.000Z';

export const GIFT_CARD_STATUS_VALUES = [
  'ACTIVE', 'PARTIALLY_REDEEMED', 'FULLY_REDEEMED', 'DISABLED',
] as const;

export const GIFT_CARD_DELIVERY_METHOD_VALUES = [
  'EMAIL_NOW', 'EMAIL_SCHEDULED', 'PRINT_AT_HOME',
] as const;

export const GIFT_CARD_TXN_TYPE_VALUES = ['ISSUE', 'REDEEM', 'REFUND', 'ADJUSTMENT'] as const;

export const GIFT_CARD_DELIVERY_STATUS_VALUES = [
  'PENDING', 'SCHEDULED', 'SENT', 'FAILED', 'PRINTED',
] as const;

export const ENQUIRY_STATUS_VALUES = [
  'NEW', 'CONTACTED', 'QUOTED', 'BOOKED', 'LOST', 'SPAM', 'ARCHIVED',
] as const;

/** Full GiftCardDesign row (the model has no timestamps). */
export class GiftCardDesignResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'house-classic' }) slug!: string;
  @ApiProperty({ example: 'Classic' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: null }) imageUrl!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
}

/** Design row plus issued-card count (admin design reads/writes). */
export class AdminGiftCardDesignResponseDto extends GiftCardDesignResponseDto {
  @ApiProperty({ type: 'integer', example: 12, description: 'Issued gift cards referencing this design' }) referenceCount!: number;
}

/** data of GET /admin/gift-cards/designs. */
export class AdminGiftCardDesignListResponseDto {
  @ApiProperty({ type: [AdminGiftCardDesignResponseDto] }) items!: AdminGiftCardDesignResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/**
 * data of DELETE /admin/gift-cards/designs/:id. A design used by
 * issued cards is deactivated instead of deleted (isActive:false is
 * present only in that branch).
 */
export class GiftCardDesignDeletedResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: true, description: 'False when the design was deactivated instead of deleted' }) deleted!: boolean;
  @ApiProperty({ example: false }) deactivated!: boolean;
  @ApiPropertyOptional({ enum: [false], example: false, description: 'Present (false) only when deactivated instead of deleted' }) isActive?: false;
  @ApiProperty({ type: 'integer', example: 0 }) referenceCount!: number;
}

/** Custom-amount bounds inside the public catalog. */
export class GiftCardCustomAmountResponseDto {
  @ApiProperty({ type: 'integer', example: 1000 }) minCents!: number;
  @ApiProperty({ type: 'integer', example: 100000 }) maxCents!: number;
}

/** data of GET /public/gift-cards/catalog (active designs only). */
export class GiftCardCatalogResponseDto {
  @ApiProperty({ type: [GiftCardDesignResponseDto] }) designs!: GiftCardDesignResponseDto[];
  @ApiProperty({ type: [Number], example: [2500, 5000, 7500, 10000, 15000, 25000] }) amountOptionsCents!: number[];
  @ApiProperty({ type: GiftCardCustomAmountResponseDto }) customAmount!: GiftCardCustomAmountResponseDto;
  @ApiProperty({ example: true }) neverExpires!: boolean;
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Null when neverExpires is true' }) expiryMonths!: number | null;
  @ApiProperty({ type: 'integer', enum: [0], example: 0 }) serviceFeeCents!: number;
  @ApiProperty({ enum: [true], example: true }) partialRedemption!: true;
  @ApiProperty({ enum: GIFT_CARD_DELIVERY_METHOD_VALUES, isArray: true, example: [...GIFT_CARD_DELIVERY_METHOD_VALUES] }) deliveryMethods!: Array<(typeof GIFT_CARD_DELIVERY_METHOD_VALUES)[number]>;
}

/** Sanitised gift-card config (GET/PATCH /admin/gift-cards/config). */
export class GiftCardConfigResponseDto {
  @ApiProperty({ type: [Number], example: [2500, 5000, 7500, 10000, 15000, 25000] }) amountOptionsCents!: number[];
  @ApiProperty({ type: 'integer', example: 1000 }) customMinCents!: number;
  @ApiProperty({ type: 'integer', example: 100000 }) customMaxCents!: number;
  @ApiProperty({ example: true }) neverExpires!: boolean;
  @ApiProperty({ type: 'integer', example: 60, description: 'Always present after sanitisation; only applied when neverExpires is false' }) expiryMonths!: number;
}

/** Cards issued by a confirmed stub purchase. */
export class GiftCardIssuedCodesResponseDto {
  @ApiProperty({ type: [String], example: ['EO-GIFT-1001'], description: 'Public card references (never redemption secrets)' }) giftCardCodes!: string[];
}

/**
 * data of POST /public/gift-card-orders/:paymentId/confirm-stub.
 * A repeat call on an already-paid order returns alreadyPaid:true
 * instead of stub/issued.
 */
export class ConfirmStubGiftCardOrderResponseDto {
  @ApiProperty({ example: ID_EXAMPLE, description: 'The purchase payment id' }) orderId!: string;
  @ApiProperty({ enum: ['PAID'], example: 'PAID' }) status!: 'PAID';
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only when the order was already paid' }) alreadyPaid?: true;
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) on the confirming call: demo payment, no real charge' }) stub?: true;
  @ApiPropertyOptional({ type: GiftCardIssuedCodesResponseDto, description: 'Present on the confirming call' }) issued?: GiftCardIssuedCodesResponseDto;
}

/** One history entry inside the public balance check (latest 20). */
export class GiftCardBalanceHistoryEntryResponseDto {
  @ApiProperty({ enum: GIFT_CARD_TXN_TYPE_VALUES, example: 'ISSUE' }) type!: (typeof GIFT_CARD_TXN_TYPE_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 5000, description: 'Signed: + issue/refund, - redeem' }) amountCents!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) balanceAfterCents!: number;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
}

/** data of POST /public/gift-cards/balance. */
export class GiftCardBalanceResponseDto {
  @ApiProperty({ type: 'string', nullable: true, example: 'X7K2' }) codeLast4!: string | null;
  @ApiProperty({ example: 'EO-GIFT-1001', description: 'Public card reference' }) reference!: string;
  @ApiProperty({ type: 'integer', example: 3500 }) balanceCents!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) initialAmountCents!: number;
  @ApiProperty({ enum: GIFT_CARD_STATUS_VALUES, example: 'PARTIALLY_REDEEMED' }) status!: (typeof GIFT_CARD_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null, description: 'Null = never expires' }) expiresAt!: string | null;
  @ApiProperty({ example: true }) neverExpires!: boolean;
  @ApiProperty({ type: [GiftCardBalanceHistoryEntryResponseDto], description: 'Newest first, at most 20' }) history!: GiftCardBalanceHistoryEntryResponseDto[];
}

/** data of POST /public/gift-cards/corporate-enquiries. */
export class CorporateGiftCardEnquiryResponseDto {
  @ApiProperty({ example: 'EO-CORP-1001' }) reference!: string;
  @ApiProperty({ enum: ENQUIRY_STATUS_VALUES, example: 'NEW' }) status!: (typeof ENQUIRY_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 50 }) quantity!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) amountPerCardCents!: number;
  @ApiProperty({ type: 'integer', example: 250000 }) totalCents!: number;
  @ApiProperty({ example: 'We reply within 4 hours.' }) replyPromise!: string;
}

/** Selected fields of one card in the admin list. */
export class AdminGiftCardListItemResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-GIFT-1001', description: 'Public card reference' }) code!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'X7K2' }) codeLast4!: string | null;
  @ApiProperty({ enum: GIFT_CARD_STATUS_VALUES, example: 'ACTIVE' }) status!: (typeof GIFT_CARD_STATUS_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 5000 }) initialAmountCents!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) balanceCents!: number;
  @ApiProperty({ type: 'string', nullable: true, example: 'Jordan Lee' }) recipientName!: string | null;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'jordan@example.com' }) recipientEmail!: string | null;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'buyer@example.com' }) buyerEmail!: string | null;
  @ApiProperty({ example: false }) isCorporate!: boolean;
  @ApiProperty({ enum: GIFT_CARD_DELIVERY_METHOD_VALUES, example: 'EMAIL_NOW' }) deliveryMethod!: (typeof GIFT_CARD_DELIVERY_METHOD_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null }) scheduledAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null, description: 'Null = never expires' }) expiresAt!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
}

/** data of GET /admin/gift-cards (list plus outstanding liability). */
export class AdminGiftCardListResponseDto {
  @ApiProperty({ type: [AdminGiftCardListItemResponseDto] }) items!: AdminGiftCardListItemResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: 'integer', example: 125000, description: 'Sum of balances on ACTIVE / PARTIALLY_REDEEMED cards, across all pages and filters' }) outstandingLiabilityCents!: number;
}

/** Full GiftCardTransaction row. */
export class GiftCardTransactionResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) giftCardId!: string;
  @ApiProperty({ enum: GIFT_CARD_TXN_TYPE_VALUES, example: 'ISSUE' }) type!: (typeof GIFT_CARD_TXN_TYPE_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 5000, description: 'Signed: + issue/refund, - redeem' }) amountCents!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) balanceAfterCents!: number;
  @ApiProperty({ type: 'string', nullable: true, example: null }) orderId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Admin issue: goodwill' }) note!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
}

/** data of GET /admin/gift-cards/:id/transactions. */
export class AdminGiftCardTransactionListResponseDto {
  @ApiProperty({ type: [GiftCardTransactionResponseDto] }) items!: GiftCardTransactionResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full GiftCardDelivery row (inside the admin card detail). */
export class GiftCardDeliveryResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) giftCardId!: string;
  @ApiProperty({ enum: GIFT_CARD_DELIVERY_METHOD_VALUES, example: 'EMAIL_NOW' }) method!: (typeof GIFT_CARD_DELIVERY_METHOD_VALUES)[number];
  @ApiProperty({ enum: GIFT_CARD_DELIVERY_STATUS_VALUES, example: 'SENT' }) status!: (typeof GIFT_CARD_DELIVERY_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'Jordan Lee' }) recipientName!: string | null;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'jordan@example.com' }) recipientEmail!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null }) scheduledAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TS_EXAMPLE }) sentAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) error!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
}

/** Full GiftCardRedemption row (inside the admin card detail). */
export class GiftCardRedemptionResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) giftCardId!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) orderId!: string | null;
  @ApiProperty({ type: 'integer', example: 1500 }) amountCents!: number;
  @ApiProperty({ type: 'integer', example: 3500 }) balanceAfterCents!: number;
  @ApiProperty({ type: 'string', nullable: true, example: null }) idempotencyKey!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) redeemedAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
}

/**
 * data of GET /admin/gift-cards/:id — the full card row with
 * codeHash/pinHash stripped (secrets are never returned), plus its
 * design, latest 100 transactions, all deliveries and latest 100
 * redemptions.
 */
export class AdminGiftCardDetailResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-GIFT-1001', description: 'Public card reference' }) code!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) designId!: string | null;
  @ApiProperty({ type: 'integer', example: 5000 }) initialAmountCents!: number;
  @ApiProperty({ type: 'integer', example: 3500 }) balanceCents!: number;
  @ApiProperty({ enum: GIFT_CARD_STATUS_VALUES, example: 'PARTIALLY_REDEEMED' }) status!: (typeof GIFT_CARD_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'Jordan Lee' }) recipientName!: string | null;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'jordan@example.com' }) recipientEmail!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Alex' }) senderName!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Happy birthday!' }) message!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Birthday' }) occasion!: string | null;
  @ApiProperty({ enum: GIFT_CARD_DELIVERY_METHOD_VALUES, example: 'EMAIL_NOW' }) deliveryMethod!: (typeof GIFT_CARD_DELIVERY_METHOD_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null }) scheduledAt!: string | null;
  @ApiProperty({ format: 'email', type: 'string', nullable: true, example: 'buyer@example.com' }) buyerEmail!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: null }) buyerUserId!: string | null;
  @ApiProperty({ example: false }) isCorporate!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null, description: 'Null = never expires' }) expiresAt!: string | null;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
  @ApiProperty({ type: 'integer', example: 1, description: 'Optimistic-concurrency version' }) version!: number;
  @ApiProperty({ type: 'string', nullable: true, example: 'X7K2', description: 'Last 4 of the redemption secret, for support identification' }) codeLast4!: string | null;
  @ApiProperty({ type: GiftCardDesignResponseDto, nullable: true }) design!: GiftCardDesignResponseDto | null;
  @ApiProperty({ type: [GiftCardTransactionResponseDto], description: 'Newest first, at most 100' }) transactions!: GiftCardTransactionResponseDto[];
  @ApiProperty({ type: [GiftCardDeliveryResponseDto], description: 'Newest first' }) deliveries!: GiftCardDeliveryResponseDto[];
  @ApiProperty({ type: [GiftCardRedemptionResponseDto], description: 'Newest first, at most 100' }) redemptions!: GiftCardRedemptionResponseDto[];
}

/**
 * data of POST /admin/gift-cards/issue. redemptionCode is the
 * one-time secret: a string on first issuance, null on an
 * idempotent replay (it is never stored; use resend-delivery to
 * email a fresh code). deliveryFailed is present only when an
 * email delivery was requested and failed.
 */
export class AdminIssueGiftCardResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-GIFT-1001', description: 'Public card reference' }) reference!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'X7K2' }) codeLast4!: string | null;
  @ApiProperty({ type: 'integer', example: 5000 }) balanceCents!: number;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null, description: 'Null = never expires' }) expiresAt!: string | null;
  @ApiProperty({
    type: 'string', nullable: true, example: 'EO-GIFT-XXXX-XXXX-X7K2',
    description: 'One-time redemption secret, shown only in this response and never stored. Null on an idempotent replay.',
  })
  redemptionCode!: string | null;
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only when email delivery was requested and failed' }) deliveryFailed?: true;
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only on an idempotent replay of the original issuance' }) idempotentReplay?: true;
  @ApiPropertyOptional({ example: 'Idempotent replay: original card returned, no second card issued.', description: 'Present only on an idempotent replay' }) note?: string;
}

/**
 * One card inside a corporate order. redemptionCode is present only
 * for cards with no recipient (returned once to the admin buyer);
 * recipient cards are emailed their code and carry recipientEmail
 * instead. On an idempotent replay no card carries a code.
 */
export class CorporateGiftCardResponseDto {
  @ApiProperty({ example: 'EO-GIFT-1001', description: 'Public card reference' }) reference!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'X7K2' }) codeLast4!: string | null;
  @ApiPropertyOptional({ format: 'email', example: 'jordan@example.com', description: 'Present when the card was issued to a named recipient' }) recipientEmail?: string;
  @ApiPropertyOptional({
    type: 'string', nullable: true, example: 'EO-GIFT-XXXX-XXXX-X7K2',
    description: 'One-time redemption secret, present only for cards with no recipient on first issuance; absent for recipient cards and on idempotent replays (never stored).',
  })
  redemptionCode?: string | null;
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only when the recipient email delivery failed' }) deliveryFailed?: true;
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only when inline delivery was deferred past the admin delivery budget; the delivery-resend job emails a fresh code on its next tick' }) deliveryDeferred?: true;
}

/** data of POST /admin/gift-cards/corporate-orders. */
export class AdminCorporateGiftCardOrderResponseDto {
  @ApiProperty({ example: 'Acme Ltd' }) companyName!: string;
  @ApiProperty({ type: 'integer', example: 50 }) quantity!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) amountPerCardCents!: number;
  @ApiProperty({ type: 'integer', example: 250000 }) totalCents!: number;
  @ApiProperty({ type: [CorporateGiftCardResponseDto] }) cards!: CorporateGiftCardResponseDto[];
  @ApiPropertyOptional({ enum: [true], example: true, description: 'Present (true) only on an idempotent replay of the original batch' }) idempotentReplay?: true;
  @ApiPropertyOptional({ example: 'Idempotent replay: original batch returned, no second batch issued.', description: 'Present only on an idempotent replay' }) note?: string;
}

/** data of POST /admin/gift-cards/:id/adjust. */
export class AdminAdjustGiftCardResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-GIFT-1001' }) reference!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'X7K2' }) codeLast4!: string | null;
  @ApiProperty({ type: 'integer', example: 6000 }) balanceCents!: number;
  @ApiProperty({ enum: GIFT_CARD_STATUS_VALUES, example: 'ACTIVE' }) status!: (typeof GIFT_CARD_STATUS_VALUES)[number];
}

/** data of POST /admin/gift-cards/:id/disable. */
export class AdminDisableGiftCardResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-GIFT-1001' }) reference!: string;
  @ApiProperty({ enum: ['DISABLED'], example: 'DISABLED' }) status!: 'DISABLED';
  @ApiProperty({ type: 'integer', example: 3500, description: 'Balance at disable time (not zeroed)' }) balanceCents!: number;
}

/**
 * data of POST /admin/gift-cards/:id/resend-delivery. A fresh
 * secret is generated and emailed; it is never returned here.
 */
export class AdminResendGiftCardDeliveryResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'EO-GIFT-1001' }) reference!: string;
  @ApiProperty({ example: true, description: 'False when the delivery email could not be sent' }) sent!: boolean;
}
