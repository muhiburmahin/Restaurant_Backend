import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../../../common/dto/list-query.dto';

// ------------------------------------------------------------------ variant
export class CreateVariantDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  @IsString()
  @MinLength(1, { message: 'menuItemId is required' })
  @MaxLength(60)
  menuItemId!: string;

  @ApiProperty({ example: 'Large' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({ example: 'OCT-LG' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sku?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, nullable: true, example: 3200, description: 'Absolute price in cents; null = base + delta' })
  @IsOptional()
  @IsInt({ message: 'priceCents must be a whole number of cents' })
  @Min(0, { message: 'priceCents must be at least $0.00' })
  @Max(1000000, { message: 'priceCents must be at most $10,000.00' })
  priceCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: -1000000, maximum: 1000000, example: 800, default: 0 })
  @IsOptional()
  @IsInt({ message: 'priceDeltaCents must be a whole number of cents' })
  @Min(-1000000, { message: 'priceDeltaCents must be at least $-10,000.00' })
  @Max(1000000, { message: 'priceDeltaCents must be at most $10,000.00' })
  priceDeltaCents?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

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

export class UpdateVariantDto {
  @ApiPropertyOptional({ example: 'Large' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ example: 'OCT-LG' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sku?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, nullable: true, example: 3200 })
  @IsOptional()
  @IsInt({ message: 'priceCents must be a whole number of cents' })
  @Min(0, { message: 'priceCents must be at least $0.00' })
  @Max(1000000, { message: 'priceCents must be at most $10,000.00' })
  priceCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: -1000000, maximum: 1000000, example: 800 })
  @IsOptional()
  @IsInt({ message: 'priceDeltaCents must be a whole number of cents' })
  @Min(-1000000, { message: 'priceDeltaCents must be at least $-10,000.00' })
  @Max(1000000, { message: 'priceDeltaCents must be at most $10,000.00' })
  priceDeltaCents?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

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

export class VariantsListQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuItemId?: string;
}
