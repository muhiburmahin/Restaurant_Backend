import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';

/**
 * Promotion response DTOs (round 24C) — OpenAPI documentation of the
 * exact shapes returned by PromotionsService. Documentation only.
 * Admin reads/writes return the full PromoCode row; deletedAt is
 * always null there (soft-deleted rows are filtered out, and delete
 * itself returns only { deleted, id }).
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS_EXAMPLE = '2026-12-18T00:00:00.000Z';

export const PROMO_TYPE_VALUES = ['PERCENT', 'FIXED_AMOUNT', 'FREE_DELIVERY'] as const;

/** Full PromoCode row (admin list item / detail / create / update). */
export class PromoCodeResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'WELCOME10', description: 'Stored uppercase' }) code!: string;
  @ApiProperty({ enum: PROMO_TYPE_VALUES, example: 'PERCENT' }) type!: (typeof PROMO_TYPE_VALUES)[number];
  @ApiProperty({ type: 'integer', nullable: true, example: 10, description: 'Set for PERCENT (1-100); otherwise null' }) percentOff!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Set for FIXED_AMOUNT, in cents; otherwise null' }) amountOffCents!: number | null;
  @ApiProperty({ type: 'integer', example: 0, description: 'Minimum subtotal in cents' }) minSubtotalCents!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Cap for PERCENT discounts, in cents; null = uncapped' }) maxDiscountCents!: number | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null }) startsAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null }) endsAt!: string | null;
  @ApiProperty({ type: 'integer', nullable: true, example: null, description: 'Total redemptions allowed; null = unlimited' }) usageLimit!: number | null;
  @ApiProperty({ type: 'integer', example: 0 }) usedCount!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS_EXAMPLE }) updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: null, description: 'Always null in these responses (soft-deleted codes are filtered out)' }) deletedAt!: string | null;
}

/** data of GET /admin/promotions. */
export class PromoCodeListResponseDto {
  @ApiProperty({ type: [PromoCodeResponseDto] }) items!: PromoCodeResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of DELETE /admin/promotions/:id (soft delete). */
export class PromoCodeDeletedResponseDto {
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
}

/**
 * data of POST /public/promotions/validate on success. Rejections
 * are error-envelope responses (404 NOT_FOUND, otherwise 400) whose
 * details carry { reason }; validation never consumes usage.
 */
export class ValidatePromoResponseDto {
  @ApiProperty({ enum: [true], example: true }) valid!: true;
  @ApiProperty({ example: 'WELCOME10' }) code!: string;
  @ApiProperty({ enum: PROMO_TYPE_VALUES, example: 'PERCENT' }) type!: (typeof PROMO_TYPE_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 850, description: 'Discount against the subtotal in cents (0 for FREE_DELIVERY)' }) discountCents!: number;
  @ApiProperty({ type: 'integer', example: 0, description: 'Delivery fee waived in cents (FREE_DELIVERY only; 0 on pickup, where the code is not consumed)' }) deliveryDiscountCents!: number;
  @ApiProperty({ type: 'integer', example: 8500 }) subtotalCents!: number;
  @ApiProperty({ type: 'integer', example: 7650 }) subtotalAfterDiscountCents!: number;
  @ApiProperty({ example: 'Promo code "WELCOME10" applied.' }) message!: string;
}
