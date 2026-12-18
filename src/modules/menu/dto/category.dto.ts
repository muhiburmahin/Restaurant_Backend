import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../../../common/dto/list-query.dto';
import { slug } from './shared';

// ----------------------------------------------------------------- category
export class CreateMenuCategoryDto {
  @ApiPropertyOptional({ example: 'mains', description: 'Derived from name when omitted' })
  @IsOptional()
  @IsString()
  @slug()
  @MaxLength(80)
  slug?: string;

  @ApiProperty({ example: 'Mains' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Main courses from the oak grill.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'description must be at most 1,000 characters' })
  description?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ example: 'clx1a2b3c0003abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string | null;
}

export class UpdateMenuCategoryDto {
  @ApiPropertyOptional({ example: 'mains' })
  @IsOptional()
  @IsString()
  @slug()
  @MaxLength(80)
  slug?: string;

  @ApiPropertyOptional({ example: 'Mains' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Main courses from the oak grill.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'description must be at most 1,000 characters' })
  description?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ example: 'clx1a2b3c0003abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string | null;
}

export class CategoriesListQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string;
}
