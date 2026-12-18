/**
 * Customers service — admins manage customer records, and a guest manages
 * their own preferences here. Exception: this file also holds the
 * controllers and module; the DTOs are in customers.dto.ts.
 */
import { Body, Controller, Get, Injectable, Module, Optional, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import {
  AnonymizeCustomerResponseDto,
  CustomerCreatedResponseDto,
  CustomerDataExportResponseDto,
  CustomerDetailResponseDto,
  CustomerListResponseDto,
  CustomerSegmentsResponseDto,
  CustomerUpdatedResponseDto,
  MyPreferencesResponseDto,
  UpdatedPreferencesResponseDto,
} from './customers-response.dto';
import { AuthenticatedOnly } from '../../common/decorators/authenticated-only.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { anonymizeCustomerSchema, createCustomerSchema, customerQuerySchema, preferencesSchema, updateCustomerSchema } from './customers.validation';
import { CustomersAdmin } from './customers-admin';
import { CustomersPrivacy } from './customers-privacy';
import { StorageService } from '../../integrations/storage/storage.service';
import { CustomersPreferences } from './customers-preferences';
import { AnonymizeDto, CreateCustomerDto, CustomerQueryDto, PreferencesDto, UpdateCustomerDto } from './customers.dto';

export {
  CUSTOMER_SEGMENTS,
  segmentFor,
  AnonymizeDto,
  CreateCustomerDto,
  CustomerQueryDto,
  PreferencesDto,
  UpdateCustomerDto,
  type CustomerSegment,
} from './customers.dto';
export { AUDIT_SCRUB_BATCH_SIZE } from './customers-privacy';

/**
 * CustomersService — facade over the round-11 split collaborators:
 * - CustomersAdmin: admin list/segments/detail/create/update.
 * - CustomersPrivacy: data export, anonymize + audit scrub.
 * - CustomersPreferences: account self-service preferences.
 * - customers.dto.ts / customers-consent.ts: DTOs, segments, consent.
 *
 * Public API and constructor are identical to the pre-split service;
 * collaborators are composed here (not Nest providers) sharing the
 * same Prisma instance. Controllers/module stay in this file as before.
 */
@Injectable()
export class CustomersService {
  private readonly admin: CustomersAdmin;
  private readonly privacy: CustomersPrivacy;
  private readonly preferences: CustomersPreferences;

  constructor(
    private readonly prisma: PrismaService,
    // Round 56C: global StorageService, used by anonymize to
    // delete invalidated export files immediately. Optional so
    // unit constructions with only Prisma keep working.
    @Optional() storage?: StorageService,
  ) {
    this.admin = new CustomersAdmin(prisma);
    this.privacy = new CustomersPrivacy(prisma, { storage });
    this.preferences = new CustomersPreferences(prisma);
  }

  // Delegates: public API unchanged; implementation lives in the
  // admin / privacy / preferences collaborators wired above.

  async adminList(q: CustomerQueryDto) {
    return this.admin.adminList(q);
  }

  async adminSegments() {
    return this.admin.adminSegments();
  }

  async adminDetail(id: string) {
    return this.admin.adminDetail(id);
  }

  async adminCreate(dto: CreateCustomerDto, actorId: string) {
    return this.admin.adminCreate(dto, actorId);
  }

  async adminUpdate(id: string, dto: UpdateCustomerDto, actorId: string) {
    return this.admin.adminUpdate(id, dto, actorId);
  }

  async adminDataExport(id: string, actorId: string) {
    return this.privacy.adminDataExport(id, actorId);
  }

  async adminAnonymize(id: string, reason: string, actorId: string) {
    return this.privacy.adminAnonymize(id, reason, actorId);
  }

  async myPreferences(userId: string) {
    return this.preferences.myPreferences(userId);
  }

  async updateMyPreferences(userId: string, dto: PreferencesDto) {
    return this.preferences.updateMyPreferences(userId, dto);
  }
}

@ApiTags('admin-customers')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/customers')
export class AdminCustomersController {
  constructor(private readonly service: CustomersService) {}

  @ApiOkTypedEnvelopeResponse(CustomerListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List customers (segment filter, paginated)' })
  @RequirePermissions('customers.read')
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'segment', required: false, example: 'repeat' })
  list(@Query(new ZodValidationPipe(customerQuerySchema)) q: CustomerQueryDto) {
    return this.service.adminList(q);
  }

  @ApiOkTypedEnvelopeResponse(CustomerSegmentsResponseDto)
  @Get('segments')
  @ApiOperation({ summary: 'Customer segment counts' })
  @RequirePermissions('customers.read')
  segments() {
    return this.service.adminSegments();
  }

  @ApiCreatedTypedEnvelopeResponse(CustomerCreatedResponseDto)
  @Post()
  @ApiOperation({ summary: 'Create a customer profile' })
  @RequirePermissions('customers.update')
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createCustomerSchema)) dto: CreateCustomerDto) {
    return this.service.adminCreate(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CustomerDetailResponseDto)
  @Get(':id')
  @ApiOperation({ summary: 'Customer detail (admin)' })
  @RequirePermissions('customers.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDetail(id);
  }

  @ApiOkTypedEnvelopeResponse(CustomerUpdatedResponseDto)
  @Patch(':id')
  @ApiOperation({ summary: 'Update a customer profile (admin)' })
  @RequirePermissions('customers.update')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateCustomerSchema)) dto: UpdateCustomerDto,
  ) {
    return this.service.adminUpdate(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CustomerDataExportResponseDto)
  @Get(':id/data-export')
  @RequirePermissions('customers.export')
  @ApiOperation({ summary: 'Export all personal data for one customer (audited)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  dataExport(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminDataExport(id, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(AnonymizeCustomerResponseDto)
  @Post(':id/anonymize')
  @ApiOperation({ summary: 'Anonymize a customer (irreversible, danger zone)' })
  // Irreversible: owner-only danger zone, not plain customers.update.
  @RequirePermissions('danger_zone.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  anonymize(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(anonymizeCustomerSchema)) dto: AnonymizeDto,
  ) {
    return this.service.adminAnonymize(id, dto.reason, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(AnonymizeCustomerResponseDto)
  @Post(':id/delete')
  @RequirePermissions('danger_zone.manage')
  @ApiOperation({ summary: 'Delete = anonymize (identity scrubbed, aggregates kept)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(anonymizeCustomerSchema)) dto: AnonymizeDto,
  ) {
    return this.service.adminAnonymize(id, dto.reason, user.id);
  }
}

@ApiTags('account')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('account/preferences')
export class AccountPreferencesController {
  constructor(private readonly service: CustomersService) {}

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(MyPreferencesResponseDto)
  @Get()
  @ApiOperation({ summary: 'My preferences (dietary, seating, consent)' })
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.service.myPreferences(user.id);
  }

  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(UpdatedPreferencesResponseDto)
  @Patch()
  @ApiOperation({ summary: 'Update my preferences' })
  update(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(preferencesSchema)) dto: PreferencesDto) {
    return this.service.updateMyPreferences(user.id, dto);
  }
}

@Module({
  controllers: [AdminCustomersController, AccountPreferencesController],
  providers: [CustomersService],
  exports: [CustomersService],
})
export class CustomersModule {}
