import { ApiProperty } from '@nestjs/swagger';

/**
 * Public menu response DTOs (round 22A) — OpenAPI documentation of the
 * exact presenter output in menu-presenter.ts / menu-public.queries.ts
 * (GET /public/menu and GET /public/menu/items/:slug).
 * Documentation only; nothing here runs at request time.
 *
 * Enum values mirror prisma/schema.prisma (MenuKind, MenuItemStatus,
 * DietaryTagCode, AllergenCode, DishBadge, OrderType); they are spelled
 * out instead of imported so the DTO file stays free of a Prisma-client
 * dependency, matching auth-response.dto.ts style. Variants, modifier
 * options and availability schedules are returned as full Prisma rows
 * by the presenter, so those DTOs carry every column, timestamps
 * included. Nullable means the key is always present with a null value;
 * nothing in the public menu payload is conditionally absent.
 */

export const MENU_KIND_VALUES = [
  'DINE_IN',
  'TAKEOUT',
  'DELIVERY',
  'TASTING',
  'DRINKS',
  'PRIVATE_DINING',
] as const;

/** Only these statuses are ever returned publicly (query filter). */
export const PUBLIC_MENU_ITEM_STATUS_VALUES = ['LIVE', 'SOLD_OUT'] as const;

export const DIETARY_TAG_CODE_VALUES = [
  'VEGETARIAN',
  'VEGAN',
  'GLUTEN_FREE',
  'SPICY',
] as const;

export const ALLERGEN_CODE_VALUES = [
  'NUTS',
  'DAIRY',
  'GLUTEN',
  'SHELLFISH',
  'EGG',
  'SOY',
] as const;

export const DISH_BADGE_VALUES = [
  'NEW',
  'POPULAR',
  'CHEFS_PICK',
  'SIGNATURE',
] as const;

export const ORDER_TYPE_VALUES = ['PICKUP', 'DELIVERY'] as const;

/**
 * Live availability verdict (menu-availability.ts). HIDDEN exists in the
 * evaluator but is unreachable here: hidden/archived items are excluded
 * from both public endpoints.
 */
export const AVAILABILITY_REASON_VALUES = [
  'AVAILABLE',
  'SOLD_OUT',
  'OUTSIDE_SCHEDULE',
] as const;

/** Write-validated on allergen links (menu.validation.ts), not a DB enum. */
export const ALLERGEN_SEVERITY_VALUES = [
  'CONTAINS',
  'MAY_CONTAIN',
  'TRACES',
] as const;

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TIMESTAMP_EXAMPLE = '2026-12-18T00:00:00.000Z';

/** Full MenuAvailabilitySchedule row (item schedules and section schedules). */
export class PublicMenuAvailabilityScheduleDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: ID_EXAMPLE,
    description: 'Set when the schedule belongs to a menu section',
  })
  menuSectionId!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: ID_EXAMPLE,
    description: 'Set when the schedule belongs to a single item',
  })
  menuItemId!: string | null;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: 6,
    example: 5,
    description: '0 = Sunday … 6 = Saturday (restaurant local time)',
  })
  dayOfWeek!: number;

  @ApiProperty({
    pattern: '^([01]\\d|2[0-3]):[0-5]\\d$',
    example: '17:00',
    description: 'Local wall-clock start, HH:MM',
  })
  startTime!: string;

  @ApiProperty({
    pattern: '^([01]\\d|2[0-3]):[0-5]\\d$',
    example: '23:00',
    description:
      'Local wall-clock end, HH:MM; end <= start means the window ' +
      'crosses midnight into the next day',
  })
  endTime!: string;

  @ApiProperty({ example: true })
  isActive!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full MenuItemVariant row (active variants only, sortOrder ascending). */
export class PublicMenuVariantDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: ID_EXAMPLE })
  menuItemId!: string;

  @ApiProperty({ example: 'For two' })
  name!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'EO-DISH-LG' })
  sku!: string | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 4200,
    description:
      'Absolute price in cents; null means use the item base price ' +
      'plus priceDeltaCents',
  })
  priceCents!: number | null;

  @ApiProperty({
    type: 'integer',
    example: 800,
    description: 'Delta over the item base price, in cents (may be negative)',
  })
  priceDeltaCents!: number;

  @ApiProperty({ example: false })
  isDefault!: boolean;

  @ApiProperty({ example: true, description: 'Always true here (inactive variants are filtered out)' })
  isActive!: boolean;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full ModifierOption row, nested under its group. */
export class PublicMenuModifierOptionDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: ID_EXAMPLE })
  groupId!: string;

  @ApiProperty({ example: 'Extra burrata' })
  name!: string;

  @ApiProperty({ type: 'integer', example: 600, description: 'Price delta in cents' })
  priceDeltaCents!: number;

  @ApiProperty({
    example: true,
    description: 'False options are still listed; render them unavailable',
  })
  isAvailable!: boolean;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;
}

/** Modifier group projection (item-owned and shared groups merged, de-duplicated). */
export class PublicMenuModifierGroupDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'Add-ons' })
  name!: string;

  @ApiProperty({ example: false })
  isRequired!: boolean;

  @ApiProperty({ type: 'integer', example: 0, description: 'Minimum options the guest must pick' })
  minSelect!: number;

  @ApiProperty({ type: 'integer', example: 3, description: 'Maximum options the guest may pick' })
  maxSelect!: number;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ type: [PublicMenuModifierOptionDto] })
  options!: PublicMenuModifierOptionDto[];
}

/** Normalised allergen link detail (allergenDetails on the item). */
export class PublicMenuAllergenDetailDto {
  @ApiProperty({ enum: ALLERGEN_CODE_VALUES, example: 'DAIRY' })
  code!: (typeof ALLERGEN_CODE_VALUES)[number];

  @ApiProperty({ example: 'Dairy' })
  name!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    enum: ALLERGEN_SEVERITY_VALUES,
    example: 'CONTAINS',
    description: 'Null when no severity was recorded for the link',
  })
  severity!: (typeof ALLERGEN_SEVERITY_VALUES)[number] | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'In the sauce' })
  notes!: string | null;
}

/** Normalised dietary tag link detail (dietaryDetails on the item). */
export class PublicMenuDietaryDetailDto {
  @ApiProperty({ enum: DIETARY_TAG_CODE_VALUES, example: 'VEGETARIAN' })
  code!: (typeof DIETARY_TAG_CODE_VALUES)[number];

  @ApiProperty({ example: 'Vegetarian' })
  name!: string;
}

/**
 * One public dish (shapePublicItem). The menu tree and the quick-view
 * share this projection; the quick-view adds category/menuSection refs
 * (PublicMenuItemDetailDto). Cost price, version and timestamps of the
 * item itself are never exposed.
 */
export class PublicMenuItemDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'wood-fired-salmon' })
  slug!: string;

  @ApiProperty({ example: 'Wood-Fired Salmon' })
  name!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Charred lemon, salsa verde' })
  description!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Salmon, lemon, herbs' })
  ingredients!: string | null;

  @ApiProperty({ type: 'integer', example: 3400, description: 'Base price in cents' })
  priceCents!: number;

  @ApiProperty({ format: 'uri-reference',
    type: 'string',
    nullable: true,
    example: 'https://images.example.com/salmon.jpg',
  })
  imageUrl!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Wood-fired salmon on a plate' })
  imageAlt!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Photo by Jane Doe' })
  imageCredit!: string | null;

  @ApiProperty({
    enum: PUBLIC_MENU_ITEM_STATUS_VALUES,
    example: 'LIVE',
    description: 'Hidden/archived items are never returned publicly',
  })
  status!: (typeof PUBLIC_MENU_ITEM_STATUS_VALUES)[number];

  @ApiProperty({
    example: false,
    description: '86d: visible on the menu, marked sold out, not orderable',
  })
  soldOut!: boolean;

  @ApiProperty({
    example: true,
    description:
      'Live availability at the response localDate/localTime: status, ' +
      'item/section schedules and the availableDays/From/To shorthand ' +
      'already evaluated server-side',
  })
  availableNow!: boolean;

  @ApiProperty({ enum: AVAILABILITY_REASON_VALUES, example: 'AVAILABLE' })
  availabilityReason!: (typeof AVAILABILITY_REASON_VALUES)[number];

  @ApiProperty({
    type: [String],
    enum: DIETARY_TAG_CODE_VALUES,
    example: ['GLUTEN_FREE'],
    description: 'Denormalised dietary codes; see dietaryDetails for names',
  })
  dietaryTags!: Array<(typeof DIETARY_TAG_CODE_VALUES)[number]>;

  @ApiProperty({
    type: [String],
    enum: ALLERGEN_CODE_VALUES,
    example: ['DAIRY'],
    description: 'Denormalised allergen codes; see allergenDetails for severity/notes',
  })
  allergens!: Array<(typeof ALLERGEN_CODE_VALUES)[number]>;

  @ApiProperty({ type: [PublicMenuAllergenDetailDto] })
  allergenDetails!: PublicMenuAllergenDetailDto[];

  @ApiProperty({ type: [PublicMenuDietaryDetailDto] })
  dietaryDetails!: PublicMenuDietaryDetailDto[];

  @ApiProperty({ type: [String], enum: DISH_BADGE_VALUES, example: ['SIGNATURE'] })
  badges!: Array<(typeof DISH_BADGE_VALUES)[number]>;

  @ApiProperty({ example: true })
  isSignature!: boolean;

  @ApiProperty({
    type: [String],
    enum: ORDER_TYPE_VALUES,
    example: ['PICKUP', 'DELIVERY'],
    description: 'Order types this dish can be ordered for',
  })
  orderableFor!: Array<(typeof ORDER_TYPE_VALUES)[number]>;

  @ApiProperty({ example: false })
  dineInOnly!: boolean;

  @ApiProperty({ type: 'integer', example: 20, description: 'Preparation time in minutes' })
  prepMinutes!: number;

  @ApiProperty({ type: [String], example: ['Mild', 'Medium', 'Hot'] })
  spiceLevels!: string[];

  @ApiProperty({
    type: [Number],
    example: [5, 6],
    description: 'Days the dish is offered (0 = Sunday … 6 = Saturday); empty = every day',
  })
  availableDays!: number[];

  @ApiProperty({
    type: 'string',
    nullable: true,
    pattern: '^([01]\\d|2[0-3]):[0-5]\\d$',
    example: '17:00',
    description: 'Daily window start (local HH:MM); explicit schedules win over this shorthand',
  })
  availableFrom!: string | null;

  @ApiProperty({
    type: 'string',
    nullable: true,
    pattern: '^([01]\\d|2[0-3]):[0-5]\\d$',
    example: '23:00',
    description: 'Daily window end (local HH:MM); end <= start crosses midnight',
  })
  availableTo!: string | null;

  @ApiProperty({
    type: [PublicMenuAvailabilityScheduleDto],
    description:
      "The item's own availability schedule rows. Section schedules " +
      'also feed availableNow but are listed on the section, not here.',
  })
  schedules!: PublicMenuAvailabilityScheduleDto[];

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ example: ID_EXAMPLE })
  categoryId!: string;

  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE })
  menuSectionId!: string | null;

  @ApiProperty({ type: [PublicMenuVariantDto] })
  variants!: PublicMenuVariantDto[];

  @ApiProperty({ type: [PublicMenuModifierGroupDto] })
  modifierGroups!: PublicMenuModifierGroupDto[];
}

/** Category node in the menu tree (only categories with items are kept). */
export class PublicMenuCategoryDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'mains' })
  slug!: string;

  @ApiProperty({ example: 'Mains' })
  name!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'From the wood fire' })
  description!: string | null;

  @ApiProperty({ type: 'integer', example: 1 })
  sortOrder!: number;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: ID_EXAMPLE,
    description:
      'Section this category belongs to; in standaloneCategories it ' +
      'may point at a section outside the returned menus',
  })
  menuSectionId!: string | null;

  @ApiProperty({ type: [PublicMenuItemDto] })
  items!: PublicMenuItemDto[];
}

/** Section node in the menu tree (only sections with content are kept). */
export class PublicMenuSectionDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'dinner' })
  slug!: string;

  @ApiProperty({ example: 'Dinner' })
  name!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Served from 17:00' })
  description!: string | null;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({
    type: [PublicMenuAvailabilityScheduleDto],
    description: 'Section availability windows; they also gate every item in the section',
  })
  schedules!: PublicMenuAvailabilityScheduleDto[];

  @ApiProperty({ type: [PublicMenuCategoryDto] })
  categories!: PublicMenuCategoryDto[];

  @ApiProperty({
    type: [PublicMenuItemDto],
    description:
      'Items attached directly to the section that are not already ' +
      'shown under one of its categories',
  })
  items!: PublicMenuItemDto[];
}

/** One menu (Dinner / Drinks / Tasting …) in the public tree. */
export class PublicMenuDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'dinner' })
  slug!: string;

  @ApiProperty({ example: 'Dinner' })
  name!: string;

  @ApiProperty({ enum: MENU_KIND_VALUES, example: 'DINE_IN' })
  kind!: (typeof MENU_KIND_VALUES)[number];

  @ApiProperty({ type: 'string', nullable: true, example: 'Wood-fired, seasonal' })
  description!: string | null;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ type: [PublicMenuSectionDto] })
  sections!: PublicMenuSectionDto[];
}

/** The filters actually applied, echoed back (parsePublicMenuFilters). */
export class PublicMenuFiltersDto {
  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'salmon',
    description: 'Trimmed search text; null when no search was given',
  })
  search!: string | null;

  @ApiProperty({
    type: [String],
    enum: DIETARY_TAG_CODE_VALUES,
    example: ['VEGAN'],
    description: 'Dishes must carry EVERY listed dietary tag',
  })
  dietary!: Array<(typeof DIETARY_TAG_CODE_VALUES)[number]>;

  @ApiProperty({
    type: [String],
    enum: ALLERGEN_CODE_VALUES,
    example: ['NUTS'],
    description: 'Dishes carrying ANY listed allergen (any severity) are excluded',
  })
  excludeAllergens!: Array<(typeof ALLERGEN_CODE_VALUES)[number]>;

  @ApiProperty({
    type: 'boolean',
    nullable: true,
    example: true,
    description: 'Null when the signature filter was not given',
  })
  signature!: boolean | null;
}

/** data of GET /public/menu. */
export class PublicMenuResponseDto {
  @ApiProperty({
    example: 'America/New_York',
    description: 'IANA timezone the local date/time and availability were evaluated in',
  })
  timezone!: string;

  @ApiProperty({ format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-12-18' })
  localDate!: string;

  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '19:30' })
  localTime!: string;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: 6,
    example: 5,
    description: '0 = Sunday … 6 = Saturday, in the restaurant timezone',
  })
  dayOfWeek!: number;

  @ApiProperty({ type: PublicMenuFiltersDto })
  filters!: PublicMenuFiltersDto;

  @ApiProperty({
    type: 'integer',
    example: 42,
    description:
      'Live/sold-out items matching the filters, before tree pruning ' +
      '(an item outside every returned menu still counts)',
  })
  totalItems!: number;

  @ApiProperty({ type: [PublicMenuDto] })
  menus!: PublicMenuDto[];

  @ApiProperty({
    type: [PublicMenuCategoryDto],
    description:
      'Categories with items that belong to no returned section, so ' +
      'no dish is lost when menus/sections are not configured',
  })
  standaloneCategories!: PublicMenuCategoryDto[];
}

/** Category reference on the dish quick-view. */
export class PublicMenuItemCategoryRefDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'mains' })
  slug!: string;

  @ApiProperty({ example: 'Mains' })
  name!: string;
}

/** Menu reference nested in the quick-view section reference. */
export class PublicMenuRefDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'dinner' })
  slug!: string;

  @ApiProperty({ example: 'Dinner' })
  name!: string;

  @ApiProperty({ enum: MENU_KIND_VALUES, example: 'DINE_IN' })
  kind!: (typeof MENU_KIND_VALUES)[number];
}

/** Section reference on the dish quick-view. */
export class PublicMenuItemSectionRefDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'dinner' })
  slug!: string;

  @ApiProperty({ example: 'Dinner' })
  name!: string;

  @ApiProperty({ type: PublicMenuRefDto })
  menu!: PublicMenuRefDto;
}

/** Quick-view dish: the shared item projection plus category/section refs. */
export class PublicMenuItemDetailDto extends PublicMenuItemDto {
  @ApiProperty({
    type: PublicMenuItemCategoryRefDto,
    nullable: true,
    description: 'Null when the category is inactive/deleted (section still visible)',
  })
  category!: PublicMenuItemCategoryRefDto | null;

  @ApiProperty({
    type: PublicMenuItemSectionRefDto,
    nullable: true,
    description: 'Null when the item has no visible section',
  })
  menuSection!: PublicMenuItemSectionRefDto | null;
}

/** data of GET /public/menu/items/:slug. */
export class PublicMenuItemResponseDto {
  @ApiProperty({ example: 'America/New_York' })
  timezone!: string;

  @ApiProperty({ format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-12-18' })
  localDate!: string;

  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '19:30' })
  localTime!: string;

  @ApiProperty({ type: PublicMenuItemDetailDto })
  item!: PublicMenuItemDetailDto;
}
