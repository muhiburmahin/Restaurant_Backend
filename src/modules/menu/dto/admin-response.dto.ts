import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../../public-content/public-content-response.dto';
import {
  ALLERGEN_CODE_VALUES,
  DIETARY_TAG_CODE_VALUES,
  DISH_BADGE_VALUES,
  MENU_KIND_VALUES,
  ORDER_TYPE_VALUES,
  PublicMenuAvailabilityScheduleDto,
  PublicMenuModifierOptionDto,
  PublicMenuVariantDto,
} from './public-response.dto';
import { ReorderEntryDto } from './reorder.dto';

/**
 * Admin menu response DTOs (round 24B) — OpenAPI documentation of the
 * exact shapes returned by MenuAdminCatalogueCommands /
 * MenuAdminOptionsCommands. Documentation only; nothing here runs at
 * request time.
 *
 * Admin reads/writes return full Prisma rows (draft/hidden/archived
 * status, cost price, version, deletedAt and timestamps included),
 * unlike the public projection. Where the admin shape is identical to
 * the public one the public DTO is reused (modifier options,
 * availability schedules). Nullable means the key is always present
 * with a null value.
 */

/** Every MenuItemStatus, including admin-only HIDDEN / ARCHIVED. */
export const MENU_ITEM_STATUS_VALUES = ['LIVE', 'SOLD_OUT', 'HIDDEN', 'ARCHIVED'] as const;

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TIMESTAMP_EXAMPLE = '2026-12-18T00:00:00.000Z';

/** Full Menu row. */
export class AdminMenuDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) locationId!: string | null;
  @ApiProperty({ type: 'string', example: 'ember-oak' }) slug!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ enum: MENU_KIND_VALUES, example: 'DINE_IN' })
  kind!: (typeof MENU_KIND_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** Relation counts (_count). */
export class AdminMenuCountDto {
  @ApiProperty({ type: 'integer', example: 3 }) sections!: number;
}

/** Menu row plus section count (admin list). */
export class AdminMenuListItemDto extends AdminMenuDto {
  @ApiProperty({ type: AdminMenuCountDto }) _count!: AdminMenuCountDto;
}

/** data of GET /admin/menu/menus. */
export class AdminMenuListResponseDto {
  @ApiProperty({ type: [AdminMenuListItemDto] }) items!: AdminMenuListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full MenuSection row. */
export class AdminMenuSectionDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) menuId!: string;
  @ApiProperty({ type: 'string', example: 'ember-oak' }) slug!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** Relation counts (_count). */
export class AdminMenuSectionCountDto {
  @ApiProperty({ type: 'integer', example: 3 }) categories!: number;
  @ApiProperty({ type: 'integer', example: 3 }) items!: number;
}

/** Section row plus schedules and counts (admin list). */
export class AdminMenuSectionListItemDto extends AdminMenuSectionDto {
  @ApiProperty({ type: [PublicMenuAvailabilityScheduleDto] })
  schedules!: PublicMenuAvailabilityScheduleDto[];
  @ApiProperty({ type: AdminMenuSectionCountDto }) _count!: AdminMenuSectionCountDto;
}

/** data of GET /admin/menu/sections. */
export class AdminMenuSectionListResponseDto {
  @ApiProperty({ type: [AdminMenuSectionListItemDto] }) items!: AdminMenuSectionListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full MenuCategory row. */
export class AdminMenuCategoryDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'ember-oak' }) slug!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) menuSectionId!:
    string | null;
}

/** Relation counts (_count). */
export class AdminMenuCategoryCountDto {
  @ApiProperty({ type: 'integer', example: 3 }) items!: number;
}

/** Category row plus item count (admin list). */
export class AdminMenuCategoryListItemDto extends AdminMenuCategoryDto {
  @ApiProperty({ type: AdminMenuCategoryCountDto }) _count!: AdminMenuCategoryCountDto;
}

/** data of GET /admin/menu/categories. */
export class AdminMenuCategoryListResponseDto {
  @ApiProperty({ type: [AdminMenuCategoryListItemDto] }) items!: AdminMenuCategoryListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full MenuItem row, admin-only fields included (costPriceCents, HIDDEN/ARCHIVED status, version, deletedAt). */
export class AdminMenuItemDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) categoryId!: string;
  @ApiProperty({ type: 'string', example: 'ember-oak' }) slug!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) ingredients!: string | null;
  @ApiProperty({ type: 'integer', example: 2400 }) priceCents!: number;
  @ApiProperty({ type: 'integer', nullable: true, example: 900 }) costPriceCents!: number | null;
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/image.jpg' })
  imageUrl!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Wood-fired salmon' }) imageAlt!:
    string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) imageCredit!: string | null;
  @ApiProperty({ enum: MENU_ITEM_STATUS_VALUES, example: 'LIVE' })
  status!: (typeof MENU_ITEM_STATUS_VALUES)[number];
  @ApiProperty({ enum: DIETARY_TAG_CODE_VALUES, isArray: true, example: ['VEGETARIAN'] })
  dietaryTags!: Array<(typeof DIETARY_TAG_CODE_VALUES)[number]>;
  @ApiProperty({ enum: ALLERGEN_CODE_VALUES, isArray: true, example: ['NUTS'] }) allergens!: Array<
    (typeof ALLERGEN_CODE_VALUES)[number]
  >;
  @ApiProperty({ enum: DISH_BADGE_VALUES, isArray: true, example: ['NEW'] }) badges!: Array<
    (typeof DISH_BADGE_VALUES)[number]
  >;
  @ApiProperty({ example: false }) isSignature!: boolean;
  @ApiProperty({ enum: ORDER_TYPE_VALUES, isArray: true, example: ['PICKUP'] })
  orderableFor!: Array<(typeof ORDER_TYPE_VALUES)[number]>;
  @ApiProperty({ example: false }) dineInOnly!: boolean;
  @ApiProperty({ type: 'integer', example: 15 }) prepMinutes!: number;
  @ApiProperty({ type: [String], example: ['Mild', 'Medium'] }) spiceLevels!: string[];
  @ApiProperty({ type: 'array', items: { type: 'integer' }, example: [1, 2, 3, 4, 5] })
  availableDays!: number[];
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '17:00' }) availableFrom!: string | null;
  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', type: 'string', nullable: true, example: '23:00' }) availableTo!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) menuSectionId!:
    string | null;
  @ApiProperty({ type: 'integer', example: 1 }) version!: number;
}

/** Category reference selected on admin item reads. */
export class AdminMenuCategoryRefDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Mains' }) name!: string;
  @ApiProperty({ example: 'mains' }) slug!: string;
}

/** Relation counts (_count). */
export class AdminMenuItemCountDto {
  @ApiProperty({ type: 'integer', example: 3 }) variants!: number;
  @ApiProperty({ type: 'integer', example: 3 }) modifierGroups!: number;
}

/** Item row plus category ref and counts (admin list). */
export class AdminMenuItemListItemDto extends AdminMenuItemDto {
  @ApiProperty({ type: AdminMenuCategoryRefDto }) category!: AdminMenuCategoryRefDto;
  @ApiProperty({ type: AdminMenuItemCountDto }) _count!: AdminMenuItemCountDto;
}

/** Zero-filled count per status, scoped to the list filters except status itself. */
export class AdminMenuItemStatusCountsDto {
  @ApiProperty({ type: 'integer', example: 3 }) LIVE!: number;
  @ApiProperty({ type: 'integer', example: 3 }) SOLD_OUT!: number;
  @ApiProperty({ type: 'integer', example: 3 }) HIDDEN!: number;
  @ApiProperty({ type: 'integer', example: 3 }) ARCHIVED!: number;
}

/** data of GET /admin/menu/items. */
export class AdminMenuItemListResponseDto {
  @ApiProperty({ type: [AdminMenuItemListItemDto] }) items!: AdminMenuItemListItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: AdminMenuItemStatusCountsDto }) statusCounts!: AdminMenuItemStatusCountsDto;
}

/** Full ModifierGroup row (menuItemId null = shared group linked via itemModifierGroups). */
export class AdminModifierGroupDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) menuItemId!: string | null;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ example: false }) isRequired!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) minSelect!: number;
  @ApiProperty({ type: 'integer', example: 1 }) maxSelect!: number;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
}

/** Modifier group row with its options (sortOrder ascending). */
export class AdminModifierGroupWithOptionsDto extends AdminModifierGroupDto {
  @ApiProperty({ type: [PublicMenuModifierOptionDto] }) options!: PublicMenuModifierOptionDto[];
}

/** Shared-group link row with the linked group and its options. */
export class AdminMenuItemModifierGroupLinkDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) menuItemId!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) modifierGroupId!: string;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: AdminModifierGroupWithOptionsDto })
  modifierGroup!: AdminModifierGroupWithOptionsDto;
}

/** Full Allergen row. */
export class AdminAllergenDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: ALLERGEN_CODE_VALUES, example: 'NUTS' })
  code!: (typeof ALLERGEN_CODE_VALUES)[number];
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Allergen link row (severity/notes are admin-recorded) with the allergen. */
export class AdminMenuItemAllergenLinkDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) menuItemId!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) allergenId!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'CONTAINS' }) severity!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) notes!: string | null;
  @ApiProperty({ type: AdminAllergenDto }) allergen!: AdminAllergenDto;
}

/** Full DietaryTag row. */
export class AdminDietaryTagDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: DIETARY_TAG_CODE_VALUES, example: 'VEGETARIAN' })
  code!: (typeof DIETARY_TAG_CODE_VALUES)[number];
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) description!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Dietary-tag link row with the tag. */
export class AdminMenuItemDietaryTagLinkDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) menuItemId!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) dietaryTagId!: string;
  @ApiProperty({ type: AdminDietaryTagDto }) dietaryTag!: AdminDietaryTagDto;
}

/** Section reference selected on the admin item detail. */
export class AdminMenuSectionRefDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Dinner' }) name!: string;
  @ApiProperty({ example: 'dinner' }) slug!: string;
  @ApiProperty({ example: ID_EXAMPLE }) menuId!: string;
}

/** data of GET /admin/menu/items/:id (also returned by the allergen / dietary-tag / modifier-group replace endpoints). Variants are active-only. */
export class AdminMenuItemDetailDto extends AdminMenuItemDto {
  @ApiProperty({
    type: [PublicMenuVariantDto],
    description: 'Active variants only, sortOrder ascending',
  })
  variants!: PublicMenuVariantDto[];
  @ApiProperty({ type: [AdminModifierGroupWithOptionsDto], description: 'Item-owned groups' })
  modifierGroups!: AdminModifierGroupWithOptionsDto[];
  @ApiProperty({
    type: [AdminMenuItemModifierGroupLinkDto],
    description: 'Shared groups linked to this item',
  })
  itemModifierGroups!: AdminMenuItemModifierGroupLinkDto[];
  @ApiProperty({ type: [AdminMenuItemAllergenLinkDto] })
  itemAllergens!: AdminMenuItemAllergenLinkDto[];
  @ApiProperty({ type: [AdminMenuItemDietaryTagLinkDto] })
  itemDietaryTags!: AdminMenuItemDietaryTagLinkDto[];
  @ApiProperty({ type: [PublicMenuAvailabilityScheduleDto] })
  availabilitySchedules!: PublicMenuAvailabilityScheduleDto[];
  @ApiProperty({ type: AdminMenuCategoryRefDto }) category!: AdminMenuCategoryRefDto;
  @ApiProperty({ type: AdminMenuSectionRefDto, nullable: true })
  menuSection!: AdminMenuSectionRefDto | null;
}

/** Full MenuItemVariant row (inactive variants included, unlike the public menu). */
export class AdminMenuVariantDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) menuItemId!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'EO-DISH-LG' }) sku!: string | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 2400 }) priceCents!: number | null;
  @ApiProperty({ type: 'integer', example: 600 }) priceDeltaCents!: number;
  @ApiProperty({ example: false }) isDefault!: boolean;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of GET /admin/menu/variants. */
export class AdminMenuVariantListResponseDto {
  @ApiProperty({ type: [AdminMenuVariantDto] }) items!: AdminMenuVariantDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/menu/modifier-groups. */
export class AdminModifierGroupListResponseDto {
  @ApiProperty({ type: [AdminModifierGroupWithOptionsDto] })
  items!: AdminModifierGroupWithOptionsDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/menu/modifier-options. */
export class AdminModifierOptionListResponseDto {
  @ApiProperty({ type: [PublicMenuModifierOptionDto] }) items!: PublicMenuModifierOptionDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/menu/allergens. */
export class AdminAllergenListResponseDto {
  @ApiProperty({ type: [AdminAllergenDto] }) items!: AdminAllergenDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/menu/dietary-tags. */
export class AdminDietaryTagListResponseDto {
  @ApiProperty({ type: [AdminDietaryTagDto] }) items!: AdminDietaryTagDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/menu/schedules. */
export class AdminMenuScheduleListResponseDto {
  @ApiProperty({ type: [PublicMenuAvailabilityScheduleDto] })
  items!: PublicMenuAvailabilityScheduleDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of the admin menu DELETE endpoints (soft or hard delete). */
export class MenuDeletedResponseDto {
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
}

/** data of POST /admin/menu/items/:id/86. */
export class AdminMenuItem86ResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'Wood-fired salmon' }) name!: string;
  @ApiProperty({ enum: ['LIVE', 'SOLD_OUT'], example: 'SOLD_OUT' }) status!: 'LIVE' | 'SOLD_OUT';
  @ApiProperty({ example: true }) soldOut!: boolean;
  @ApiProperty({
    example: true,
    description: 'False when the item was already in the requested state (idempotent)',
  })
  changed!: boolean;
}

/** data of the admin menu reorder endpoints (echoes the applied entries). */
export class AdminMenuReorderResponseDto {
  @ApiProperty({ type: 'integer', example: 3, description: 'Number of entries reordered' })
  reordered!: number;
  @ApiProperty({ type: [ReorderEntryDto] }) items!: ReorderEntryDto[];
}
