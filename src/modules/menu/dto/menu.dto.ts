import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MenuKind } from '@prisma/client';
import { slug } from './shared';

// --------------------------------------------------------------------- menu
export class CreateMenuDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string | null;

  @ApiPropertyOptional({ example: 'dinner', description: 'Derived from name when omitted' })
  @IsOptional()
  @IsString()
  @slug()
  @MaxLength(80)
  slug?: string;

  @ApiProperty({ example: 'Dinner' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'DINE_IN', enum: MenuKind, default: MenuKind.DINE_IN })
  @IsOptional()
  @IsEnum(MenuKind, {
    message: 'kind must be one of DINE_IN, TAKEOUT, DELIVERY, TASTING, DRINKS, PRIVATE_DINING',
  })
  kind?: MenuKind;

  @ApiPropertyOptional({ example: 'Evening menu, served from 5pm.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'description must be at most 1,000 characters' })
  description?: string | null;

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

export class UpdateMenuDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string | null;

  @ApiPropertyOptional({ example: 'dinner' })
  @IsOptional()
  @IsString()
  @slug()
  @MaxLength(80)
  slug?: string;

  @ApiPropertyOptional({ example: 'Dinner' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'DINE_IN', enum: MenuKind })
  @IsOptional()
  @IsEnum(MenuKind, {
    message: 'kind must be one of DINE_IN, TAKEOUT, DELIVERY, TASTING, DRINKS, PRIVATE_DINING',
  })
  kind?: MenuKind;

  @ApiPropertyOptional({ example: 'Evening menu, served from 5pm.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'description must be at most 1,000 characters' })
  description?: string | null;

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
