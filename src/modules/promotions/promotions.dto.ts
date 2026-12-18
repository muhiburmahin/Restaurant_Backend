import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PromoType } from '@prisma/client';

export class ValidatePromoDto {
  @ApiProperty({ example: 'WELCOME10' })
  @IsString()
  @MinLength(1, { message: 'code is required' })
  @MaxLength(60)
  code!: string;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 10000000, example: 8500, description: 'Order subtotal in cents, before discounts' })
  @IsInt({ message: 'subtotalCents must be a whole number of cents' })
  @Min(0, { message: 'subtotalCents must be at least $0.00' })
  @Max(10000000, { message: 'subtotalCents must be at most $100,000.00' })
  subtotalCents!: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 499, description: 'Delivery fee in cents (for FREE_DELIVERY codes)' })
  @IsOptional()
  @IsInt({ message: 'deliveryFeeCents must be a whole number of cents' })
  @Min(0, { message: 'deliveryFeeCents must be at least $0.00' })
  @Max(100000, { message: 'deliveryFeeCents must be at most $1,000.00' })
  deliveryFeeCents?: number;

  @ApiPropertyOptional({ enum: ['PICKUP', 'DELIVERY'], example: 'DELIVERY' })
  @IsOptional()
  @IsEnum(['PICKUP', 'DELIVERY'], { message: 'orderType must be PICKUP or DELIVERY' })
  orderType?: 'PICKUP' | 'DELIVERY';
}

export class CreatePromoDto {
  @ApiProperty({ pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$', example: 'WELCOME10', description: 'Stored uppercase; letters, numbers, hyphens, underscores' })
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, {
    message: 'code must use letters, numbers, hyphens or underscores and start with a letter or number',
  })
  @MinLength(3, { message: 'code must be at least 3 characters' })
  @MaxLength(60)
  code!: string;

  @ApiProperty({ example: 'PERCENT', enum: PromoType })
  @IsEnum(PromoType, { message: 'type must be PERCENT, FIXED_AMOUNT or FREE_DELIVERY' })
  type!: PromoType;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, nullable: true, example: 10, description: 'Required for PERCENT, 1-100' })
  @IsOptional()
  @IsInt({ message: 'percentOff must be a whole percentage' })
  @Min(1, { message: 'percentOff must be at least 1' })
  @Max(100, { message: 'percentOff must be at most 100' })
  percentOff?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000, nullable: true, example: 500, description: 'Required for FIXED_AMOUNT, in cents' })
  @IsOptional()
  @IsInt({ message: 'amountOffCents must be a whole number of cents' })
  @Min(1, { message: 'amountOffCents must be at least $0.01' })
  @Max(1000000, { message: 'amountOffCents must be at most $10,000.00' })
  amountOffCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 3000, default: 0 })
  @IsOptional()
  @IsInt({ message: 'minSubtotalCents must be a whole number of cents' })
  @Min(0, { message: 'minSubtotalCents must be at least $0.00' })
  @Max(1000000, { message: 'minSubtotalCents must be at most $10,000.00' })
  minSubtotalCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000, nullable: true, example: 2000, description: 'Cap for PERCENT discounts, in cents' })
  @IsOptional()
  @IsInt({ message: 'maxDiscountCents must be a whole number of cents' })
  @Min(1, { message: 'maxDiscountCents must be at least $0.01' })
  @Max(1000000, { message: 'maxDiscountCents must be at most $10,000.00' })
  maxDiscountCents?: number | null;

  @ApiPropertyOptional({ format: 'date-time', example: '2026-12-01T00:00:00.000Z' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  startsAt?: string | null;

  @ApiPropertyOptional({ format: 'date-time', example: '2026-12-31T23:59:59.000Z' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  endsAt?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000, nullable: true, example: 100, description: 'Total redemptions allowed; empty = unlimited' })
  @IsOptional()
  @IsInt({ message: 'usageLimit must be a whole number' })
  @Min(1, { message: 'usageLimit must be at least 1' })
  @Max(1000000, { message: 'usageLimit must be at most 1,000,000' })
  usageLimit?: number | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePromoDto {
  @ApiPropertyOptional({ example: 'WELCOME10', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, {
    message: 'code must use letters, numbers, hyphens or underscores and start with a letter or number',
  })
  @MinLength(3, { message: 'code must be at least 3 characters' })
  @MaxLength(60)
  code?: string;

  @ApiPropertyOptional({ example: 'PERCENT', enum: PromoType })
  @IsOptional()
  @IsEnum(PromoType, { message: 'type must be PERCENT, FIXED_AMOUNT or FREE_DELIVERY' })
  type?: PromoType;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, nullable: true, example: 10 })
  @IsOptional()
  @IsInt({ message: 'percentOff must be a whole percentage' })
  @Min(1, { message: 'percentOff must be at least 1' })
  @Max(100, { message: 'percentOff must be at most 100' })
  percentOff?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000, nullable: true, example: 500 })
  @IsOptional()
  @IsInt({ message: 'amountOffCents must be a whole number of cents' })
  @Min(1, { message: 'amountOffCents must be at least $0.01' })
  @Max(1000000, { message: 'amountOffCents must be at most $10,000.00' })
  amountOffCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 3000 })
  @IsOptional()
  @IsInt({ message: 'minSubtotalCents must be a whole number of cents' })
  @Min(0, { message: 'minSubtotalCents must be at least $0.00' })
  @Max(1000000, { message: 'minSubtotalCents must be at most $10,000.00' })
  minSubtotalCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000, nullable: true, example: 2000 })
  @IsOptional()
  @IsInt({ message: 'maxDiscountCents must be a whole number of cents' })
  @Min(1, { message: 'maxDiscountCents must be at least $0.01' })
  @Max(1000000, { message: 'maxDiscountCents must be at most $10,000.00' })
  maxDiscountCents?: number | null;

  @ApiPropertyOptional({ example: '2026-12-01T00:00:00.000Z', format: 'date-time' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  startsAt?: string | null;

  @ApiPropertyOptional({ example: '2026-12-31T23:59:59.000Z', format: 'date-time' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  endsAt?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000, nullable: true, example: 100 })
  @IsOptional()
  @IsInt({ message: 'usageLimit must be a whole number' })
  @Min(1, { message: 'usageLimit must be at least 1' })
  @Max(1000000, { message: 'usageLimit must be at most 1,000,000' })
  usageLimit?: number | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
