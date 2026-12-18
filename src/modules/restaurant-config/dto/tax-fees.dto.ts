import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { FeeType } from '@prisma/client';

// ------------------------------------------------------------------ tax/fees
export class CreateTaxDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string | null;

  @ApiProperty({ example: 'NYC sales tax' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 100000, example: 8875, description: 'Milli-percent: 8875 = 8.875%' })
  @IsInt({ message: 'rateMilliPercent must be a whole number (8875 = 8.875%)' })
  @Min(0, { message: 'rateMilliPercent must be at least 0' })
  @Max(100000, { message: 'rateMilliPercent must be at most 100,000 (100%)' })
  rateMilliPercent!: number;

  @ApiPropertyOptional({ type: [String], example: ['ORDER', 'EVENT_TICKET'] })
  @IsOptional()
  @IsArray({ message: 'appliesTo must be an array of strings' })
  @IsString({ each: true, message: 'each appliesTo entry must be a string' }) @ArrayMaxSize(20) @MaxLength(64, { each: true })
  appliesTo?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ format: 'date-time', example: '2026-01-01T00:00:00.000Z' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  effectiveFrom?: string | null;

  @ApiPropertyOptional({ format: 'date-time', example: '2027-01-01T00:00:00.000Z' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  effectiveTo?: string | null;
}

export class UpdateTaxDto {
  @ApiPropertyOptional({ example: 'NYC sales tax' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 8875 })
  @IsOptional()
  @IsInt({ message: 'rateMilliPercent must be a whole number (8875 = 8.875%)' })
  @Min(0, { message: 'rateMilliPercent must be at least 0' })
  @Max(100000, { message: 'rateMilliPercent must be at most 100,000 (100%)' })
  rateMilliPercent?: number;

  @ApiPropertyOptional({ example: ['ORDER', 'EVENT_TICKET'], type: [String] })
  @IsOptional()
  @IsArray({ message: 'appliesTo must be an array of strings' })
  @IsString({ each: true, message: 'each appliesTo entry must be a string' }) @ArrayMaxSize(20) @MaxLength(64, { each: true })
  appliesTo?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ example: '2026-01-01T00:00:00.000Z', format: 'date-time' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  effectiveFrom?: string | null;

  @ApiPropertyOptional({ example: '2027-01-01T00:00:00.000Z', format: 'date-time' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  effectiveTo?: string | null;
}

export class CreateFeeDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string | null;

  @ApiProperty({ example: 'service-charge' })
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'key must use lowercase letters, numbers and single hyphens',
  })
  @MaxLength(80)
  key!: string;

  @ApiProperty({ example: 'Service charge' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'FIXED', enum: FeeType, default: FeeType.FIXED })
  @IsOptional()
  @IsEnum(FeeType, { message: 'type must be FIXED or PERCENT' })
  type?: FeeType;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, nullable: true, example: 495, description: 'Required for FIXED fees' })
  @IsOptional()
  @IsInt({ message: 'amountCents must be a whole number of cents' })
  @Min(0, { message: 'amountCents must be at least $0.00' }) @Max(1000000, { message: 'amountCents must be at most $10,000.00' })
  amountCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, nullable: true, example: 2500, description: 'Required for PERCENT fees; 2500 = 2.5%' })
  @IsOptional()
  @IsInt({ message: 'percentMilli must be a whole number (2500 = 2.5%)' })
  @Min(0, { message: 'percentMilli must be at least 0' })
  @Max(100000, { message: 'percentMilli must be at most 100,000 (100%)' })
  percentMilli?: number | null;

  @ApiPropertyOptional({ example: ['ORDER_DELIVERY'], type: [String] })
  @IsOptional()
  @IsArray({ message: 'appliesTo must be an array of strings' })
  @IsString({ each: true, message: 'each appliesTo entry must be a string' }) @ArrayMaxSize(20) @MaxLength(64, { each: true })
  appliesTo?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateFeeDto {
  @ApiPropertyOptional({ example: 'Delivery fee' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'FIXED', enum: FeeType })
  @IsOptional()
  @IsEnum(FeeType, { message: 'type must be FIXED or PERCENT' })
  type?: FeeType;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, nullable: true, example: 495 })
  @IsOptional()
  @IsInt({ message: 'amountCents must be a whole number of cents' })
  @Min(0, { message: 'amountCents must be at least $0.00' }) @Max(1000000, { message: 'amountCents must be at most $10,000.00' })
  amountCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, nullable: true, example: 2500 })
  @IsOptional()
  @IsInt({ message: 'percentMilli must be a whole number (2500 = 2.5%)' })
  @Min(0, { message: 'percentMilli must be at least 0' })
  @Max(100000, { message: 'percentMilli must be at most 100,000 (100%)' })
  percentMilli?: number | null;

  @ApiPropertyOptional({ example: ['ORDER_DELIVERY'], type: [String] })
  @IsOptional()
  @IsArray({ message: 'appliesTo must be an array of strings' })
  @IsString({ each: true, message: 'each appliesTo entry must be a string' }) @ArrayMaxSize(20) @MaxLength(64, { each: true })
  appliesTo?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
