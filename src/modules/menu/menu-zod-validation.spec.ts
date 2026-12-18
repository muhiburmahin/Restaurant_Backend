import type { ZodTypeAny } from 'zod';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import type { ValidationFieldError } from '../../common/errors/validation-details';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  createAllergenSchema,
  createMenuItemSchema,
  createMenuSchema,
  createModifierGroupSchema,
  createScheduleSchema,
  createVariantSchema,
  itemsListQuerySchema,
  menuListQuerySchema,
  menuSlugParamSchema,
  publicMenuQuerySchema,
  reorderSchema,
  setItemAllergensSchema,
  setItemDietaryTagsSchema,
  toggle86Schema,
  updateMenuItemSchema,
} from './menu.validation';

function run(schema: ZodTypeAny, value: unknown, type: 'body' | 'query' | 'param' = 'body', data?: string) {
  return new ZodValidationPipe(schema).transform(value, { type, data });
}

function expectFieldError(schema: ZodTypeAny, value: unknown, field: string, type: 'body' | 'query' | 'param' = 'body', data?: string) {
  try {
    run(schema, value, type, data);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe(ErrorCodes.VALIDATION_ERROR);
    expect(appErr.getStatus()).toBe(400);
    const details = appErr.details as ValidationFieldError[];
    expect(details.map((d) => d.field)).toContain(field);
    return;
  }
  throw new Error(`expected validation error for field ${field}`);
}

const validItem = { categoryId: 'cat_1', name: 'Charred Octopus', priceCents: 2400 };

describe('menu Zod validation (round 7)', () => {
  it('accepts valid create payloads (incl. null clears)', () => {
    expect(run(createMenuItemSchema, { ...validItem, imageUrl: '/img/octopus.jpg', dietaryTags: ['SPICY'], description: null })).toMatchObject(validItem);
    expect(run(createMenuSchema, { name: 'Dinner', kind: 'DINE_IN' })).toMatchObject({ name: 'Dinner' });
    expect(run(updateMenuItemSchema, {})).toEqual({});
  });

  it('rejects unknown keys at top level and nested', () => {
    expectFieldError(createMenuItemSchema, { ...validItem, rating: 5 }, 'rating');
    expectFieldError(reorderSchema, { items: [{ id: 'a', sortOrder: 1, name: 'x' }] }, 'items.0.name');
    expectFieldError(setItemAllergensSchema, { allergens: [{ allergenId: 'a', level: 3 }] }, 'allergens.0.level');
  });

  it('rejects invalid item values with field errors', () => {
    expectFieldError(createMenuItemSchema, { ...validItem, priceCents: -1 }, 'priceCents');
    expectFieldError(createMenuItemSchema, { ...validItem, priceCents: 24.5 }, 'priceCents');
    expectFieldError(createMenuItemSchema, { ...validItem, slug: 'Bad Slug!' }, 'slug');
    expectFieldError(createMenuItemSchema, { ...validItem, status: 'DRAFT' }, 'status');
    expectFieldError(createMenuItemSchema, { ...validItem, dietaryTags: ['KETO'] }, 'dietaryTags.0');
    expectFieldError(createMenuItemSchema, { ...validItem, availableDays: [7] }, 'availableDays.0');
    expectFieldError(createMenuItemSchema, { ...validItem, availableFrom: '5pm' }, 'availableFrom');
    expectFieldError(createMenuItemSchema, { ...validItem, imageUrl: 'javascript:alert(1)' }, 'imageUrl');
    expectFieldError(createMenuItemSchema, { name: 'No category', priceCents: 100 }, 'categoryId');
  });

  it('rejects invalid variant/group/allergen/schedule/86/link values', () => {
    expectFieldError(createVariantSchema, { menuItemId: 'i', name: 'Large', priceDeltaCents: 1.5 }, 'priceDeltaCents');
    expectFieldError(createModifierGroupSchema, { name: 'Spice', maxSelect: 0 }, 'maxSelect');
    expectFieldError(createAllergenSchema, { code: 'PEANUTS', name: 'Peanuts' }, 'code');
    expectFieldError(createScheduleSchema, { dayOfWeek: 7, startTime: '17:00', endTime: '23:00' }, 'dayOfWeek');
    expectFieldError(createScheduleSchema, { dayOfWeek: 1, startTime: '17:00', endTime: '11pm' }, 'endTime');
    expectFieldError(toggle86Schema, { soldOut: 'yes' }, 'soldOut');
    expectFieldError(toggle86Schema, {}, 'soldOut');
    expectFieldError(setItemAllergensSchema, { allergens: [{ allergenId: 'a', severity: 'LOTS' }] }, 'allergens.0.severity');
    expectFieldError(setItemDietaryTagsSchema, { dietaryTagIds: [42] }, 'dietaryTagIds.0');
    expectFieldError(reorderSchema, { items: [{ id: 'a', sortOrder: -1 }] }, 'items.0.sortOrder');
  });

  it('public menu query is strict and typed', () => {
    expect(run(publicMenuQuerySchema, { search: 'salmon', dietary: 'VEGAN,GLUTEN_FREE', signature: 'true' }, 'query')).toMatchObject({ search: 'salmon' });
    expect(run(publicMenuQuerySchema, { dietary: ['VEGAN'], excludeAllergens: 'NUTS' }, 'query')).toMatchObject({ dietary: ['VEGAN'] });
    expectFieldError(publicMenuQuerySchema, { kind: 'BRUNCH' }, 'kind', 'query');
    expectFieldError(publicMenuQuerySchema, { signature: 'yes' }, 'signature', 'query');
    expectFieldError(publicMenuQuerySchema, { dietary: 42 }, 'dietary', 'query');
    expectFieldError(publicMenuQuerySchema, { debug: '1' }, 'debug', 'query');
    // Round 29C: union failures name the constraint, never bare
    // Zod "Invalid input".
    const messagesFor = (value: unknown): string[] => {
      try {
        run(publicMenuQuerySchema, value, 'query');
      } catch (err) {
        return ((err as AppError).details as ValidationFieldError[]).flatMap(
          (d) => d.messages,
        );
      }
      throw new Error('expected validation error');
    };
    expect(messagesFor({ dietary: 42 })).toEqual([
      'dietary must be a string or a list of strings',
    ]);
    expect(messagesFor({ signature: 42 })).toEqual([
      'signature must be true or false',
    ]);
  });

  it('list queries coerce pagination, add skip/take, reject junk', () => {
    expect(run(menuListQuerySchema, { page: '2', limit: '10' }, 'query')).toMatchObject({
      page: 2, limit: 10, skip: 10, take: 10,
    });
    expect(run(itemsListQuerySchema, { status: 'LIVE' }, 'query')).toMatchObject({ page: 1, limit: 20, skip: 0, take: 20 });
    expectFieldError(itemsListQuerySchema, { status: 'DRAFT' }, 'status', 'query');
    expectFieldError(menuListQuerySchema, { limit: '101' }, 'limit', 'query');
  });

  it('slug param is bounded', () => {
    expect(run(menuSlugParamSchema, 'charred-octopus', 'param', 'slug')).toBe('charred-octopus');
    expectFieldError(menuSlugParamSchema, '', 'slug', 'param', 'slug');
  });
});
