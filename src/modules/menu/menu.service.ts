/**
 * Menu service — the front door for the menu: guests read it, admins manage
 * menus, sections, items, prices and options.
 */
import { Injectable } from '@nestjs/common';
import type { ListQueryDto } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import { MenuPresenter } from './menu-presenter';
import { MenuPublicQueries } from './menu-public.queries';
import { MenuAdminCatalogueCommands } from './menu-admin-catalogue.commands';
import { MenuAdminOptionsCommands } from './menu-admin-options.commands';
import type {
  CategoriesListQueryDto,
  CreateAllergenDto,
  CreateDietaryTagDto,
  CreateMenuCategoryDto,
  CreateMenuDto,
  CreateMenuItemDto,
  CreateMenuSectionDto,
  CreateModifierGroupDto,
  CreateModifierOptionDto,
  CreateScheduleDto,
  CreateVariantDto,
  ItemsListQueryDto,
  ModifierGroupsListQueryDto,
  ModifierOptionsListQueryDto,
  PublicMenuQueryDto,
  ReorderDto,
  SchedulesListQueryDto,
  SectionsListQueryDto,
  SetItemAllergensDto,
  SetItemDietaryTagsDto,
  SetItemModifierGroupsDto,
  Toggle86Dto,
  UpdateAllergenDto,
  UpdateDietaryTagDto,
  UpdateMenuCategoryDto,
  UpdateMenuDto,
  UpdateMenuItemDto,
  UpdateMenuSectionDto,
  UpdateModifierGroupDto,
  UpdateModifierOptionDto,
  UpdateScheduleDto,
  UpdateVariantDto,
  VariantsListQueryDto,
} from './dto';

// Public names that lived in this file before the round-10 split;
// re-exported so existing imports (controllers, specs) are unchanged.
export {
  ALLERGEN_FILTER_CODES,
  DIETARY_FILTER_CODES,
  MENU_ITEM_STATUSES,
  buildPublicMenuItemWhere,
  parsePublicMenuFilters,
  type PublicMenuFilters,
} from './menu-public.queries';

/**
 * MenuService — facade over the split collaborators:
 * - MenuPresenter: public item projection.
 * - MenuPublicQueries: guest menu tree + dish quick-view, filters.
 * - MenuAdminCatalogueCommands: menus/sections/categories/items.
 * - MenuAdminOptionsCommands: variants/modifiers/allergen/dietary
 *   links, schedules, reorder.
 */
@Injectable()
export class MenuService {
  private readonly presenter = new MenuPresenter();
  private readonly publicQueries: MenuPublicQueries;
  private readonly catalogue: MenuAdminCatalogueCommands;
  private readonly options: MenuAdminOptionsCommands;

  constructor(private readonly prisma: PrismaService) {
    this.publicQueries = new MenuPublicQueries(prisma, this.presenter);
    this.catalogue = new MenuAdminCatalogueCommands(prisma);
    this.options = new MenuAdminOptionsCommands(prisma, this.catalogue);
  }

  // Delegates: public API unchanged; implementation lives in the
  // public-queries / admin-catalogue / admin-options / presenter
  // collaborators wired above.

  async getPublicMenu(query: PublicMenuQueryDto, now = new Date()) {
    return this.publicQueries.getPublicMenu(query, now);
  }

  async getPublicMenuItem(slugOrId: string, now = new Date()) {
    return this.publicQueries.getPublicMenuItem(slugOrId, now);
  }

  async listMenus(query: ListQueryDto) {
    return this.catalogue.listMenus(query);
  }

  async createMenu(dto: CreateMenuDto, actorId: string) {
    return this.catalogue.createMenu(dto, actorId);
  }

  async updateMenu(id: string, dto: UpdateMenuDto, actorId: string) {
    return this.catalogue.updateMenu(id, dto, actorId);
  }

  async deleteMenu(id: string, actorId: string) {
    return this.catalogue.deleteMenu(id, actorId);
  }

  async listSections(query: SectionsListQueryDto) {
    return this.catalogue.listSections(query);
  }

  async createSection(dto: CreateMenuSectionDto, actorId: string) {
    return this.catalogue.createSection(dto, actorId);
  }

  async updateSection(id: string, dto: UpdateMenuSectionDto, actorId: string) {
    return this.catalogue.updateSection(id, dto, actorId);
  }

  async deleteSection(id: string, actorId: string) {
    return this.catalogue.deleteSection(id, actorId);
  }

  async listCategories(query: CategoriesListQueryDto) {
    return this.catalogue.listCategories(query);
  }

  async createCategory(dto: CreateMenuCategoryDto, actorId: string) {
    return this.catalogue.createCategory(dto, actorId);
  }

  async updateCategory(id: string, dto: UpdateMenuCategoryDto, actorId: string) {
    return this.catalogue.updateCategory(id, dto, actorId);
  }

  async deleteCategory(id: string, actorId: string) {
    return this.catalogue.deleteCategory(id, actorId);
  }

  async listItems(query: ItemsListQueryDto) {
    return this.catalogue.listItems(query);
  }

  async getItem(id: string) {
    return this.catalogue.getItem(id);
  }

  async createItem(dto: CreateMenuItemDto, actorId: string) {
    return this.catalogue.createItem(dto, actorId);
  }

  async updateItem(id: string, dto: UpdateMenuItemDto, actorId: string) {
    return this.catalogue.updateItem(id, dto, actorId);
  }

  async deleteItem(id: string, actorId: string) {
    return this.catalogue.deleteItem(id, actorId);
  }

  async toggle86(id: string, dto: Toggle86Dto, actorId: string) {
    return this.catalogue.toggle86(id, dto, actorId);
  }

  async listVariants(query: VariantsListQueryDto) {
    return this.options.listVariants(query);
  }

  async createVariant(dto: CreateVariantDto, actorId: string) {
    return this.options.createVariant(dto, actorId);
  }

  async updateVariant(id: string, dto: UpdateVariantDto, actorId: string) {
    return this.options.updateVariant(id, dto, actorId);
  }

  async deleteVariant(id: string, actorId: string) {
    return this.options.deleteVariant(id, actorId);
  }

  async listModifierGroups(query: ModifierGroupsListQueryDto) {
    return this.options.listModifierGroups(query);
  }

  async createModifierGroup(dto: CreateModifierGroupDto, actorId: string) {
    return this.options.createModifierGroup(dto, actorId);
  }

  async updateModifierGroup(id: string, dto: UpdateModifierGroupDto, actorId: string) {
    return this.options.updateModifierGroup(id, dto, actorId);
  }

  async deleteModifierGroup(id: string, actorId: string) {
    return this.options.deleteModifierGroup(id, actorId);
  }

  async listModifierOptions(query: ModifierOptionsListQueryDto) {
    return this.options.listModifierOptions(query);
  }

  async createModifierOption(dto: CreateModifierOptionDto, actorId: string) {
    return this.options.createModifierOption(dto, actorId);
  }

  async updateModifierOption(id: string, dto: UpdateModifierOptionDto, actorId: string) {
    return this.options.updateModifierOption(id, dto, actorId);
  }

  async deleteModifierOption(id: string, actorId: string) {
    return this.options.deleteModifierOption(id, actorId);
  }

  async setItemModifierGroups(itemId: string, dto: SetItemModifierGroupsDto, actorId: string) {
    return this.options.setItemModifierGroups(itemId, dto, actorId);
  }

  async listAllergens(query: ListQueryDto) {
    return this.options.listAllergens(query);
  }

  async createAllergen(dto: CreateAllergenDto, actorId: string) {
    return this.options.createAllergen(dto, actorId);
  }

  async updateAllergen(id: string, dto: UpdateAllergenDto, actorId: string) {
    return this.options.updateAllergen(id, dto, actorId);
  }

  async deleteAllergen(id: string, actorId: string) {
    return this.options.deleteAllergen(id, actorId);
  }

  async listDietaryTags(query: ListQueryDto) {
    return this.options.listDietaryTags(query);
  }

  async createDietaryTag(dto: CreateDietaryTagDto, actorId: string) {
    return this.options.createDietaryTag(dto, actorId);
  }

  async updateDietaryTag(id: string, dto: UpdateDietaryTagDto, actorId: string) {
    return this.options.updateDietaryTag(id, dto, actorId);
  }

  async deleteDietaryTag(id: string, actorId: string) {
    return this.options.deleteDietaryTag(id, actorId);
  }

  async setItemAllergens(itemId: string, dto: SetItemAllergensDto, actorId: string) {
    return this.options.setItemAllergens(itemId, dto, actorId);
  }

  async setItemDietaryTags(itemId: string, dto: SetItemDietaryTagsDto, actorId: string) {
    return this.options.setItemDietaryTags(itemId, dto, actorId);
  }

  async listSchedules(query: SchedulesListQueryDto) {
    return this.options.listSchedules(query);
  }

  async createSchedule(dto: CreateScheduleDto, actorId: string) {
    return this.options.createSchedule(dto, actorId);
  }

  async updateSchedule(id: string, dto: UpdateScheduleDto, actorId: string) {
    return this.options.updateSchedule(id, dto, actorId);
  }

  async deleteSchedule(id: string, actorId: string) {
    return this.options.deleteSchedule(id, actorId);
  }

  async reorder(
    resource: 'menus' | 'sections' | 'categories' | 'items' | 'variants' | 'modifier-groups' | 'modifier-options',
    dto: ReorderDto,
    actorId: string,
  ) {
    return this.options.reorder(resource, dto, actorId);
  }
}
