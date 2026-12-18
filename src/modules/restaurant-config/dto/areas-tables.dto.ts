import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../../../common/dto/list-query.dto';
import { SLUG_PATTERN } from '../../../common/dto/validators';
import { SLUG_MESSAGE } from './shared';

// ------------------------------------------------------------- areas / tables
export class CreateDiningAreaDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;

  @ApiPropertyOptional({ example: 'dining-room', description: 'Derived from name when omitted' })
  @IsOptional()
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80)
  slug?: string;

  @ApiProperty({ example: 'Dining Room' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 1000, example: 60 })
  @IsInt({ message: 'capacity must be a whole number of seats' })
  @Min(1, { message: 'capacity must be at least 1' })
  @Max(1000, { message: 'capacity must be at most 1,000' })
  capacity!: number;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  requiresDeposit?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateDiningAreaDto {
  @ApiPropertyOptional({ example: 'dining-room' })
  @IsOptional()
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80)
  slug?: string;

  @ApiPropertyOptional({ example: 'Dining Room' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000, example: 60 })
  @IsOptional()
  @IsInt({ message: 'capacity must be a whole number of seats' })
  @Min(1, { message: 'capacity must be at least 1' })
  @Max(1000, { message: 'capacity must be at most 1,000' })
  capacity?: number;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  requiresDeposit?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateTableDto {
  @ApiProperty({ example: 'clx1a2b3c0004abcd1234efgh' })
  @IsString()
  @MinLength(1, { message: 'areaId is required' })
  @MaxLength(60)
  areaId!: string;

  @ApiProperty({ example: 'T12' })
  @IsString()
  @MinLength(1, { message: 'label is required' })
  @MaxLength(40)
  label!: string;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 50, example: 4 })
  @IsInt({ message: 'seats must be a whole number' })
  @Min(1, { message: 'seats must be at least 1' })
  @Max(50, { message: 'seats must be at most 50' })
  seats!: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isCombinable?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, nullable: true, example: 2 })
  @IsOptional()
  @IsInt({ message: 'minSeats must be a whole number' })
  @Min(1, { message: 'minSeats must be at least 1' }) @Max(10000, { message: 'minSeats must be at most 10,000' })
  minSeats?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, nullable: true, example: 6 })
  @IsOptional()
  @IsInt({ message: 'maxSeats must be a whole number' })
  @Min(1, { message: 'maxSeats must be at least 1' }) @Max(10000, { message: 'maxSeats must be at most 10,000' })
  maxSeats?: number | null;
}

export class UpdateTableDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0004abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'areaId must not be empty' })
  @MaxLength(60)
  areaId?: string;

  @ApiPropertyOptional({ example: 'T12' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'label must not be empty' })
  @MaxLength(40)
  label?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 50, example: 4 })
  @IsOptional()
  @IsInt({ message: 'seats must be a whole number' })
  @Min(1, { message: 'seats must be at least 1' })
  @Max(50, { message: 'seats must be at most 50' })
  seats?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isCombinable?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, nullable: true, example: 2 })
  @IsOptional()
  @IsInt({ message: 'minSeats must be a whole number' })
  @Min(1, { message: 'minSeats must be at least 1' }) @Max(10000, { message: 'minSeats must be at most 10,000' })
  minSeats?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, nullable: true, example: 6 })
  @IsOptional()
  @IsInt({ message: 'maxSeats must be a whole number' })
  @Min(1, { message: 'maxSeats must be at least 1' }) @Max(10000, { message: 'maxSeats must be at most 10,000' })
  maxSeats?: number | null;
}

export class CreateTableCombinationDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;

  @ApiPropertyOptional({ example: 'clx1a2b3c0004abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  areaId?: string | null;

  @ApiProperty({ example: 'T1+T2' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 7, default: 2 })
  @IsOptional()
  @IsInt({ message: 'minParty must be a whole number' })
  @Min(1, { message: 'minParty must be at least 1' }) @Max(10000, { message: 'minParty must be at most 10,000' })
  minParty?: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 100, example: 8 })
  @IsInt({ message: 'maxParty must be a whole number' })
  @Min(1, { message: 'maxParty must be at least 1' })
  @Max(100, { message: 'maxParty must be at most 100' })
  maxParty!: number;

  @ApiProperty({ example: ['clx1a2b3c0007abcd1234efgh', 'clx1a2b3c0008abcd1234efgh'], type: [String], description: 'At least two table ids' })
  @IsArray({ message: 'tableIds must be an array of table ids' })
  @IsString({ each: true, message: 'each tableId must be a string' }) @ArrayMaxSize(100) @MaxLength(128, { each: true })
  tableIds!: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdateTableCombinationDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0004abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  areaId?: string | null;

  @ApiPropertyOptional({ example: 'T12 + T13' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 7 })
  @IsOptional()
  @IsInt({ message: 'minParty must be a whole number' })
  @Min(1, { message: 'minParty must be at least 1' }) @Max(10000, { message: 'minParty must be at most 10,000' })
  minParty?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, example: 12 })
  @IsOptional()
  @IsInt({ message: 'maxParty must be a whole number' })
  @Min(1, { message: 'maxParty must be at least 1' })
  @Max(100, { message: 'maxParty must be at most 100' })
  maxParty?: number;

  @ApiPropertyOptional({ example: ['clx1a2b3c0007abcd1234efgh', 'clx1a2b3c0008abcd1234efgh'], type: [String] })
  @IsOptional()
  @IsArray({ message: 'tableIds must be an array of table ids' })
  @IsString({ each: true, message: 'each tableId must be a string' }) @ArrayMaxSize(100) @MaxLength(128, { each: true })
  tableIds?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class AvailabilityDataQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, example: 6 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'partySize must be a whole number' })
  @Min(1, { message: 'partySize must be at least 1' })
  @Max(100, { message: 'partySize must be at most 100' })
  partySize?: number;
}

export class LocationScopedQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;
}

export class TablesListQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  areaId?: string;
}
