import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile as UploadedFileParam,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiFileDownloadResponse,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Idempotent } from '../../common/idempotency/idempotency';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { idParamSchema } from '../../common/validation/zod-helpers';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  AdminApplicationDetailResponseDto,
  AdminApplicationListResponseDto,
  AdminCareerRoleListResponseDto,
  ApplyResponseDto,
  CareerRoleResponseDto,
  DeleteCareerRoleResponseDto,
  JobApplicationResponseDto,
  PublicCareerRoleDto,
  PublicCareerRoleListResponseDto,
  ResumeUploadResponseDto,
} from './careers-response.dto';
import {
  ApplicationQueryDto,
  ApplyDto,
  CareersService,
  RESUME_MAX_BYTES,
  type ResumeFile,
  RoleQueryDto,
  UpdateApplicationDto,
  UpdateRoleDto,
  UpsertRoleDto,
} from './careers.service';
import {
  adminRoleQuerySchema,
  applicationQuerySchema,
  applySchema,
  roleQuerySchema,
  updateApplicationSchema,
  updateRoleSchema,
  upsertRoleSchema,
} from './careers.validation';

export class AdminRoleQueryDto extends RoleQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  isOpen?: string;
}

@ApiTags('careers')
@ApiErrorEnvelopeResponses()
@Controller('public/careers')
export class PublicCareersController {
  constructor(private readonly service: CareersService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicCareerRoleListResponseDto)
  @Get()
  @ApiOperation({ summary: 'Open roles with pay transparency' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'postedAt:desc' })
  @ApiQuery({ name: 'search', required: false, example: 'server' })
  @ApiQuery({ name: 'department', required: false, example: 'KITCHEN' })
  list(@Query(new ZodValidationPipe(roleQuerySchema)) q: RoleQueryDto) {
    return this.service.publicRoles(q);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicCareerRoleDto)
  @Get(':id')
  @ApiOperation({ summary: 'Open role detail by id or slug' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  detail(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.publicRole(id);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiCreatedTypedEnvelopeResponse(ResumeUploadResponseDto)
  @Post('resume-upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: RESUME_MAX_BYTES,
        files: 1,
        fields: 10,
        parts: 12,
        fieldSize: 4096,
      },
    }),
  )
  @ApiOperation({ summary: 'Upload a private PDF resume (returns asset id for apply)' })
  uploadResume(@UploadedFileParam() file: ResumeFile | undefined) {
    return this.service.uploadResume(file);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Idempotent('careers.apply')
  @ApiCreatedTypedEnvelopeResponse(ApplyResponseDto)
  @Post('applications')
  @ApiOperation({ summary: 'Apply for a role or join the talent list (application reference code)' })
  apply(@Body(new ZodValidationPipe(applySchema)) dto: ApplyDto) {
    return this.service.apply(dto);
  }
}

@ApiTags('admin-careers')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/careers')
export class AdminCareersController {
  constructor(private readonly service: CareersService) {}

  @ApiOkTypedEnvelopeResponse(AdminCareerRoleListResponseDto)
  @Get('roles')
  @ApiOperation({ summary: 'List roles incl. closed (admin)' })
  @RequirePermissions('careers.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'postedAt:desc' })
  @ApiQuery({ name: 'search', required: false, example: 'server' })
  @ApiQuery({ name: 'department', required: false, example: 'KITCHEN' })
  @ApiQuery({ name: 'isOpen', required: false, example: 'true' })
  roles(@Query(new ZodValidationPipe(adminRoleQuerySchema)) q: AdminRoleQueryDto) {
    return this.service.adminRoles(q);
  }

  @ApiCreatedTypedEnvelopeResponse(CareerRoleResponseDto)
  @Post('roles')
  @ApiOperation({ summary: 'Create a career role' })
  @RequirePermissions('careers.manage')
  createRole(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertRoleSchema)) dto: UpsertRoleDto,
  ) {
    return this.service.adminCreateRole(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(CareerRoleResponseDto)
  @Patch('roles/:id')
  @ApiOperation({ summary: 'Update a career role' })
  @RequirePermissions('careers.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateRoleSchema)) dto: UpdateRoleDto,
  ) {
    return this.service.adminUpdateRole(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(DeleteCareerRoleResponseDto)
  @Delete('roles/:id')
  @ApiOperation({ summary: 'Delete a career role' })
  @RequirePermissions('careers.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.adminDeleteRole(id, user.id);
  }

  @ApiOkTypedEnvelopeResponse(AdminApplicationListResponseDto)
  @Get('applications')
  @ApiOperation({ summary: 'List job applications (admin)' })
  @RequirePermissions('applications.read')
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'status', required: false, example: 'NEW' })
  @ApiQuery({ name: 'roleId', required: false, example: 'clx1a2b3c0000abcd1234efgh' })
  applications(@Query(new ZodValidationPipe(applicationQuerySchema)) q: ApplicationQueryDto) {
    return this.service.adminApplications(q);
  }

  @ApiOkTypedEnvelopeResponse(AdminApplicationDetailResponseDto)
  @Get('applications/:id')
  @ApiOperation({ summary: 'Job application detail (admin)' })
  @RequirePermissions('applications.read')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  application(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminApplication(id);
  }

  @ApiFileDownloadResponse()
  @Get('applications/:id/resume')
  @ApiOperation({ summary: 'Download an application resume PDF (private, no-store)' })
  @RequirePermissions('applications.read')
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  resume(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminResumeFile(id);
  }

  @ApiOkTypedEnvelopeResponse(JobApplicationResponseDto)
  @Patch('applications/:id')
  @ApiOperation({ summary: 'Move an application to a new status' })
  @RequirePermissions('applications.update')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateApplicationSchema)) dto: UpdateApplicationDto,
  ) {
    return this.service.adminUpdateApplication(id, dto.status, user.id);
  }
}
