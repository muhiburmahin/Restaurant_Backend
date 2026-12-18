/**
 * Menu validation — checks every menu create/update request (items, prices,
 * allergens, schedules) before it reaches the service.
 */
import { z } from 'zod';
import {
  formatBoundValue,
  formatCharBound,
} from '../../common/validation/zod-helpers';
import { SLUG_PATTERN, TIME_PATTERN } from '../../common/dto/validators';
import { isSafeImageUrl } from './dto';

/**
 * Round-7 Zod schemas mirroring menu/dto.ts. Every object (including
 * nested link/reorder entries) is .strict(): unknown keys are
 * rejected with a field-level envelope error (see ZodValidationPipe).
 * Nullable fields mirror the DTO `| null` types (null clears the
 * stored value); list queries re-add the skip/take getters the
 * service reads from PaginationDto.
 */

const str = (field: string, max: number, min = 0) =>
  z
    .string({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a string`,
    })
    .min(min, { message: `${field} must be at least ${formatCharBound(min)} characters` })
    .max(max, { message: `${field} must be at most ${formatCharBound(max)} characters` });

const int = (field: string, min: number, max: number) =>
  z
    .number({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a whole number`,
    })
    .int({ message: `${field} must be a whole number` })
    .min(min, { message: `${field} must be at least ${formatBoundValue(field, min)}` })
    .max(max, { message: `${field} must be at most ${formatBoundValue(field, max)}` });

const bool = (field: string) =>
  z.boolean({
    required_error: `${field} is required`,
    invalid_type_error: `${field} must be true or false`,
  });

const enumOf = <T extends readonly [string, ...string[]]>(
  field: string,
  values: T,
) =>
  z.enum(values, {
    required_error: `${field} is required`,
    message: `${field} must be one of ${values.join(', ')}`,
  });

const enumArray = <T extends readonly [string, ...string[]]>(
  field: string,
  values: T,
) =>
  z
    .array(enumOf(field, values), {
      invalid_type_error: `${field} must be an array`,
    })
    .max(32, { message: `${field} must contain at most 32 entries` });

/** Int that also accepts an integer string (raw query form). */
const coercedInt = (field: string, min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v),
    int(field, min, max),
  );

const listQuery = <T extends z.ZodRawShape>(extra: T) =>
  z
    .object({
      page: coercedInt('page', 1, 10_000).default(1),
      limit: coercedInt('limit', 1, 100).default(20),
      sort: str('sort', 200).optional(),
      search: str('search', 200).optional(),
      ...extra,
    })
    .strict()
    .transform((q) => {
      const page = q.page ?? 1;
      const limit = q.limit ?? 20;
      return { ...q, page, limit, skip: (page - 1) * limit, take: limit };
    });

const slug = (max: number) =>
  str('slug', max).regex(SLUG_PATTERN, {
    message:
      'slug must use lowercase letters, numbers and single hyphens (for example "dining-room")',
  });

const sortOrder = () => int('sortOrder', 0, 1_000_000).optional();
const name = (max: number) => str('name', max, 1);
const description = (max: number) => str('description', max).nullable().optional();
const isActive = () => bool('isActive').optional();
const timeOfDay = (field: string) =>
  str(field, 5).regex(TIME_PATTERN, {
    message: `${field} must be a 24-hour time in HH:MM format (for example "17:00")`,
  });

const MENU_KINDS = [
  'DINE_IN',
  'TAKEOUT',
  'DELIVERY',
  'TASTING',
  'DRINKS',
  'PRIVATE_DINING',
] as const;
const ITEM_STATUSES = ['LIVE', 'SOLD_OUT', 'HIDDEN', 'ARCHIVED'] as const;
const DIETARY_CODES = ['VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'SPICY'] as const;
const ALLERGEN_CODES = ['NUTS', 'DAIRY', 'GLUTEN', 'SHELLFISH', 'EGG', 'SOY'] as const;
const BADGES = ['NEW', 'POPULAR', 'CHEFS_PICK', 'SIGNATURE'] as const;

export const menuIdParamSchema = str('id', 128, 1);
export const menuSlugParamSchema = str('slug', 128, 1);

// ------------------------------------------------------------------- public
/** Comma-separated and/or repeated code list; code validity stays in the service. */
const codeList = (field: string) =>
  z.union(
    [
      str(field, 200),
      z.array(str(field, 200)).max(20, {
        message: `${field} must contain at most 20 entries`,
      }),
    ],
    { errorMap: () => ({ message: `${field} must be a string or a list of strings` }) },
  );

export const publicMenuQuerySchema = z
  .object({
    menu: str('menu', 80).optional(),
    kind: enumOf('kind', MENU_KINDS).optional(),
    search: str('search', 200).optional(),
    dietary: codeList('dietary').optional(),
    excludeAllergens: codeList('excludeAllergens').optional(),
    signature: z
      .union(
        [
          bool('signature'),
          str('signature', 10).regex(/^(true|false|1|0)?$/i, {
            message: 'signature must be true or false',
          }),
        ],
        { errorMap: () => ({ message: 'signature must be true or false' }) },
      )
      .optional(),
  })
  .strict();

// --------------------------------------------------------------------- menu
const menuShape = {
  locationId: str('locationId', 60).nullable().optional(),
  slug: slug(80).optional(),
  kind: enumOf('kind', MENU_KINDS).optional(),
  description: description(1000),
  isActive: isActive(),
  sortOrder: sortOrder(),
};

export const createMenuSchema = z
  .object({ ...menuShape, name: name(120) })
  .strict();
export const updateMenuSchema = z
  .object({ ...menuShape, name: name(120).optional() })
  .strict();

// ------------------------------------------------------------------ section
export const createMenuSectionSchema = z
  .object({
    menuId: str('menuId', 60, 1),
    slug: slug(80).optional(),
    name: name(120),
    description: description(1000),
    sortOrder: sortOrder(),
    isActive: isActive(),
  })
  .strict();
export const updateMenuSectionSchema = z
  .object({
    slug: slug(80).optional(),
    name: name(120).optional(),
    description: description(1000),
    sortOrder: sortOrder(),
    isActive: isActive(),
  })
  .strict();
export const sectionsListQuerySchema = listQuery({
  menuId: str('menuId', 60).optional(),
});

// ----------------------------------------------------------------- category
const categoryShape = {
  slug: slug(80).optional(),
  description: description(1000),
  sortOrder: sortOrder(),
  isActive: isActive(),
  menuSectionId: str('menuSectionId', 60).nullable().optional(),
};
export const createMenuCategorySchema = z
  .object({ ...categoryShape, name: name(120) })
  .strict();
export const updateMenuCategorySchema = z
  .object({ ...categoryShape, name: name(120).optional() })
  .strict();
export const categoriesListQuerySchema = listQuery({
  menuSectionId: str('menuSectionId', 60).optional(),
});

// --------------------------------------------------------------------- item
const itemShape = {
  menuSectionId: str('menuSectionId', 60).nullable().optional(),
  slug: slug(100).optional(),
  description: description(2000),
  ingredients: str('ingredients', 2000).nullable().optional(),
  costPriceCents: int('costPriceCents', 0, 1_000_000).nullable().optional(),
  imageUrl: str('imageUrl', 1000)
    .refine(isSafeImageUrl, {
      message:
        'imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)',
    })
    .nullable()
    .optional(),
  imageAlt: str('imageAlt', 300).nullable().optional(),
  imageCredit: str('imageCredit', 300).nullable().optional(),
  status: enumOf('status', ITEM_STATUSES).optional(),
  dietaryTags: enumArray('dietaryTags', DIETARY_CODES).optional(),
  allergens: enumArray('allergens', ALLERGEN_CODES).optional(),
  badges: enumArray('badges', BADGES).optional(),
  isSignature: bool('isSignature').optional(),
  orderableFor: enumArray('orderableFor', ['PICKUP', 'DELIVERY']).optional(),
  dineInOnly: bool('dineInOnly').optional(),
  prepMinutes: int('prepMinutes', 0, 600).optional(),
  spiceLevels: z
    .array(str('spiceLevels', 40), {
      invalid_type_error: 'spiceLevels must be an array of strings',
    })
    .max(20, { message: 'spiceLevels must contain at most 20 entries' })
    .optional(),
  availableDays: z
    .array(int('availableDays', 0, 6), {
      invalid_type_error: 'availableDays must be an array of day numbers 0-6',
    })
    .max(7, { message: 'availableDays must contain at most 7 entries' })
    .optional(),
  availableFrom: timeOfDay('availableFrom').nullable().optional(),
  availableTo: timeOfDay('availableTo').nullable().optional(),
  sortOrder: sortOrder(),
};

export const createMenuItemSchema = z
  .object({
    ...itemShape,
    categoryId: str('categoryId', 60, 1),
    name: name(160),
    priceCents: int('priceCents', 0, 1_000_000),
  })
  .strict();
export const updateMenuItemSchema = z
  .object({
    ...itemShape,
    categoryId: str('categoryId', 60, 1).optional(),
    name: name(160).optional(),
    priceCents: int('priceCents', 0, 1_000_000).optional(),
    version: int('version', 1, 1_000_000_000).optional(),
  })
  .strict();
export const itemsListQuerySchema = listQuery({
  categoryId: str('categoryId', 60).optional(),
  menuSectionId: str('menuSectionId', 60).optional(),
  status: enumOf('status', ITEM_STATUSES).optional(),
});
export const toggle86Schema = z
  .object({ soldOut: bool('soldOut') })
  .strict();

// ------------------------------------------------------------------ variant
const variantShape = {
  sku: str('sku', 60).nullable().optional(),
  priceCents: int('priceCents', 0, 1_000_000).nullable().optional(),
  priceDeltaCents: int('priceDeltaCents', -1_000_000, 1_000_000).optional(),
  isDefault: bool('isDefault').optional(),
  isActive: isActive(),
  sortOrder: sortOrder(),
};
export const createVariantSchema = z
  .object({
    ...variantShape,
    menuItemId: str('menuItemId', 60, 1),
    name: name(80),
  })
  .strict();
export const updateVariantSchema = z
  .object({ ...variantShape, name: name(80).optional() })
  .strict();
export const variantsListQuerySchema = listQuery({
  menuItemId: str('menuItemId', 60).optional(),
});

// ---------------------------------------------------------------- modifiers
const modifierGroupShape = {
  menuItemId: str('menuItemId', 60).nullable().optional(),
  isRequired: bool('isRequired').optional(),
  minSelect: int('minSelect', 0, 50).optional(),
  maxSelect: int('maxSelect', 1, 50).optional(),
  sortOrder: sortOrder(),
};
export const createModifierGroupSchema = z
  .object({ ...modifierGroupShape, name: name(120) })
  .strict();
export const updateModifierGroupSchema = z
  .object({ ...modifierGroupShape, name: name(120).optional() })
  .strict();
export const modifierGroupsListQuerySchema = listQuery({
  menuItemId: str('menuItemId', 60).optional(),
});

const modifierOptionShape = {
  priceDeltaCents: int('priceDeltaCents', -1_000_000, 1_000_000).optional(),
  isAvailable: bool('isAvailable').optional(),
  sortOrder: sortOrder(),
};
export const createModifierOptionSchema = z
  .object({
    ...modifierOptionShape,
    groupId: str('groupId', 60, 1),
    name: name(120),
  })
  .strict();
export const updateModifierOptionSchema = z
  .object({ ...modifierOptionShape, name: name(120).optional() })
  .strict();
export const modifierOptionsListQuerySchema = listQuery({
  groupId: str('groupId', 60).optional(),
});

// ------------------------------------------------------- allergen / dietary
const tagShape = {
  description: description(1000),
  sortOrder: sortOrder(),
  isActive: isActive(),
};
export const createAllergenSchema = z
  .object({ ...tagShape, code: enumOf('code', ALLERGEN_CODES), name: name(120) })
  .strict();
export const updateAllergenSchema = z
  .object({ ...tagShape, name: name(120).optional() })
  .strict();
export const createDietaryTagSchema = z
  .object({ ...tagShape, code: enumOf('code', DIETARY_CODES), name: name(120) })
  .strict();
export const updateDietaryTagSchema = z
  .object({ ...tagShape, name: name(120).optional() })
  .strict();

export const allergenLinkSchema = z
  .object({
    allergenId: str('allergenId', 60, 1),
    severity: enumOf('severity', ['CONTAINS', 'MAY_CONTAIN', 'TRACES'])
      .nullable()
      .optional(),
    notes: str('notes', 500).nullable().optional(),
  })
  .strict();
export const setItemAllergensSchema = z
  .object({
    allergens: z
      .array(allergenLinkSchema, {
        invalid_type_error: 'allergens must be an array',
      })
      .max(100, { message: 'allergens must contain at most 100 entries' }),
  })
  .strict();

const idArray = (field: string) =>
  z
    .array(str(field, 128), {
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be an array of ids`,
    })
    .max(200, { message: `${field} must contain at most 200 ids` });

export const setItemDietaryTagsSchema = z
  .object({ dietaryTagIds: idArray('dietaryTagIds') })
  .strict();
export const setItemModifierGroupsSchema = z
  .object({ modifierGroupIds: idArray('modifierGroupIds') })
  .strict();

// ---------------------------------------------------------------- schedules
export const createScheduleSchema = z
  .object({
    menuSectionId: str('menuSectionId', 60).nullable().optional(),
    menuItemId: str('menuItemId', 60).nullable().optional(),
    dayOfWeek: int('dayOfWeek', 0, 6),
    startTime: timeOfDay('startTime'),
    endTime: timeOfDay('endTime'),
    isActive: isActive(),
  })
  .strict();
export const updateScheduleSchema = z
  .object({
    dayOfWeek: int('dayOfWeek', 0, 6).optional(),
    startTime: timeOfDay('startTime').optional(),
    endTime: timeOfDay('endTime').optional(),
    isActive: isActive(),
  })
  .strict();
export const schedulesListQuerySchema = listQuery({
  menuItemId: str('menuItemId', 60).optional(),
  menuSectionId: str('menuSectionId', 60).optional(),
});

// ------------------------------------------------------------------ reorder
export const reorderSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: str('id', 60, 1),
            sortOrder: int('sortOrder', 0, 1_000_000),
          })
          .strict(),
        {
          required_error: 'items is required',
          invalid_type_error: 'items must be an array of {id, sortOrder}',
        },
      )
      .max(500, {
        message: 'items must contain at most 500 entries; reorder in batches',
      }),
  })
  .strict();

/** Plain ListQueryDto endpoints (menus / allergens / dietary-tags lists). */
export const menuListQuerySchema = listQuery({});
