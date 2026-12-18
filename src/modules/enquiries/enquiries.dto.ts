import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ArrayMaxSize,
} from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';

export enum EnquiryTypeDto {
  PRIVATE_DINING = 'PRIVATE_DINING',
  CATERING = 'CATERING',
  EVENT_HOSTING = 'EVENT_HOSTING',
  CORPORATE_GIFT = 'CORPORATE_GIFT',
  MEDIA_PRESS = 'MEDIA_PRESS',
  CONTACT = 'CONTACT',
}

export class EstimateDto {
  @ApiProperty({ example: 'PRIVATE_DINING', enum: EnquiryTypeDto })
  @IsEnum(EnquiryTypeDto) type!: EnquiryTypeDto;
  @ApiProperty({ example: 24, type: 'integer', minimum: 1, maximum: 10000 })
  @IsInt() @Min(1) @Max(10000, { message: 'guests must be at most 10,000' }) guests!: number;
  @ApiPropertyOptional({ example: 'clx1a2b3c0004abcd1234efgh' })
  @IsOptional() @IsString() @MaxLength(128) suiteId?: string;
  @ApiPropertyOptional({ example: 'clx1a2b3c0004abcd1234efgh' })
  @IsOptional() @IsString() @MaxLength(128) setMenuId?: string;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() winePairing?: boolean;
  @ApiPropertyOptional({ example: 'clx1a2b3c0006abcd1234efgh' })
  @IsOptional() @IsString() @MaxLength(128) cateringPackageId?: string;
  @ApiPropertyOptional({ example: ['welcome-drinks'], type: [String] })
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(100) @MaxLength(128, { each: true }) addOnSlugs?: string[];
}

export class CreateEnquiryDto {
  @ApiProperty({ enum: EnquiryTypeDto, example: EnquiryTypeDto.PRIVATE_DINING })
  @IsEnum(EnquiryTypeDto) type!: EnquiryTypeDto;
  @ApiProperty({ maxLength: 120, example: 'Alex Morgan' })
  @IsString() @MaxLength(120) guestName!: string;
  @ApiProperty({ format: 'email', example: 'alex@example.com' })
  @IsEmail() guestEmail!: string;
  @ApiPropertyOptional({ maxLength: 30, example: '+1 (212) 555-0123' })
  @IsOptional() @IsString() @MaxLength(30) guestPhone?: string;
  @ApiPropertyOptional({ maxLength: 160, example: 'Morgan Studio' })
  @IsOptional() @IsString() @MaxLength(160) companyName?: string;
  @ApiPropertyOptional({ format: 'date-time', example: '2026-12-24T19:00:00-05:00' })
  @IsOptional() @IsString() @MaxLength(64) eventDate?: string;
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 14 })
  @IsOptional() @IsInt() @Min(1) @Max(10000, { message: 'guests must be at most 10,000' }) guests?: number;
  @ApiPropertyOptional({ maxLength: 120, example: 'Birthday dinner' })
  @IsOptional() @IsString() @MaxLength(120) occasion?: string;
  @ApiPropertyOptional({ maxLength: 80, example: '$100-$150 per guest' })
  @IsOptional() @IsString() @MaxLength(80) budgetRange?: string;
  @ApiPropertyOptional({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Private-dining suite id (from the public catalogue)' })
  @IsOptional() @IsString() @MaxLength(128) suiteId?: string;
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh', description: 'Set-menu id (from the public catalogue)' })
  @IsOptional() @IsString() @MaxLength(128) setMenuId?: string;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() winePairing?: boolean;
  @ApiPropertyOptional({ example: 'clx1a2b3c0002abcd1234efgh', description: 'Catering package id; catering enquiries only' })
  @IsOptional() @IsString() @MaxLength(128) cateringPackageId?: string;
  @ApiPropertyOptional({ type: [String], example: ['bar-package'] })
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(100) @MaxLength(128, { each: true }) addOnSlugs?: string[];
  @ApiPropertyOptional({ maxLength: 200, example: 'Hearth Suite' })
  @IsOptional() @IsString() @MaxLength(200) venueArea?: string;
  @ApiPropertyOptional({ maxLength: 1000, example: 'Two guests are vegetarian.' })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'dietaryNote must be at most 1,000 characters' }) dietaryNote?: string;
  @ApiPropertyOptional({ maxLength: 5000, example: 'We are planning a birthday dinner for 14 guests and would like menu options.' })
  @IsOptional() @IsString() @MaxLength(5000, { message: 'message must be at most 5,000 characters' }) message?: string;
}

export class EnquiryQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) type?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(128) assignedToId?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) overdue?: string;
}

export class UpdateEnquiryDto {
  @ApiPropertyOptional({ example: 'CONTACTED' })
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional({ example: 'clx1a2b3c0005abcd1234efgh' })
  @IsOptional() @IsString() @MaxLength(128) assignedToId?: string;
  @ApiPropertyOptional({ example: 'Chose a venue closer to their office.', maxLength: 200 })
  @IsOptional() @IsString() @MaxLength(200) lostReason?: string;
}

export class QuoteDto {
  @ApiPropertyOptional({ example: 24, type: 'integer', minimum: 1 })
  @IsOptional() @IsInt() @Min(1) @Max(10000, { message: 'guests must be at most 10,000' }) guests?: number;
  @ApiPropertyOptional({ example: 6500, type: 'integer', minimum: 0 })
  @IsOptional() @IsInt() @Min(0, { message: 'perPersonCents must be at least $0.00' }) @Max(100000000, { message: 'perPersonCents must be at most $1,000,000.00' }) perPersonCents?: number;
  @ApiPropertyOptional({ example: 15000, type: 'integer', minimum: 0 })
  @IsOptional() @IsInt() @Min(0, { message: 'roomFeeCents must be at least $0.00' }) @Max(100000000, { message: 'roomFeeCents must be at most $1,000,000.00' }) roomFeeCents?: number;
  @ApiPropertyOptional({ example: 50000, type: 'integer', minimum: 0 })
  @IsOptional() @IsInt() @Min(0, { message: 'minimumSpendCents must be at least $0.00' }) @Max(100000000, { message: 'minimumSpendCents must be at most $1,000,000.00' }) minimumSpendCents?: number;
  @ApiPropertyOptional({ example: 10, type: 'integer', minimum: 0, maximum: 100 })
  @IsOptional() @IsInt() @Min(0) @Max(100) serviceFeePercent?: number;
  @ApiPropertyOptional({ example: 50, type: 'integer', minimum: 0, maximum: 100 })
  @IsOptional() @IsInt() @Min(0) @Max(100) depositPercent?: number;
  @ApiPropertyOptional({ example: ['welcome-drinks'], type: [String] })
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(100) @MaxLength(128, { each: true }) addOnSlugs?: string[];
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() sendToGuest?: boolean;
}

export class EnquiriesConfigDto {
  @ApiPropertyOptional({ example: 50, type: 'integer', minimum: 0, maximum: 100 })
  @IsOptional() @IsInt() @Min(0) @Max(100) depositPercent?: number;
  @ApiPropertyOptional({ example: 10, type: 'integer', minimum: 0, maximum: 100 })
  @IsOptional() @IsInt() @Min(0) @Max(100) cateringServiceFeePercent?: number;
  @ApiPropertyOptional({ example: 24, type: 'integer', minimum: 1, maximum: 168 })
  @IsOptional() @IsInt() @Min(1) @Max(168) slaHours?: number;
}
