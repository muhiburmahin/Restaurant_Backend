import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SLUG_PATTERN as DESIGN_SLUG_PATTERN } from '../../common/dto/validators';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';

export enum GiftDeliveryMethodDto {
  EMAIL_NOW = 'EMAIL_NOW',
  EMAIL_SCHEDULED = 'EMAIL_SCHEDULED',
  PRINT_AT_HOME = 'PRINT_AT_HOME',
}

export class CreateGiftCardOrderDto {
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 100000, example: 10000, description: 'Card value in integer cents (example 10000 = $100.00; max 100000 = $1,000.00)' })
  @IsInt() @Min(1, { message: 'amountCents must be at least $0.01' }) @Max(100000, { message: 'amountCents must be at most $1,000.00' }) amountCents!: number;
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 20, default: 1, example: 1 })
  @IsOptional() @IsInt() @Min(1) @Max(20) quantity = 1;
  @ApiPropertyOptional({ maxLength: 100, example: 'clx1a2b3c0000abcd1234efgh', description: 'Gift-card design id (from the public designs list)' })
  @IsOptional() @IsString() @MaxLength(100) designId?: string;
  @ApiPropertyOptional({ enum: GiftDeliveryMethodDto, default: GiftDeliveryMethodDto.EMAIL_NOW, example: GiftDeliveryMethodDto.EMAIL_SCHEDULED })
  @IsOptional() @IsEnum(GiftDeliveryMethodDto) deliveryMethod = GiftDeliveryMethodDto.EMAIL_NOW;
  @ApiPropertyOptional({ format: 'date-time', example: '2026-12-24T09:00:00-05:00', description: 'Send time; required for EMAIL_SCHEDULED' })
  @IsOptional() @IsString() @MaxLength(64) scheduledAt?: string;
  @ApiPropertyOptional({ maxLength: 120, example: 'Jordan Lee' })
  @IsOptional() @IsString() @MaxLength(120) recipientName?: string;
  @ApiPropertyOptional({ format: 'email', example: 'jordan@example.com' })
  @IsOptional() @IsEmail() recipientEmail?: string;
  @ApiProperty({ maxLength: 120, example: 'Alex Morgan' })
  @IsString() @MaxLength(120) senderName!: string;
  @ApiProperty({ format: 'email', example: 'alex@example.com' })
  @IsEmail() buyerEmail!: string;
  @ApiPropertyOptional({ maxLength: 500, example: 'Happy birthday — enjoy dinner on us!' })
  @IsOptional() @IsString() @MaxLength(500) message?: string;
  @ApiPropertyOptional({ maxLength: 60, example: 'Birthday' })
  @IsOptional() @IsString() @MaxLength(60) occasion?: string;
}

export class GiftCardBalanceDto {
  @ApiProperty({ example: 'EO-GC-EXAMPLE-1234', maxLength: 200 })
  @IsString() @MaxLength(200) code!: string;
}

export class CorporateEnquiryDto {
  @ApiProperty({ example: 'Acme Studio', maxLength: 160 })
  @IsString() @MaxLength(160) companyName!: string;
  @ApiProperty({ example: 'Alex Morgan', maxLength: 120 })
  @IsString() @MaxLength(120) contactName!: string;
  @ApiProperty({ example: 'events@example.com', format: 'email' })
  @IsEmail() contactEmail!: string;
  @ApiPropertyOptional({ example: '+12125550123', maxLength: 30 })
  @IsOptional() @IsString() @MaxLength(30) contactPhone?: string;
  @ApiProperty({ example: 25, type: 'integer', minimum: 1, maximum: 10000 })
  @IsInt() @Min(1) @Max(10000, { message: 'quantity must be at most 10,000' }) quantity!: number;
  @ApiProperty({ example: 5000, type: 'integer', minimum: 1, maximum: 100000 })
  @IsInt() @Min(1, { message: 'amountPerCardCents must be at least $0.01' }) @Max(100000, { message: 'amountPerCardCents must be at most $1,000.00' }) amountPerCardCents!: number;
  @ApiPropertyOptional({ example: 'We would like 25 gift cards for our team holiday gifts.', maxLength: 2000 })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'message must be at most 2,000 characters' }) message?: string;
}

export class AdminIssueGiftCardDto {
  @ApiProperty({ example: 5000, type: 'integer', minimum: 1, maximum: 100000 })
  @IsInt() @Min(1, { message: 'amountCents must be at least $0.01' }) @Max(100000, { message: 'amountCents must be at most $1,000.00' }) amountCents!: number;
  @ApiPropertyOptional({ example: 'clx1a2b3c0007abcd1234efgh', maxLength: 100 })
  @IsOptional() @IsString() @MaxLength(100) designId?: string;
  @ApiPropertyOptional({ example: 'Jordan Lee', maxLength: 120 })
  @IsOptional() @IsString() @MaxLength(120) recipientName?: string;
  @ApiPropertyOptional({ example: 'jordan@example.com', format: 'email' })
  @IsOptional() @IsEmail() recipientEmail?: string;
  @ApiPropertyOptional({ example: 'Alex Morgan', maxLength: 120 })
  @IsOptional() @IsString() @MaxLength(120) senderName?: string;
  @ApiPropertyOptional({ example: 'Happy birthday — dinner is on us!', maxLength: 500 })
  @IsOptional() @IsString() @MaxLength(500) message?: string;
  @ApiProperty({ example: 'Goodwill card issued by the manager after a service issue.', maxLength: 500 })
  @IsString() @MaxLength(500) reason!: string;
  @ApiPropertyOptional({ example: true, default: false })
  @IsOptional() @IsBoolean() sendEmail = false;
}

export class CorporateRecipientDto {
  @ApiProperty({ example: 'Jordan Lee', maxLength: 120 })
  @IsString() @MaxLength(120) name!: string;
  @ApiProperty({ example: 'jordan@example.com', format: 'email' })
  @IsEmail() email!: string;
}

export class AdminCorporateOrderDto {
  @ApiProperty({ example: 5000, type: 'integer', minimum: 1, maximum: 100000 })
  @IsInt() @Min(1, { message: 'amountPerCardCents must be at least $0.01' }) @Max(100000, { message: 'amountPerCardCents must be at most $1,000.00' }) amountPerCardCents!: number;
  @ApiProperty({ example: 'Acme Studio', maxLength: 160 })
  @IsString() @MaxLength(160) companyName!: string;
  @ApiProperty({ example: 'buyer@example.com', format: 'email' })
  @IsEmail() buyerEmail!: string;
  @ApiPropertyOptional({ example: [{ name: 'Jordan Lee', email: 'jordan@example.com' }], type: [CorporateRecipientDto], maxItems: 500 })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true })
  @Type(() => CorporateRecipientDto) recipients?: CorporateRecipientDto[];
  @ApiPropertyOptional({ example: 10, type: 'integer', minimum: 1, maximum: 500 })
  @IsOptional() @IsInt() @Min(1) @Max(500) quantity?: number;
  @ApiProperty({ example: 'Holiday gifts for the Acme Studio team.', maxLength: 500 })
  @IsString() @MaxLength(500) reason!: string;
}

export class AdjustGiftCardDto {
  @ApiProperty({ example: 1000, type: 'integer', minimum: -100000, maximum: 100000 })
  @IsInt() @Min(-100000, { message: 'deltaCents must be at least $-1,000.00' }) @Max(100000, { message: 'deltaCents must be at most $1,000.00' }) deltaCents!: number;
  @ApiProperty({ example: 'Balance corrected after a duplicate redemption.', maxLength: 500 })
  @IsString() @MaxLength(500) reason!: string;
}

export class DisableGiftCardDto {
  @ApiProperty({ example: 'Card reported lost by the recipient.', maxLength: 500 })
  @IsString() @MaxLength(500) reason!: string;
}

export class GiftCardConfigDto {
  @ApiPropertyOptional({ example: [2500, 5000, 10000], type: 'array', maxItems: 20, items: { type: 'integer', minimum: 1, maximum: 100000 } })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsInt({ each: true })
  @Min(1, { each: true , message: 'amountOptionsCents must be at least $0.01'}) @Max(100000, { each: true , message: 'amountOptionsCents must be at most $1,000.00'}) amountOptionsCents?: number[];
  @ApiPropertyOptional({ example: 1000, type: 'integer', minimum: 1, maximum: 100000 })
  @IsOptional() @IsInt() @Min(1, { message: 'customMinCents must be at least $0.01' }) @Max(100000, { message: 'customMinCents must be at most $1,000.00' }) customMinCents?: number;
  @ApiPropertyOptional({ example: 50000, type: 'integer', minimum: 1, maximum: 100000 })
  @IsOptional() @IsInt() @Min(1, { message: 'customMaxCents must be at least $0.01' }) @Max(100000, { message: 'customMaxCents must be at most $1,000.00' }) customMaxCents?: number;
  @ApiPropertyOptional({ example: false })
  @IsOptional() @IsBoolean() neverExpires?: boolean;
  @ApiPropertyOptional({ example: 12, type: 'integer', minimum: 1, maximum: 120 })
  @IsOptional() @IsInt() @Min(1) @Max(120) expiryMonths?: number;
}

export class AdminGiftCardQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) isCorporate?: string;
}

// ---------------------------------------------------------- gift-card designs
// Round-3 finding 4: designs were seed-only (admin config covered
// amounts/expiry only).
const DESIGN_SLUG_MESSAGE =
  'slug must use lowercase letters, numbers and single hyphens (for example "house-classic")';

export class CreateGiftCardDesignDto {
  @ApiPropertyOptional({ example: 'house-classic', description: 'Derived from name when omitted' })
  @IsOptional() @IsString()
  @Matches(DESIGN_SLUG_PATTERN, { message: DESIGN_SLUG_MESSAGE })
  @MaxLength(80) slug?: string;

  @ApiProperty({ example: 'Classic' })
  @IsString() @MinLength(1, { message: 'name is required' }) @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'https://example.com/images/gift-card-classic.jpg', nullable: true })
  @IsOptional() @IsString() @MaxLength(500) imageUrl?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1, default: 0 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateGiftCardDesignDto {
  @ApiPropertyOptional({ example: 'house-classic' })
  @IsOptional() @IsString()
  @Matches(DESIGN_SLUG_PATTERN, { message: DESIGN_SLUG_MESSAGE })
  @MaxLength(80) slug?: string;

  @ApiPropertyOptional({ example: 'House Classic' })
  @IsOptional() @IsString() @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120) name?: string;

  @ApiPropertyOptional({ example: 'https://example.com/images/gift-card-classic.jpg', nullable: true })
  @IsOptional() @IsString() @MaxLength(500) imageUrl?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/**
 * Gift-card purchase response DTOs (round 22B) — exact shape of
 * GiftCardsPurchaseCommands.createOrder. Documentation only.
 * NOTE: payment here is a 4-field SUBSET of PaymentIntentResponseDto
 * (no status/amountCents/currency) — do not type it as the full DTO.
 */
export class GiftCardPurchasePaymentResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Internal payment id (same value as orderId)' }) paymentId!: string;
  @ApiProperty({
    type: 'string', nullable: true, example: 'pi_3ExampleIntentId_secret_example',
    description: 'Stripe client secret; nullable because Stripe may return none',
  })
  clientSecret!: string | null;
  @ApiProperty({ example: 'pi_3ExampleIntentId', description: 'Provider reference (Stripe PaymentIntent id, or stub_pi_… in stub mode)' }) providerRef!: string;
  @ApiProperty({ example: false, description: 'True when no Stripe key is configured: demo intent only' }) stub!: boolean;
}

/** data of POST /public/gift-card-orders. No card exists until payment confirms. */
export class CreateGiftCardOrderResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh', description: 'The pending purchase payment id' }) orderId!: string;
  @ApiProperty({ enum: ['PENDING_PAYMENT'], example: 'PENDING_PAYMENT' }) status!: 'PENDING_PAYMENT';
  @ApiProperty({ type: 'integer', example: 5000, description: 'Per-card amount in cents' }) amountCents!: number;
  @ApiProperty({ type: 'integer', example: 1 }) quantity!: number;
  @ApiProperty({ type: 'integer', example: 5000 }) totalCents!: number;
  @ApiProperty({ type: 'integer', enum: [0], example: 0 }) serviceFeeCents!: number;
  @ApiProperty({ type: GiftCardPurchasePaymentResponseDto }) payment!: GiftCardPurchasePaymentResponseDto;
  @ApiProperty({ example: 'Gift card(s) are issued only after payment is confirmed.' }) note!: string;
}
