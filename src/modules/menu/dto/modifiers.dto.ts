import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../../../common/dto/list-query.dto';

// ---------------------------------------------------------------- modifiers
export class CreateModifierGroupDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Owning item; omit for a shared group linked to many items' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuItemId?: string | null;

  @ApiProperty({ example: 'Spice level' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 50, example: 1, default: 0 })
  @IsOptional()
  @IsInt({ message: 'minSelect must be a whole number' })
  @Min(0, { message: 'minSelect must be at least 0' })
  @Max(50, { message: 'minSelect must be at most 50' })
  minSelect?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 50, example: 1, default: 1 })
  @IsOptional()
  @IsInt({ message: 'maxSelect must be a whole number' })
  @Min(1, { message: 'maxSelect must be at least 1' })
  @Max(50, { message: 'maxSelect must be at most 50' })
  maxSelect?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdateModifierGroupDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0000abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuItemId?: string | null;

  @ApiPropertyOptional({ example: 'Spice level' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 50, example: 1 })
  @IsOptional()
  @IsInt({ message: 'minSelect must be a whole number' })
  @Min(0, { message: 'minSelect must be at least 0' })
  @Max(50, { message: 'minSelect must be at most 50' })
  minSelect?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 50, example: 1 })
  @IsOptional()
  @IsInt({ message: 'maxSelect must be a whole number' })
  @Min(1, { message: 'maxSelect must be at least 1' })
  @Max(50, { message: 'maxSelect must be at most 50' })
  maxSelect?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class ModifierGroupsListQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuItemId?: string;
}

export class CreateModifierOptionDto {
  @ApiProperty({ example: 'clx1a2b3c0009abcd1234efgh' })
  @IsString()
  @MinLength(1, { message: 'groupId is required' })
  @MaxLength(60)
  groupId!: string;

  @ApiProperty({ example: 'Hot' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ type: 'integer', minimum: -1000000, maximum: 1000000, example: 0, default: 0 })
  @IsOptional()
  @IsInt({ message: 'priceDeltaCents must be a whole number of cents' })
  @Min(-1000000, { message: 'priceDeltaCents must be at least $-10,000.00' })
  @Max(1000000, { message: 'priceDeltaCents must be at most $10,000.00' })
  priceDeltaCents?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdateModifierOptionDto {
  @ApiPropertyOptional({ example: 'Hot' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: -1000000, maximum: 1000000, example: 0 })
  @IsOptional()
  @IsInt({ message: 'priceDeltaCents must be a whole number of cents' })
  @Min(-1000000, { message: 'priceDeltaCents must be at least $-10,000.00' })
  @Max(1000000, { message: 'priceDeltaCents must be at most $10,000.00' })
  priceDeltaCents?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class ModifierOptionsListQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  groupId?: string;
}
