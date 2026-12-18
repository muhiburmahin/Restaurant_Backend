import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { AllergenCode, DietaryTagCode } from '@prisma/client';

// ------------------------------------------------------- allergen / dietary
export class CreateAllergenDto {
  @ApiProperty({ example: 'SHELLFISH', enum: AllergenCode })
  @IsEnum(AllergenCode, {
    message: 'code must be NUTS, DAIRY, GLUTEN, SHELLFISH, EGG or SOY',
  })
  code!: AllergenCode;

  @ApiProperty({ example: 'Tree nuts' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Shrimp, crab, lobster and similar.' })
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
}

export class UpdateAllergenDto {
  @ApiPropertyOptional({ example: 'Shellfish' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Shrimp, crab, lobster and similar.' })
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
}

export class CreateDietaryTagDto {
  @ApiProperty({ example: 'GLUTEN_FREE', enum: DietaryTagCode })
  @IsEnum(DietaryTagCode, {
    message: 'code must be VEGETARIAN, VEGAN, GLUTEN_FREE or SPICY',
  })
  code!: DietaryTagCode;

  @ApiProperty({ example: 'Vegan' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Made without gluten-containing ingredients.' })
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
}

export class UpdateDietaryTagDto {
  @ApiPropertyOptional({ example: 'Gluten free' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Made without gluten-containing ingredients.' })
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
}

export class AllergenLinkDto {
  @ApiProperty({ example: 'clx1a2b3c0003abcd1234efgh' })
  @IsString()
  @MinLength(1, { message: 'allergenId is required' })
  @MaxLength(60)
  allergenId!: string;

  @ApiPropertyOptional({ example: 'CONTAINS', description: 'CONTAINS | MAY_CONTAIN | TRACES' })
  @IsOptional()
  @IsString()
  @Matches(/^(CONTAINS|MAY_CONTAIN|TRACES)$/, {
    message: 'severity must be CONTAINS, MAY_CONTAIN or TRACES',
  })
  severity?: string | null;

  @ApiPropertyOptional({ example: 'Cooked in the same pan as shellfish dishes.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class SetItemAllergensDto {
  @ApiProperty({
    example: [{ allergenId: 'clx1a2b3c0003abcd1234efgh', severity: 'CONTAINS', notes: 'Cooked in the same pan as shellfish dishes.' }],
    type: [AllergenLinkDto],
  })
  @IsArray({ message: 'allergens must be an array' })
  @ValidateNested({ each: true })
  @Type(() => AllergenLinkDto) @ArrayMaxSize(100)
  allergens!: AllergenLinkDto[];
}

export class SetItemDietaryTagsDto {
  @ApiProperty({ example: ['clx1a2b3c0008abcd1234efgh'], type: [String], description: 'Dietary tag ids (replaces current set)' })
  @IsArray({ message: 'dietaryTagIds must be an array of ids' })
  @IsString({ each: true, message: 'each dietaryTagId must be a string' }) @ArrayMaxSize(200) @MaxLength(128, { each: true })
  dietaryTagIds!: string[];
}

export class SetItemModifierGroupsDto {
  @ApiProperty({ example: ['clx1a2b3c0009abcd1234efgh'], type: [String], description: 'Shared modifier group ids (replaces current links)' })
  @IsArray({ message: 'modifierGroupIds must be an array of ids' })
  @IsString({ each: true, message: 'each modifierGroupId must be a string' }) @ArrayMaxSize(200) @MaxLength(128, { each: true })
  modifierGroupIds!: string[];
}
