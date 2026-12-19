import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { AuthenticatedOnly } from '../../common/decorators/authenticated-only.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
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
import {
  AnonymizeDto,
  CreateCustomerDto,
  CustomerQueryDto,
  PreferencesDto,
  UpdateCustomerDto,
} from './customers.dto';
import { CustomersService } from './customers.service';
import {
  anonymizeCustomerSchema,
  createCustomerSchema,
  customerQuerySchema,
  preferencesSchema,
  updateCustomerSchema,
} from './customers.validation';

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
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createCustomerSchema)) dto: CreateCustomerDto,
  ) {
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
  dataExport(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.adminDataExport(id, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(AnonymizeCustomerResponseDto)
  @Post(':id/anonymize')
  @ApiOperation({ summary: 'Anonymize a customer (irreversible, danger zone)' })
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
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(preferencesSchema)) dto: PreferencesDto,
  ) {
    return this.service.updateMyPreferences(user.id, dto);
  }
}
