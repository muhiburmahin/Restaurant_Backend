import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { InvalidatePublicCache, PublicCache } from '../../common/cache/public-cache.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { MenuService } from './menu.service';
import {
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
  PublicMenuAvailabilityScheduleDto,
  PublicMenuItemResponseDto,
  PublicMenuModifierOptionDto,
  PublicMenuQueryDto,
  PublicMenuResponseDto,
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
import {
  AdminAllergenDto,
  AdminAllergenListResponseDto,
  AdminDietaryTagDto,
  AdminDietaryTagListResponseDto,
  AdminMenuCategoryDto,
  AdminMenuCategoryListResponseDto,
  AdminMenuDto,
  AdminMenuItem86ResponseDto,
  AdminMenuItemDetailDto,
  AdminMenuItemDto,
  AdminMenuItemListResponseDto,
  AdminMenuListResponseDto,
  AdminMenuReorderResponseDto,
  AdminMenuScheduleListResponseDto,
  AdminMenuSectionDto,
  AdminMenuSectionListResponseDto,
  AdminMenuVariantDto,
  AdminMenuVariantListResponseDto,
  AdminModifierGroupListResponseDto,
  AdminModifierGroupWithOptionsDto,
  AdminModifierOptionListResponseDto,
  MenuDeletedResponseDto,
} from './dto/admin-response.dto';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  categoriesListQuerySchema,
  createAllergenSchema,
  createDietaryTagSchema,
  createMenuCategorySchema,
  createMenuItemSchema,
  createMenuSchema,
  createMenuSectionSchema,
  createModifierGroupSchema,
  createModifierOptionSchema,
  createScheduleSchema,
  createVariantSchema,
  itemsListQuerySchema,
  menuIdParamSchema,
  menuListQuerySchema,
  menuSlugParamSchema,
  modifierGroupsListQuerySchema,
  modifierOptionsListQuerySchema,
  publicMenuQuerySchema,
  reorderSchema,
  schedulesListQuerySchema,
  sectionsListQuerySchema,
  setItemAllergensSchema,
  setItemDietaryTagsSchema,
  setItemModifierGroupsSchema,
  toggle86Schema,
  updateAllergenSchema,
  updateDietaryTagSchema,
  updateMenuCategorySchema,
  updateMenuItemSchema,
  updateMenuSchema,
  updateMenuSectionSchema,
  updateModifierGroupSchema,
  updateModifierOptionSchema,
  updateScheduleSchema,
  updateVariantSchema,
  variantsListQuerySchema,
} from './menu.validation';

@ApiTags('public-menu')
@ApiErrorEnvelopeResponses()
// Cached 30s max: payload carries live availability (86/schedules),
// so it must never go stale for long. Admin writes invalidate.
// Round 21A: @PublicCache sits on each method (not the class) so its
// OpenAPI cache-header declaration survives — a class-level 200
// response is replaced by each method's 200 in Swagger.
@Controller('public/menu')
export class PublicMenuController {
  constructor(private readonly service: MenuService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicMenuResponseDto)
  @Get()
  @ApiOperation({
    summary:
      'Public menu tree with server-side filters (?search=&dietary=VEGAN,GLUTEN_FREE&excludeAllergens=NUTS&signature=true): menus/sections/categories/items with variants, modifiers, allergens, dietary tags and live availability (86d items marked soldOut)',
  })
  @PublicCache({ namespace: 'menu', maxTtlSeconds: 30 })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'menu', required: false, example: 'dinner' })
  @ApiQuery({ name: 'kind', required: false, example: 'DINE_IN' })
  getMenu(@Query(new ZodValidationPipe(publicMenuQuerySchema)) query: PublicMenuQueryDto) {
    return this.service.getPublicMenu(query);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicMenuItemResponseDto)
  @Get('items/:slug')
  @ApiOperation({
    summary:
      'Dish quick-view by slug (or id): variants, modifiers, allergen/dietary details and live availability',
  })
  @PublicCache({ namespace: 'menu', maxTtlSeconds: 30 })
  @ApiParam({ name: 'slug', example: 'charred-octopus' })
  getItem(@Param('slug', new ZodValidationPipe(menuSlugParamSchema)) slug: string) {
    return this.service.getPublicMenuItem(slug);
  }
}

/**
 * Admin menu manager. Reads need menu.read, writes menu.manage;
 * the 86-board toggle needs only menu.availability (KITCHEN holds
 * that, not full menu CRUD, in the seeded matrix).
 */
@ApiTags('admin-menu')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@InvalidatePublicCache('menu')
@Controller('admin/menu')
export class AdminMenuController {
  constructor(private readonly service: MenuService) {}

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminMenuListResponseDto)
  @Get('menus')
  @ApiOperation({ summary: 'List menus (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'dinner' })
  listMenus(@Query(new ZodValidationPipe(menuListQuerySchema)) query: ListQueryDto) {
    return this.service.listMenus(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminMenuDto)
  @Post('menus')
  @ApiOperation({ summary: 'Create menu' })
  createMenu(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createMenuSchema)) dto: CreateMenuDto,
  ) {
    return this.service.createMenu(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuDto)
  @Patch('menus/:id')
  @ApiOperation({ summary: 'Update menu' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateMenu(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateMenuSchema)) dto: UpdateMenuDto,
  ) {
    return this.service.updateMenu(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('menus/:id')
  @ApiOperation({ summary: 'Delete menu' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteMenu(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteMenu(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminMenuSectionListResponseDto)
  @Get('sections')
  @ApiOperation({ summary: 'List menu sections (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'mains' })
  @ApiQuery({ name: 'menuId', required: false, example: 'clx1a2b3c0001abcd1234efgh' })
  listSections(@Query(new ZodValidationPipe(sectionsListQuerySchema)) query: SectionsListQueryDto) {
    return this.service.listSections(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminMenuSectionDto)
  @Post('sections')
  @ApiOperation({ summary: 'Create menu section' })
  createSection(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createMenuSectionSchema)) dto: CreateMenuSectionDto,
  ) {
    return this.service.createSection(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuSectionDto)
  @Patch('sections/:id')
  @ApiOperation({ summary: 'Update menu section' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateSection(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateMenuSectionSchema)) dto: UpdateMenuSectionDto,
  ) {
    return this.service.updateSection(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('sections/:id')
  @ApiOperation({ summary: 'Delete menu section' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteSection(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteSection(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminMenuCategoryListResponseDto)
  @Get('categories')
  @ApiOperation({ summary: 'List menu categorys (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'mains' })
  @ApiQuery({ name: 'menuSectionId', required: false, example: 'clx1a2b3c0002abcd1234efgh' })
  listCategories(
    @Query(new ZodValidationPipe(categoriesListQuerySchema)) query: CategoriesListQueryDto,
  ) {
    return this.service.listCategories(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminMenuCategoryDto)
  @Post('categories')
  @ApiOperation({ summary: 'Create menu category' })
  createCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createMenuCategorySchema)) dto: CreateMenuCategoryDto,
  ) {
    return this.service.createCategory(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuCategoryDto)
  @Patch('categories/:id')
  @ApiOperation({ summary: 'Update menu category' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateMenuCategorySchema)) dto: UpdateMenuCategoryDto,
  ) {
    return this.service.updateCategory(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('categories/:id')
  @ApiOperation({ summary: 'Delete menu category' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteCategory(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminMenuItemListResponseDto)
  @Get('items')
  @ApiOperation({ summary: 'List menu items (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'categoryId', required: false, example: 'clx1a2b3c0003abcd1234efgh' })
  @ApiQuery({ name: 'menuSectionId', required: false, example: 'clx1a2b3c0002abcd1234efgh' })
  @ApiQuery({ name: 'status', required: false, example: 'LIVE' })
  listItems(@Query(new ZodValidationPipe(itemsListQuerySchema)) query: ItemsListQueryDto) {
    return this.service.listItems(query);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminMenuItemDetailDto)
  @Get('items/:id')
  @ApiOperation({
    summary: 'One menu item with variants, modifiers, allergen/dietary links and schedules',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getItem(@Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string) {
    return this.service.getItem(id);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminMenuItemDto)
  @Post('items')
  @ApiOperation({ summary: 'Create menu item' })
  createItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createMenuItemSchema)) dto: CreateMenuItemDto,
  ) {
    return this.service.createItem(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuItemDto)
  @Patch('items/:id')
  @ApiOperation({ summary: 'Update menu item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateMenuItemSchema)) dto: UpdateMenuItemDto,
  ) {
    return this.service.updateItem(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('items/:id')
  @ApiOperation({ summary: 'Delete menu item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteItem(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminMenuVariantListResponseDto)
  @Get('variants')
  @ApiOperation({ summary: 'List menu item variants (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'large' })
  @ApiQuery({ name: 'menuItemId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  listVariants(@Query(new ZodValidationPipe(variantsListQuerySchema)) query: VariantsListQueryDto) {
    return this.service.listVariants(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminMenuVariantDto)
  @Post('variants')
  @ApiOperation({ summary: 'Create menu item variant' })
  createVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createVariantSchema)) dto: CreateVariantDto,
  ) {
    return this.service.createVariant(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuVariantDto)
  @Patch('variants/:id')
  @ApiOperation({ summary: 'Update menu item variant' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateVariantSchema)) dto: UpdateVariantDto,
  ) {
    return this.service.updateVariant(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('variants/:id')
  @ApiOperation({ summary: 'Delete menu item variant' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteVariant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteVariant(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminModifierGroupListResponseDto)
  @Get('modifier-groups')
  @ApiOperation({ summary: 'List modifier groups (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'sortOrder:asc' })
  @ApiQuery({ name: 'search', required: false, example: 'sauce' })
  @ApiQuery({ name: 'menuItemId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  listModifierGroups(
    @Query(new ZodValidationPipe(modifierGroupsListQuerySchema)) query: ModifierGroupsListQueryDto,
  ) {
    return this.service.listModifierGroups(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminModifierGroupWithOptionsDto)
  @Post('modifier-groups')
  @ApiOperation({ summary: 'Create modifier group' })
  createModifierGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createModifierGroupSchema)) dto: CreateModifierGroupDto,
  ) {
    return this.service.createModifierGroup(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminModifierGroupWithOptionsDto)
  @Patch('modifier-groups/:id')
  @ApiOperation({ summary: 'Update modifier group' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateModifierGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateModifierGroupSchema)) dto: UpdateModifierGroupDto,
  ) {
    return this.service.updateModifierGroup(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('modifier-groups/:id')
  @ApiOperation({ summary: 'Delete modifier group' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteModifierGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteModifierGroup(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminModifierOptionListResponseDto)
  @Get('modifier-options')
  @ApiOperation({ summary: 'List modifier options (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'sortOrder:asc' })
  @ApiQuery({ name: 'search', required: false, example: 'extra' })
  @ApiQuery({ name: 'groupId', required: false, example: 'clx1a2b3c0009abcd1234efgh' })
  listModifierOptions(
    @Query(new ZodValidationPipe(modifierOptionsListQuerySchema))
    query: ModifierOptionsListQueryDto,
  ) {
    return this.service.listModifierOptions(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(PublicMenuModifierOptionDto)
  @Post('modifier-options')
  @ApiOperation({ summary: 'Create modifier option' })
  createModifierOption(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createModifierOptionSchema)) dto: CreateModifierOptionDto,
  ) {
    return this.service.createModifierOption(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(PublicMenuModifierOptionDto)
  @Patch('modifier-options/:id')
  @ApiOperation({ summary: 'Update modifier option' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateModifierOption(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateModifierOptionSchema)) dto: UpdateModifierOptionDto,
  ) {
    return this.service.updateModifierOption(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('modifier-options/:id')
  @ApiOperation({ summary: 'Delete modifier option' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteModifierOption(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteModifierOption(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminAllergenListResponseDto)
  @Get('allergens')
  @ApiOperation({ summary: 'List allergens (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'sortOrder:asc' })
  @ApiQuery({ name: 'search', required: false, example: 'shellfish' })
  listAllergens(@Query(new ZodValidationPipe(menuListQuerySchema)) query: ListQueryDto) {
    return this.service.listAllergens(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminAllergenDto)
  @Post('allergens')
  @ApiOperation({ summary: 'Create allergen' })
  createAllergen(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createAllergenSchema)) dto: CreateAllergenDto,
  ) {
    return this.service.createAllergen(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminAllergenDto)
  @Patch('allergens/:id')
  @ApiOperation({ summary: 'Update allergen' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateAllergen(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateAllergenSchema)) dto: UpdateAllergenDto,
  ) {
    return this.service.updateAllergen(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('allergens/:id')
  @ApiOperation({ summary: 'Delete allergen' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteAllergen(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteAllergen(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminDietaryTagListResponseDto)
  @Get('dietary-tags')
  @ApiOperation({ summary: 'List dietary tags (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'sortOrder:asc' })
  @ApiQuery({ name: 'search', required: false, example: 'vegan' })
  listDietaryTags(@Query(new ZodValidationPipe(menuListQuerySchema)) query: ListQueryDto) {
    return this.service.listDietaryTags(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminDietaryTagDto)
  @Post('dietary-tags')
  @ApiOperation({ summary: 'Create dietary tag' })
  createDietaryTag(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createDietaryTagSchema)) dto: CreateDietaryTagDto,
  ) {
    return this.service.createDietaryTag(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminDietaryTagDto)
  @Patch('dietary-tags/:id')
  @ApiOperation({ summary: 'Update dietary tag' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateDietaryTag(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateDietaryTagSchema)) dto: UpdateDietaryTagDto,
  ) {
    return this.service.updateDietaryTag(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('dietary-tags/:id')
  @ApiOperation({ summary: 'Delete dietary tag' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteDietaryTag(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteDietaryTag(id, user.id);
  }

  @RequirePermissions('menu.read')
  @ApiOkTypedEnvelopeResponse(AdminMenuScheduleListResponseDto)
  @Get('schedules')
  @ApiOperation({ summary: 'List availability schedules (paginated, sort allowlist, search)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'dinner' })
  @ApiQuery({ name: 'menuItemId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'menuSectionId', required: false, example: 'clx1a2b3c0002abcd1234efgh' })
  listSchedules(
    @Query(new ZodValidationPipe(schedulesListQuerySchema)) query: SchedulesListQueryDto,
  ) {
    return this.service.listSchedules(query);
  }

  @RequirePermissions('menu.manage')
  @ApiCreatedTypedEnvelopeResponse(PublicMenuAvailabilityScheduleDto)
  @Post('schedules')
  @ApiOperation({ summary: 'Create availability schedule' })
  createSchedule(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createScheduleSchema)) dto: CreateScheduleDto,
  ) {
    return this.service.createSchedule(dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(PublicMenuAvailabilityScheduleDto)
  @Patch('schedules/:id')
  @ApiOperation({ summary: 'Update availability schedule' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateSchedule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateScheduleSchema)) dto: UpdateScheduleDto,
  ) {
    return this.service.updateSchedule(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(MenuDeletedResponseDto)
  @Delete('schedules/:id')
  @ApiOperation({ summary: 'Delete availability schedule' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteSchedule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
  ) {
    return this.service.deleteSchedule(id, user.id);
  }

  @RequirePermissions('menu.availability')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuItem86ResponseDto)
  @Post('items/:id/86')
  @ApiOperation({
    summary: '86 board toggle: soldOut=true marks the item sold out, false brings it back',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  toggle86(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(toggle86Schema)) dto: Toggle86Dto,
  ) {
    return this.service.toggle86(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuItemDetailDto)
  @Put('items/:id/allergens')
  @ApiOperation({
    summary: 'Replace item allergen links (severity/notes); syncs the allergen code list',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  setItemAllergens(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(setItemAllergensSchema)) dto: SetItemAllergensDto,
  ) {
    return this.service.setItemAllergens(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuItemDetailDto)
  @Put('items/:id/dietary-tags')
  @ApiOperation({ summary: 'Replace item dietary tag links; syncs the dietary code list' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  setItemDietaryTags(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(setItemDietaryTagsSchema)) dto: SetItemDietaryTagsDto,
  ) {
    return this.service.setItemDietaryTags(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @ApiOkTypedEnvelopeResponse(AdminMenuItemDetailDto)
  @Put('items/:id/modifier-groups')
  @ApiOperation({ summary: 'Replace shared modifier-group links for an item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  setItemModifierGroups(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(menuIdParamSchema)) id: string,
    @Body(new ZodValidationPipe(setItemModifierGroupsSchema)) dto: SetItemModifierGroupsDto,
  ) {
    return this.service.setItemModifierGroups(id, dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuReorderResponseDto)
  @Post('menus/reorder')
  @ApiOperation({ summary: 'Reorder menus by sortOrder' })
  reorderMenus(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reorderSchema)) dto: ReorderDto,
  ) {
    return this.service.reorder('menus', dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuReorderResponseDto)
  @Post('sections/reorder')
  @ApiOperation({ summary: 'Reorder sections by sortOrder' })
  reorderSections(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reorderSchema)) dto: ReorderDto,
  ) {
    return this.service.reorder('sections', dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuReorderResponseDto)
  @Post('categories/reorder')
  @ApiOperation({ summary: 'Reorder categories by sortOrder' })
  reorderCategories(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reorderSchema)) dto: ReorderDto,
  ) {
    return this.service.reorder('categories', dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuReorderResponseDto)
  @Post('items/reorder')
  @ApiOperation({ summary: 'Reorder items by sortOrder' })
  reorderItems(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reorderSchema)) dto: ReorderDto,
  ) {
    return this.service.reorder('items', dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuReorderResponseDto)
  @Post('variants/reorder')
  @ApiOperation({ summary: 'Reorder variants by sortOrder' })
  reorderVariants(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reorderSchema)) dto: ReorderDto,
  ) {
    return this.service.reorder('variants', dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuReorderResponseDto)
  @Post('modifier-groups/reorder')
  @ApiOperation({ summary: 'Reorder modifier-groups by sortOrder' })
  reorderModifierGroups(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reorderSchema)) dto: ReorderDto,
  ) {
    return this.service.reorder('modifier-groups', dto, user.id);
  }

  @RequirePermissions('menu.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AdminMenuReorderResponseDto)
  @Post('modifier-options/reorder')
  @ApiOperation({ summary: 'Reorder modifier-options by sortOrder' })
  reorderModifierOptions(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(reorderSchema)) dto: ReorderDto,
  ) {
    return this.service.reorder('modifier-options', dto, user.id);
  }
}
