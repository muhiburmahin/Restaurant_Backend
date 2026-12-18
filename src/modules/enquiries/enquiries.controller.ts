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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { AdminCateringPackageListResponseDto, AdminCateringPackageResponseDto, AdminEnquiryAddOnListResponseDto, AdminEnquiryAddOnResponseDto, AdminSetMenuListResponseDto, AdminSetMenuResponseDto, AdminSuiteListResponseDto, AdminSuiteResponseDto, CatalogueDeleteResponseDto, CateringDataResponseDto, CreateEnquiryResponseDto, EnquiriesConfigResponseDto, EnquiryAdminViewDto, EnquiryDetailResponseDto, EnquiryListResponseDto, EstimateResponseDto, PrivateDiningDataResponseDto, QuoteEnquiryResponseDto } from './enquiries-response.dto';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { InvalidatePublicCache, PublicCache } from '../../common/cache/public-cache.decorator';
import { Idempotent } from '../../common/idempotency/idempotency';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import {
  CreateCateringPackageDto,
  CreateEnquiryAddOnDto,
  CreateSetMenuDto,
  CreateSuiteDto,
  UpdateCateringPackageDto,
  UpdateEnquiryAddOnDto,
  UpdateSetMenuDto,
  UpdateSuiteDto,
} from './catalogue.dto';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema, paginationQuerySchema } from '../../common/validation/zod-helpers';
import { PaginationDto } from '../../common/dto/pagination.dto';
import {
  createCateringPackageSchema,
  createEnquiryAddOnSchema,
  createEnquirySchema,
  createSetMenuSchema,
  createSuiteSchema,
  enquiriesConfigSchema,
  enquiryQuerySchema,
  estimateSchema,
  quoteSchema,
  updateCateringPackageSchema,
  updateEnquiryAddOnSchema,
  updateEnquirySchema,
  updateSetMenuSchema,
  updateSuiteSchema,
} from './enquiries.validation';
// Value import (not `import type`): Swagger needs the DTO classes at
// runtime — type-only imports emitted design:type Function and the
// request bodies documented as an empty Function schema (round 12).
import {
  CreateEnquiryDto, EnquiriesConfigDto, EnquiryQueryDto, EstimateDto,
  QuoteDto, UpdateEnquiryDto,
} from './enquiries.dto';
import { EnquiriesService } from './enquiries.service';

@ApiTags('enquiries')
@ApiErrorEnvelopeResponses()
// Round-32C: both catalogue reads are anonymous-safe static config
// (active suites/set menus/packages/add-ons only — no per-user data,
// no live booking/seat state; suite capacity is the static room
// capacity). Cached 60s like content/theme under the shared
// 'catalogue' namespace; every admin catalogue write below busts it,
// and the estimate endpoint re-reads prices fresh, so a stale
// catalogue can never lock in a stale quote.
@Controller('public')
export class PublicEnquiriesController {
  constructor(private readonly service: EnquiriesService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PrivateDiningDataResponseDto)
  @PublicCache({ namespace: 'catalogue', maxTtlSeconds: 60 })
  @Get('private-dining')
  @ApiOperation({ summary: 'Suites, set menus and estimator add-ons' })
  privateDining() {
    return this.service.privateDiningData();
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(CateringDataResponseDto)
  @PublicCache({ namespace: 'catalogue', maxTtlSeconds: 60 })
  @Get('catering')
  @ApiOperation({ summary: 'Catering packages and estimator data' })
  catering() {
    return this.service.cateringData();
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(EstimateResponseDto)
  @Post('enquiries/estimate')
  @ApiOperation({ summary: 'Estimate an enquiry price (no booking created)' })
  estimate(@Body(new ZodValidationPipe(estimateSchema)) dto: EstimateDto) {
    return this.service.estimate(dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Idempotent('enquiries.create')
  @ApiCreatedTypedEnvelopeResponse(CreateEnquiryResponseDto)
  @Post('enquiries')
  @ApiOperation({ summary: 'Submit a private-dining / catering / contact enquiry' })
  create(@Body(new ZodValidationPipe(createEnquirySchema)) dto: CreateEnquiryDto) {
    return this.service.create(dto);
  }
}

@ApiTags('admin-enquiries')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/enquiries')
export class AdminEnquiriesController {
  constructor(private readonly service: EnquiriesService) {}

  @ApiOkTypedEnvelopeResponse(EnquiryListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List enquiries (type/status/assignee/overdue filters)' })
  @RequirePermissions('enquiries.read')
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'EO-PD-1001' })
  @ApiQuery({ name: 'type', required: false, example: 'PRIVATE_DINING' })
  @ApiQuery({ name: 'status', required: false, example: 'NEW' })
  @ApiQuery({ name: 'assignedToId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  @ApiQuery({ name: 'overdue', required: false, example: 'true' })
  list(@Query(new ZodValidationPipe(enquiryQuerySchema)) q: EnquiryQueryDto) {
    return this.service.adminList(q);
  }

  @ApiOkTypedEnvelopeResponse(EnquiriesConfigResponseDto)
  @Get('config')
  @ApiOperation({ summary: 'Enquiry config (deposit, service fee, SLA)' })
  @RequirePermissions('enquiries.read')
  getConfig() {
    return this.service.getConfig();
  }

  @ApiOkTypedEnvelopeResponse(EnquiriesConfigResponseDto)
  @Patch('config')
  @ApiOperation({ summary: 'Update enquiry config' })
  @RequirePermissions('enquiries.update')
  // Round-32C: method-level (not class) — enquiry status/quote/assign
  // writes do not change the public catalogue. The config values are
  // not embedded in the catalogue payloads today (the estimator reads
  // them fresh), but bust 'catalogue' on a config change anyway so
  // catalogue reads never lag one if they start embedding them.
  @InvalidatePublicCache('catalogue')
  updateConfig(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(enquiriesConfigSchema)) dto: EnquiriesConfigDto) {
    return this.service.adminUpdateConfig(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(EnquiryDetailResponseDto)
  @Get(':id')
  @ApiOperation({ summary: 'Enquiry detail (admin)' })
  @RequirePermissions('enquiries.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDetail(id);
  }

  @ApiOkTypedEnvelopeResponse(EnquiryAdminViewDto)
  @Patch(':id')
  @ApiOperation({ summary: 'Update an enquiry (status, assignee, lost reason)' })
  @RequirePermissions('enquiries.update')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateEnquirySchema)) dto: UpdateEnquiryDto,
  ) {
    return this.service.adminUpdate(id, dto, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(QuoteEnquiryResponseDto)
  @Post(':id/quote')
  @ApiOperation({ summary: 'Quote an enquiry (optionally send to guest)' })
  @RequirePermissions('enquiries.quote')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  quote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(quoteSchema)) dto: QuoteDto,
  ) {
    return this.service.adminQuote(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(EnquiryAdminViewDto)
  @Patch(':id/assign')
  @ApiOperation({ summary: 'Assign an enquiry to a staff member' })
  @RequirePermissions('enquiries.update')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  assign(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateEnquirySchema)) dto: UpdateEnquiryDto,
  ) {
    return this.service.adminUpdate(id, { assignedToId: dto.assignedToId }, user.id);
  }
}

@ApiTags('admin-private-dining')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
// Round-32C: suite/set-menu writes change public/private-dining.
@InvalidatePublicCache('catalogue')
@Controller('admin/private-dining')
export class AdminPrivateDiningCatalogueController {
  constructor(private readonly service: EnquiriesService) {}

  @ApiOkTypedEnvelopeResponse(AdminSuiteListResponseDto)
  @Get('suites')
  @RequirePermissions('enquiries.read')
  @ApiOperation({ summary: 'List suites incl. inactive, with enquiry reference counts' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  listSuites(@Query(new ZodValidationPipe(paginationQuerySchema)) q: PaginationDto) {
    return this.service.adminListSuites(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminSuiteResponseDto)
  @Get('suites/:id')
  @ApiOperation({ summary: 'Private-dining suite detail (admin)' })
  @RequirePermissions('enquiries.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  suiteDetail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminSuiteDetail(id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminSuiteResponseDto)
  @Post('suites')
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Create a private-dining suite' })
  createSuite(
    @CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createSuiteSchema)) dto: CreateSuiteDto,
  ) {
    return this.service.adminCreateSuite(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminSuiteResponseDto)
  @Patch('suites/:id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Update a suite (capacity, fees, active flag, ...)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateSuite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateSuiteSchema)) dto: UpdateSuiteDto,
  ) {
    return this.service.adminUpdateSuite(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CatalogueDeleteResponseDto)
  @Delete('suites/:id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({
    summary: 'Delete a suite, or deactivate it if enquiries reference it',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteSuite(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDeleteSuite(id, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminSetMenuListResponseDto)
  @Get('set-menus')
  @RequirePermissions('enquiries.read')
  @ApiOperation({ summary: 'List set menus incl. inactive, with reference counts' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  listSetMenus(@Query(new ZodValidationPipe(paginationQuerySchema)) q: PaginationDto) {
    return this.service.adminListSetMenus(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminSetMenuResponseDto)
  @Get('set-menus/:id')
  @ApiOperation({ summary: 'Set menu detail (admin)' })
  @RequirePermissions('enquiries.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  setMenuDetail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminSetMenuDetail(id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminSetMenuResponseDto)
  @Post('set-menus')
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Create a set menu' })
  createSetMenu(
    @CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createSetMenuSchema)) dto: CreateSetMenuDto,
  ) {
    return this.service.adminCreateSetMenu(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminSetMenuResponseDto)
  @Patch('set-menus/:id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Update a set menu (price, wine pairing, ...)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateSetMenu(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateSetMenuSchema)) dto: UpdateSetMenuDto,
  ) {
    return this.service.adminUpdateSetMenu(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CatalogueDeleteResponseDto)
  @Delete('set-menus/:id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({
    summary: 'Delete a set menu, or deactivate it if enquiries reference it',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteSetMenu(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDeleteSetMenu(id, user.id);
  }
}

@ApiTags('admin-catering')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
// Round-32C: package writes change public/catering.
@InvalidatePublicCache('catalogue')
@Controller('admin/catering')
export class AdminCateringCatalogueController {
  constructor(private readonly service: EnquiriesService) {}

  @ApiOkTypedEnvelopeResponse(AdminCateringPackageListResponseDto)
  @Get('packages')
  @RequirePermissions('enquiries.read')
  @ApiOperation({ summary: 'List catering packages incl. inactive, with reference counts' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  listPackages(@Query(new ZodValidationPipe(paginationQuerySchema)) q: PaginationDto) {
    return this.service.adminListCateringPackages(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminCateringPackageResponseDto)
  @Get('packages/:id')
  @ApiOperation({ summary: 'Catering package detail (admin)' })
  @RequirePermissions('enquiries.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  packageDetail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminCateringPackageDetail(id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminCateringPackageResponseDto)
  @Post('packages')
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Create a catering package' })
  createPackage(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createCateringPackageSchema)) dto: CreateCateringPackageDto,
  ) {
    return this.service.adminCreateCateringPackage(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminCateringPackageResponseDto)
  @Patch('packages/:id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Update a catering package' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updatePackage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateCateringPackageSchema)) dto: UpdateCateringPackageDto,
  ) {
    return this.service.adminUpdateCateringPackage(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CatalogueDeleteResponseDto)
  @Delete('packages/:id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({
    summary: 'Delete a catering package, or deactivate it if referenced',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deletePackage(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDeleteCateringPackage(id, user.id);
  }
}

@ApiTags('admin-enquiries')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
// Round-32C: add-on writes change both public catalogue reads.
@InvalidatePublicCache('catalogue')
@Controller('admin/enquiries/add-ons')
export class AdminEnquiryAddOnsController {
  constructor(private readonly service: EnquiriesService) {}

  @ApiOkTypedEnvelopeResponse(AdminEnquiryAddOnListResponseDto)
  @Get()
  @RequirePermissions('enquiries.read')
  @ApiOperation({ summary: 'List estimator add-ons incl. inactive, with reference counts' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  list(@Query(new ZodValidationPipe(paginationQuerySchema)) q: PaginationDto) {
    return this.service.adminListEnquiryAddOns(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminEnquiryAddOnResponseDto)
  @Get(':id')
  @ApiOperation({ summary: 'Estimator add-on detail (admin)' })
  @RequirePermissions('enquiries.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminEnquiryAddOnDetail(id);
  }

  @ApiCreatedTypedEnvelopeResponse(AdminEnquiryAddOnResponseDto)
  @Post()
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Create an estimator add-on' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createEnquiryAddOnSchema)) dto: CreateEnquiryAddOnDto,
  ) {
    return this.service.adminCreateEnquiryAddOn(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminEnquiryAddOnResponseDto)
  @Patch(':id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({ summary: 'Update an estimator add-on' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateEnquiryAddOnSchema)) dto: UpdateEnquiryAddOnDto,
  ) {
    return this.service.adminUpdateEnquiryAddOn(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CatalogueDeleteResponseDto)
  @Delete(':id')
  @RequirePermissions('enquiries.update')
  @ApiOperation({
    summary: 'Delete an add-on, or deactivate it if enquiries reference its slug',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDeleteEnquiryAddOn(id, user.id);
  }
}
