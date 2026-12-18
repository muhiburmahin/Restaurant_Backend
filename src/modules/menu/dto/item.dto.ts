import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AllergenCode, DietaryTagCode, DishBadge, MenuItemStatus, OrderType } from '@prisma/client';
import { ListQueryDto } from '../../../common/dto/list-query.dto';
import { MatchesTime as time } from '../../../common/dto/validators';
import { IsSafeImageUrl, slug } from './shared';

// --------------------------------------------------------------------- item
export class CreateMenuItemDto {
  @ApiProperty({ example: 'clx1a2b3c0002abcd1234efgh' })
  @IsString()
  @MinLength(1, { message: 'categoryId is required' })
  @MaxLength(60)
  categoryId!: string;

  @ApiPropertyOptional({ example: 'clx1a2b3c0003abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string | null;

  @ApiPropertyOptional({ example: 'charred-octopus', description: 'Derived from name when omitted' })
  @IsOptional()
  @IsString()
  @slug()
  @MaxLength(100)
  slug?: string;

  @ApiProperty({ example: 'Charred Octopus' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: 'Charred octopus, smoked paprika oil, lemon.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'description must be at most 2,000 characters' })
  description?: string | null;

  @ApiPropertyOptional({ example: 'Octopus, smoked paprika, lemon, olive oil, parsley' })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'ingredients must be at most 2,000 characters' })
  ingredients?: string | null;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 1000000, example: 2400, description: 'Price in cents' })
  @IsInt({ message: 'priceCents must be a whole number of cents' })
  @Min(0, { message: 'priceCents must be at least $0.00' })
  @Max(1000000, { message: 'priceCents must be at most $10,000.00' })
  priceCents!: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, nullable: true, example: 900, description: 'Admin-only cost price in cents (never public)' })
  @IsOptional()
  @IsInt({ message: 'costPriceCents must be a whole number of cents' })
  @Min(0, { message: 'costPriceCents must be at least $0.00' }) @Max(1000000, { message: 'costPriceCents must be at most $10,000.00' })
  costPriceCents?: number | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/dish.jpg', format: 'uri-reference', description: 'Image path/URL, e.g. from POST /admin/media/upload' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'imageUrl must be at most 1,000 characters' })
  @IsSafeImageUrl()
  imageUrl?: string | null;

  @ApiPropertyOptional({ example: 'Charred octopus on a ceramic plate' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  imageAlt?: string | null;

  @ApiPropertyOptional({ example: 'Photo by Jordan Lee' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  imageCredit?: string | null;

  @ApiPropertyOptional({ example: 'LIVE', enum: MenuItemStatus, default: MenuItemStatus.LIVE })
  @IsOptional()
  @IsEnum(MenuItemStatus, { message: 'status must be LIVE, SOLD_OUT, HIDDEN or ARCHIVED' })
  status?: MenuItemStatus;

  @ApiPropertyOptional({ example: ['GLUTEN_FREE'], enum: DietaryTagCode, isArray: true })
  @IsOptional()
  @IsArray({ message: 'dietaryTags must be an array' })
  @IsEnum(DietaryTagCode, {
    each: true,
    message: 'each dietary tag must be VEGETARIAN, VEGAN, GLUTEN_FREE or SPICY',
  }) @ArrayMaxSize(32)
  dietaryTags?: DietaryTagCode[];

  @ApiPropertyOptional({ example: ['SHELLFISH'], enum: AllergenCode, isArray: true })
  @IsOptional()
  @IsArray({ message: 'allergens must be an array' })
  @IsEnum(AllergenCode, {
    each: true,
    message: 'each allergen must be NUTS, DAIRY, GLUTEN, SHELLFISH, EGG or SOY',
  }) @ArrayMaxSize(32)
  allergens?: AllergenCode[];

  @ApiPropertyOptional({ example: ['SIGNATURE'], enum: DishBadge, isArray: true })
  @IsOptional()
  @IsArray({ message: 'badges must be an array' })
  @IsEnum(DishBadge, {
    each: true,
    message: 'each badge must be NEW, POPULAR, CHEFS_PICK or SIGNATURE',
  }) @ArrayMaxSize(32)
  badges?: DishBadge[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isSignature?: boolean;

  @ApiPropertyOptional({ example: ['PICKUP', 'DELIVERY'], enum: OrderType, isArray: true })
  @IsOptional()
  @IsArray({ message: 'orderableFor must be an array' })
  @IsEnum(OrderType, { each: true, message: 'each orderableFor entry must be PICKUP or DELIVERY' }) @ArrayMaxSize(32)
  orderableFor?: OrderType[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  dineInOnly?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 600, example: 25, default: 15 })
  @IsOptional()
  @IsInt({ message: 'prepMinutes must be a whole number' })
  @Min(0, { message: 'prepMinutes must be at least 0' })
  @Max(600, { message: 'prepMinutes must be at most 600' })
  prepMinutes?: number;

  @ApiPropertyOptional({ type: [String], example: ['Mild', 'Medium', 'Hot'] })
  @IsOptional()
  @IsArray({ message: 'spiceLevels must be an array of strings' })
  @IsString({ each: true, message: 'each spice level must be a string' }) @ArrayMaxSize(20) @MaxLength(40, { each: true })
  spiceLevels?: string[];

  @ApiPropertyOptional({ example: [2, 3, 4, 5, 6], type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, maxItems: 7, description: '0=Sunday..6=Saturday; empty = every day' })
  @IsOptional()
  @IsArray({ message: 'availableDays must be an array of day numbers 0-6' })
  @IsInt({ each: true, message: 'each available day must be a whole number 0-6' })
  @Min(0, { each: true, message: 'each available day must be at least 0 (Sunday)' })
  @Max(6, { each: true, message: 'each available day must be at most 6 (Saturday)' }) @ArrayMaxSize(7)
  availableDays?: number[];

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '17:00' })
  @IsOptional()
  @IsString()
  @time('availableFrom')
  availableFrom?: string | null;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '22:00' })
  @IsOptional()
  @IsString()
  @time('availableTo')
  availableTo?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdateMenuItemDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0002abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'categoryId must not be empty' })
  @MaxLength(60)
  categoryId?: string;

  @ApiPropertyOptional({ example: 'clx1a2b3c0003abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string | null;

  @ApiPropertyOptional({ example: 'charred-octopus' })
  @IsOptional()
  @IsString()
  @slug()
  @MaxLength(100)
  slug?: string;

  @ApiPropertyOptional({ example: 'Charred Octopus' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ example: 'Charred octopus, smoked paprika oil, lemon.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'description must be at most 2,000 characters' })
  description?: string | null;

  @ApiPropertyOptional({ example: 'Octopus, smoked paprika, lemon, olive oil, parsley' })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'ingredients must be at most 2,000 characters' })
  ingredients?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 2400 })
  @IsOptional()
  @IsInt({ message: 'priceCents must be a whole number of cents' })
  @Min(0, { message: 'priceCents must be at least $0.00' })
  @Max(1000000, { message: 'priceCents must be at most $10,000.00' })
  priceCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, nullable: true, example: 900 })
  @IsOptional()
  @IsInt({ message: 'costPriceCents must be a whole number of cents' })
  @Min(0, { message: 'costPriceCents must be at least $0.00' }) @Max(1000000, { message: 'costPriceCents must be at most $10,000.00' })
  costPriceCents?: number | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/dish.jpg', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'imageUrl must be at most 1,000 characters' })
  @IsSafeImageUrl()
  imageUrl?: string | null;

  @ApiPropertyOptional({ example: 'Charred octopus on a ceramic plate' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  imageAlt?: string | null;

  @ApiPropertyOptional({ example: 'Photo by Jordan Lee' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  imageCredit?: string | null;

  @ApiPropertyOptional({ example: 'LIVE', enum: MenuItemStatus })
  @IsOptional()
  @IsEnum(MenuItemStatus, { message: 'status must be LIVE, SOLD_OUT, HIDDEN or ARCHIVED' })
  status?: MenuItemStatus;

  @ApiPropertyOptional({ example: ['GLUTEN_FREE'], enum: DietaryTagCode, isArray: true })
  @IsOptional()
  @IsArray({ message: 'dietaryTags must be an array' })
  @IsEnum(DietaryTagCode, {
    each: true,
    message: 'each dietary tag must be VEGETARIAN, VEGAN, GLUTEN_FREE or SPICY',
  }) @ArrayMaxSize(32)
  dietaryTags?: DietaryTagCode[];

  @ApiPropertyOptional({ example: ['SHELLFISH'], enum: AllergenCode, isArray: true })
  @IsOptional()
  @IsArray({ message: 'allergens must be an array' })
  @IsEnum(AllergenCode, {
    each: true,
    message: 'each allergen must be NUTS, DAIRY, GLUTEN, SHELLFISH, EGG or SOY',
  }) @ArrayMaxSize(32)
  allergens?: AllergenCode[];

  @ApiPropertyOptional({ example: ['SIGNATURE'], enum: DishBadge, isArray: true })
  @IsOptional()
  @IsArray({ message: 'badges must be an array' })
  @IsEnum(DishBadge, {
    each: true,
    message: 'each badge must be NEW, POPULAR, CHEFS_PICK or SIGNATURE',
  }) @ArrayMaxSize(32)
  badges?: DishBadge[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isSignature?: boolean;

  @ApiPropertyOptional({ example: ['PICKUP', 'DELIVERY'], enum: OrderType, isArray: true })
  @IsOptional()
  @IsArray({ message: 'orderableFor must be an array' })
  @IsEnum(OrderType, { each: true, message: 'each orderableFor entry must be PICKUP or DELIVERY' }) @ArrayMaxSize(32)
  orderableFor?: OrderType[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  dineInOnly?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 600, example: 25 })
  @IsOptional()
  @IsInt({ message: 'prepMinutes must be a whole number' })
  @Min(0, { message: 'prepMinutes must be at least 0' })
  @Max(600, { message: 'prepMinutes must be at most 600' })
  prepMinutes?: number;

  @ApiPropertyOptional({ example: ['Mild', 'Medium', 'Hot'], type: [String] })
  @IsOptional()
  @IsArray({ message: 'spiceLevels must be an array of strings' })
  @IsString({ each: true, message: 'each spice level must be a string' }) @ArrayMaxSize(20) @MaxLength(40, { each: true })
  spiceLevels?: string[];

  @ApiPropertyOptional({ example: [2, 3, 4, 5, 6], type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, maxItems: 7 })
  @IsOptional()
  @IsArray({ message: 'availableDays must be an array of day numbers 0-6' })
  @IsInt({ each: true, message: 'each available day must be a whole number 0-6' })
  @Min(0, { each: true, message: 'each available day must be at least 0 (Sunday)' })
  @Max(6, { each: true, message: 'each available day must be at most 6 (Saturday)' }) @ArrayMaxSize(7)
  availableDays?: number[];

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '17:00' })
  @IsOptional()
  @IsString()
  @time('availableFrom')
  availableFrom?: string | null;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '22:00' })
  @IsOptional()
  @IsString()
  @time('availableTo')
  availableTo?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000000, example: 3, description: 'Optimistic concurrency: version you loaded' })
  @IsOptional()
  @IsInt({ message: 'version must be a whole number' })
  @Min(1, { message: 'version must be at least 1' }) @Max(1000000000, { message: 'version must be at most 1,000,000,000' })
  version?: number;
}

export class ItemsListQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string;

  @ApiPropertyOptional({ enum: MenuItemStatus })
  @IsOptional()
  @IsEnum(MenuItemStatus, { message: 'status must be LIVE, SOLD_OUT, HIDDEN or ARCHIVED' })
  status?: MenuItemStatus;
}

export class Toggle86Dto {
  @ApiProperty({ example: true, description: 'true = 86 the item (sold out), false = back on' })
  @IsBoolean({ message: 'soldOut must be true or false' })
  soldOut!: boolean;
}
