import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { AcceptStaffInviteResponseDto, PermissionsCatalogueResponseDto, RolesCatalogueResponseDto, StaffDeactivateResponseDto, StaffDetailResponseDto, StaffInviteResponseDto, StaffListResponseDto, StaffReactivateResponseDto, StaffResendInviteResponseDto, StaffViewDto, ValidateStaffInviteResponseDto } from './staff-response.dto';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { AuthThrottle } from '../../common/decorators/auth-throttle.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AppError } from '../../common/errors/app-error';
import {
  AcceptStaffInviteDto,
  InviteStaffDto,
  StaffListQueryDto,
  UpdateStaffDto,
  UpdateStaffRolesDto,
  ValidateStaffInviteDto,
} from './staff.dto';
import { StaffService } from './staff.service';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  acceptStaffInviteSchema,
  inviteStaffSchema,
  staffListQuerySchema,
  updateStaffRolesSchema,
  updateStaffSchema,
  validateStaffInviteSchema,
} from './staff.validation';

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthorized();
  return user;
}

@ApiTags('admin-staff')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/staff')
export class AdminStaffController {
  constructor(private readonly staff: StaffService) {}

  @ApiOkTypedEnvelopeResponse(StaffListResponseDto)
  @Get()
  @RequirePermissions('staff.read')
  @ApiOperation({
    summary:
      'List staff (search name/email/phone/employee code, filter role/status, paginated) — also the enquiry assignee picker source',
  })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'role', required: false, example: 'MANAGER' })
  @ApiQuery({ name: 'status', required: false, example: 'ACTIVE' })
  list(@Query(new ZodValidationPipe(staffListQuerySchema)) q: StaffListQueryDto) {
    return this.staff.list(q);
  }

  @ApiOkTypedEnvelopeResponse(StaffDetailResponseDto)
  @Get(':id')
  @RequirePermissions('staff.read')
  @ApiOperation({ summary: 'Staff member detail incl. effective permissions' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.staff.detail(id);
  }

  @ApiCreatedTypedEnvelopeResponse(StaffInviteResponseDto)
  @Post()
  @RequirePermissions('staff.manage')
  @ApiOperation({
    summary:
      'Invite/create a staff member: set-password token is emailed via the outbox (never returned); an existing customer account is promoted',
  })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(inviteStaffSchema)) dto: InviteStaffDto,
    @Req() req: Request,
  ) {
    return this.staff.invite(requireUser(user), dto, req.ip);
  }

  @ApiCreatedTypedEnvelopeResponse(StaffInviteResponseDto)
  @Post('invite')
  @RequirePermissions('staff.manage')
  @ApiOperation({ summary: 'Invite a staff member (alias of POST admin/staff)' })
  invite(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(inviteStaffSchema)) dto: InviteStaffDto,
    @Req() req: Request,
  ) {
    return this.staff.invite(requireUser(user), dto, req.ip);
  }

  @ApiOkTypedEnvelopeResponse(StaffResendInviteResponseDto)
  @Post(':id/resend-invite')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('staff.manage')
  @ApiOperation({
    summary: 'Resend the set-password invitation (revokes the previous link)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  resendInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Req() req: Request,
  ) {
    return this.staff.resendInvite(requireUser(user), id, req.ip);
  }

  @ApiOkTypedEnvelopeResponse(StaffViewDto)
  @Patch(':id')
  @RequirePermissions('staff.manage')
  @ApiOperation({
    summary: 'Edit staff profile fields and/or replace roles (owner/last-owner guards apply)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateStaffSchema)) dto: UpdateStaffDto,
    @Req() req: Request,
  ) {
    return this.staff.update(requireUser(user), id, dto, req.ip);
  }

  @ApiOkTypedEnvelopeResponse(StaffViewDto)
  @Patch(':id/roles')
  @RequirePermissions('staff.manage')
  @ApiOperation({
    summary:
      'Replace a staff member\u2019s roles (cannot remove own OWNER or the last active owner)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateRoles(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateStaffRolesSchema)) dto: UpdateStaffRolesDto,
    @Req() req: Request,
  ) {
    return this.staff.updateRoles(requireUser(user), id, dto.roles, req.ip);
  }

  @ApiOkTypedEnvelopeResponse(StaffDeactivateResponseDto)
  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('staff.manage')
  @ApiOperation({
    summary:
      'Deactivate a staff member and revoke all their sessions (cannot deactivate yourself or the last owner)',
  })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deactivate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Req() req: Request,
  ) {
    return this.staff.deactivate(requireUser(user), id, req.ip);
  }

  @ApiOkTypedEnvelopeResponse(StaffReactivateResponseDto)
  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('staff.manage')
  @ApiOperation({ summary: 'Reactivate a deactivated staff member' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  reactivate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Req() req: Request,
  ) {
    return this.staff.reactivate(requireUser(user), id, req.ip);
  }
}

@ApiTags('admin-staff')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin')
export class AdminRolesController {
  constructor(private readonly staff: StaffService) {}

  @ApiOkTypedEnvelopeResponse(RolesCatalogueResponseDto)
  @Get('roles')
  @RequirePermissions('staff.read')
  @ApiOperation({
    summary: 'Roles catalogue with permissions and active user counts (admin UI renders from this)',
  })
  roles() {
    return this.staff.rolesCatalogue();
  }

  @ApiOkTypedEnvelopeResponse(PermissionsCatalogueResponseDto)
  @Get('permissions')
  @RequirePermissions('staff.read')
  @ApiOperation({
    summary: 'Permissions catalogue with the roles granting each permission',
  })
  permissions() {
    return this.staff.permissionsCatalogue();
  }
}

@ApiTags('staff-invites')
@ApiErrorEnvelopeResponses()
@Controller('public/staff-invites')
export class PublicStaffInvitesController {
  constructor(private readonly staff: StaffService) {}

  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(ValidateStaffInviteResponseDto)
  @Post('validate')
  @ApiOperation({ summary: 'Check a staff invitation link before showing the set-password form' })
  validate(@Body(new ZodValidationPipe(validateStaffInviteSchema)) dto: ValidateStaffInviteDto) {
    return this.staff.validateInvite(dto.token);
  }

  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AcceptStaffInviteResponseDto)
  @Post('accept')
  @ApiOperation({
    summary: 'Accept a staff invitation: set password and activate the account (single-use token)',
  })
  accept(@Body(new ZodValidationPipe(acceptStaffInviteSchema)) dto: AcceptStaffInviteDto, @Req() req: Request) {
    return this.staff.acceptInvite(dto, req.ip);
  }
}
