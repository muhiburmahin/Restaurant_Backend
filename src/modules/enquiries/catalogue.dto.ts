import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEnum, IsInt,
  IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { EnquiryType } from '@prisma/client';
import { SLUG_PATTERN } from '../../common/dto/validators';

/**
 * Admin catalogue DTOs (Round-3 audit finding 4): private-dining
 * suites, set menus, catering packages and enquiry add-ons were
 * seed-only. Create DTOs require the fields the public estimator
 * needs; update DTOs are partial (undefined = unchanged, null clears
 * a nullable column).
 */

const SLUG_MESSAGE =
  'slug must use lowercase letters, numbers and single hyphens (for example "hearth-suite")';

export enum CateringServiceStyleDto {
  DROP_OFF = 'DROP_OFF',
  FULL_SERVICE = 'FULL_SERVICE',
}

// ------------------------------------------------------------------ suites
export class CreateSuiteDto {
  @ApiPropertyOptional({ example: 'hearth-suite', description: 'Derived from name when omitted' })
  @IsOptional() @IsString() @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80) slug?: string;

  @ApiProperty({ example: 'Hearth Suite' })
  @IsString() @MinLength(1, { message: 'name is required' }) @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Private room beside the open hearth.', nullable: true })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'description must be at most 2,000 characters' }) description?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/hearth-suite.jpg', nullable: true })
  @IsOptional() @IsString() @MaxLength(500) imageUrl?: string | null;

  @ApiPropertyOptional({ example: 'Hearth Suite set for dinner', nullable: true })
  @IsOptional() @IsString() @MaxLength(200) imageAlt?: string | null;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 10000, example: 14 })
  @IsInt() @Min(1) @Max(10000, { message: 'seatedCapacity must be at most 10,000' }) seatedCapacity!: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 10000, example: 20 })
  @IsInt() @Min(1) @Max(10000, { message: 'standingCapacity must be at most 10,000' }) standingCapacity!: number;

  @ApiPropertyOptional({ nullable: true, example: 'Tue-Sun, 5pm-11pm' })
  @IsOptional() @IsString() @MaxLength(120) hoursLabel?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 10000000, example: 50000, default: 0 })
  @IsOptional() @IsInt() @Min(0, { message: 'minimumSpendCents must be at least $0.00' }) @Max(10000000, { message: 'minimumSpendCents must be at most $100,000.00' }) minimumSpendCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 10000000, example: 15000, default: 0 })
  @IsOptional() @IsInt() @Min(0, { message: 'roomFeeCents must be at least $0.00' }) @Max(10000000, { message: 'roomFeeCents must be at most $100,000.00' }) roomFeeCents?: number;

  @ApiPropertyOptional({ example: ['Private bar', 'AV screen', 'Dedicated host'], type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(50)
  @IsString({ each: true }) @MaxLength(120, { each: true })
  features?: string[];

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1, default: 0 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional() @IsBoolean() isActive?: boolean;

  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh', nullable: true })
  @IsOptional() @IsString() @MaxLength(60) locationId?: string | null;
}

export class UpdateSuiteDto {
  @ApiPropertyOptional({ example: 'hearth-suite' })
  @IsOptional() @IsString() @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80) slug?: string;

  @ApiPropertyOptional({ example: 'Hearth Suite' })
  @IsOptional() @IsString() @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120) name?: string;

  @ApiPropertyOptional({ example: 'Private room beside the open hearth.', nullable: true })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'description must be at most 2,000 characters' }) description?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/hearth-suite.jpg', nullable: true })
  @IsOptional() @IsString() @MaxLength(500) imageUrl?: string | null;

  @ApiPropertyOptional({ example: 'Hearth Suite set for dinner', nullable: true })
  @IsOptional() @IsString() @MaxLength(200) imageAlt?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 24 })
  @IsOptional() @IsInt() @Min(1) @Max(10000, { message: 'seatedCapacity must be at most 10,000' }) seatedCapacity?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 40 })
  @IsOptional() @IsInt() @Min(1) @Max(10000, { message: 'standingCapacity must be at most 10,000' }) standingCapacity?: number;

  @ApiPropertyOptional({ example: 'Tue-Sun, 5pm-11pm', nullable: true })
  @IsOptional() @IsString() @MaxLength(120) hoursLabel?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 10000000, example: 50000 })
  @IsOptional() @IsInt() @Min(0, { message: 'minimumSpendCents must be at least $0.00' }) @Max(10000000, { message: 'minimumSpendCents must be at most $100,000.00' }) minimumSpendCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 10000000, example: 15000 })
  @IsOptional() @IsInt() @Min(0, { message: 'roomFeeCents must be at least $0.00' }) @Max(10000000, { message: 'roomFeeCents must be at most $100,000.00' }) roomFeeCents?: number;

  @ApiPropertyOptional({ example: ['Private bar', 'AV screen', 'Dedicated host'], type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(50)
  @IsString({ each: true }) @MaxLength(120, { each: true })
  features?: string[];

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;

  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh', nullable: true })
  @IsOptional() @IsString() @MaxLength(60) locationId?: string | null;
}

// --------------------------------------------------------------- set menus
export class CreateSetMenuDto {
  @ApiProperty({ example: 'Chef Set Menu' })
  @IsString() @MinLength(1, { message: 'name is required' }) @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Three courses for private-dining groups.', nullable: true })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'description must be at most 2,000 characters' }) description?: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Starter - Main - Dessert' })
  @IsOptional() @IsString() @MaxLength(500) coursesSummary?: string | null;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 1000000, example: 6500 })
  @IsInt() @Min(0, { message: 'pricePerPersonCents must be at least $0.00' }) @Max(1000000, { message: 'pricePerPersonCents must be at most $10,000.00' }) pricePerPersonCents!: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 4500, nullable: true, description: 'Null = pairing not offered' })
  @IsOptional() @IsInt() @Min(0, { message: 'winePairingCents must be at least $0.00' }) @Max(1000000, { message: 'winePairingCents must be at most $10,000.00' })
  winePairingCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1, default: 0 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateSetMenuDto {
  @ApiPropertyOptional({ example: 'Celebration menu' })
  @IsOptional() @IsString() @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120) name?: string;

  @ApiPropertyOptional({ example: 'Three courses for private-dining groups.', nullable: true })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'description must be at most 2,000 characters' }) description?: string | null;

  @ApiPropertyOptional({ example: 'Starter - Main - Dessert', nullable: true })
  @IsOptional() @IsString() @MaxLength(500) coursesSummary?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 6500 })
  @IsOptional() @IsInt() @Min(0, { message: 'pricePerPersonCents must be at least $0.00' }) @Max(1000000, { message: 'pricePerPersonCents must be at most $10,000.00' }) pricePerPersonCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 4500, nullable: true })
  @IsOptional() @IsInt() @Min(0, { message: 'winePairingCents must be at least $0.00' }) @Max(1000000, { message: 'winePairingCents must be at most $10,000.00' })
  winePairingCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

// --------------------------------------------------------- catering packages
export class CreateCateringPackageDto {
  @ApiProperty({ example: 'Drop-Off Platters' })
  @IsString() @MinLength(1, { message: 'name is required' }) @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Family-style platters for the office.', nullable: true })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'description must be at most 2,000 characters' }) description?: string | null;

  @ApiProperty({ example: 'FULL_SERVICE', enum: CateringServiceStyleDto })
  @IsEnum(CateringServiceStyleDto, {
    message: 'serviceStyle must be DROP_OFF or FULL_SERVICE',
  })
  serviceStyle!: CateringServiceStyleDto;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 1000000, example: 2800 })
  @IsInt() @Min(0, { message: 'pricePerPersonCents must be at least $0.00' }) @Max(1000000, { message: 'pricePerPersonCents must be at most $10,000.00' }) pricePerPersonCents!: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 20, default: 10 })
  @IsOptional() @IsInt() @Min(1) @Max(10000, { message: 'minimumGuests must be at most 10,000' }) minimumGuests?: number;

  @ApiPropertyOptional({ example: ['Mains', 'Sides', 'Dessert'], type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(50)
  @IsString({ each: true }) @MaxLength(120, { each: true })
  includes?: string[];

  @ApiPropertyOptional({ example: true, default: false })
  @IsOptional() @IsBoolean() isPopular?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1, default: 0 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateCateringPackageDto {
  @ApiPropertyOptional({ example: 'Office lunch' })
  @IsOptional() @IsString() @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120) name?: string;

  @ApiPropertyOptional({ example: 'Family-style platters for the office.', nullable: true })
  @IsOptional() @IsString() @MaxLength(2000, { message: 'description must be at most 2,000 characters' }) description?: string | null;

  @ApiPropertyOptional({ example: 'FULL_SERVICE', enum: CateringServiceStyleDto })
  @IsOptional()
  @IsEnum(CateringServiceStyleDto, {
    message: 'serviceStyle must be DROP_OFF or FULL_SERVICE',
  })
  serviceStyle?: CateringServiceStyleDto;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 6500 })
  @IsOptional() @IsInt() @Min(0, { message: 'pricePerPersonCents must be at least $0.00' }) @Max(1000000, { message: 'pricePerPersonCents must be at most $10,000.00' }) pricePerPersonCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 20 })
  @IsOptional() @IsInt() @Min(1) @Max(10000, { message: 'minimumGuests must be at most 10,000' }) minimumGuests?: number;

  @ApiPropertyOptional({ example: ['Mains', 'Sides', 'Dessert'], type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(50)
  @IsString({ each: true }) @MaxLength(120, { each: true })
  includes?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isPopular?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

// ------------------------------------------------------------ enquiry add-ons
export class CreateEnquiryAddOnDto {
  @ApiPropertyOptional({ example: 'welcome-drinks', description: 'Derived from name when omitted' })
  @IsOptional() @IsString() @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80) slug?: string;

  @ApiProperty({ example: 'Bar package' })
  @IsString() @MinLength(1, { message: 'name is required' }) @MaxLength(120)
  name!: string;

  @ApiProperty({ example: ['PRIVATE_DINING'], enum: EnquiryType, isArray: true })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(6)
  @IsEnum(EnquiryType, { each: true })
  appliesTo!: EnquiryType[];

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 1000000, example: 3200 })
  @IsInt() @Min(0, { message: 'priceCents must be at least $0.00' }) @Max(1000000, { message: 'priceCents must be at most $10,000.00' }) priceCents!: number;

  @ApiPropertyOptional({ example: true, default: false })
  @IsOptional() @IsBoolean() isPerPerson?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1, default: 0 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateEnquiryAddOnDto {
  @ApiPropertyOptional({ example: 'welcome-drinks',
    description:
      'Cannot change once an enquiry references this slug (stored on the enquiry)',
  })
  @IsOptional() @IsString() @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80) slug?: string;

  @ApiPropertyOptional({ example: 'Welcome drinks' })
  @IsOptional() @IsString() @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120) name?: string;

  @ApiPropertyOptional({ example: ['PRIVATE_DINING'], enum: EnquiryType, isArray: true })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(6)
  @IsEnum(EnquiryType, { each: true })
  appliesTo?: EnquiryType[];

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1200 })
  @IsOptional() @IsInt() @Min(0, { message: 'priceCents must be at least $0.00' }) @Max(1000000, { message: 'priceCents must be at most $10,000.00' }) priceCents?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isPerPerson?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, example: 1 })
  @IsOptional() @IsInt() @Min(0) @Max(100000, { message: 'sortOrder must be at most 100,000' }) sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
}
