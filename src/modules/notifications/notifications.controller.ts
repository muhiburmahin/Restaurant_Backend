import {
  Body, Controller, Delete, Get, Param, Patch, Post, Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { DeleteNotificationTemplateResponseDto, NotificationLogListResponseDto, NotificationTemplateListResponseDto, NotificationTemplateResponseDto, RetryNotificationLogResponseDto, TestSendNotificationResponseDto } from './notifications-response.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  logQuerySchema, plainListQuerySchema, testSendSchema,
  updateTemplateSchema, upsertTemplateSchema,
} from './notifications.validation';
import {
  LogQueryDto, TestSendDto, UpdateTemplateDto, UpsertTemplateDto,
} from './notifications.dto';
import { NotificationsService } from './notifications.facade';

@ApiTags('admin-notifications')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/notifications')
export class AdminNotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @ApiOkTypedEnvelopeResponse(NotificationTemplateListResponseDto)
  @Get('templates')
  @ApiOperation({ summary: 'List notification templates' })
  @RequirePermissions('notifications.manage')
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'sort', required: false, example: 'key:asc' })
  @ApiQuery({ name: 'search', required: false, example: 'booking.confirm' })
  templates(@Query(new ZodValidationPipe(plainListQuerySchema)) q: ListQueryDto) {
    return this.service.listTemplates(q);
  }

  @ApiCreatedTypedEnvelopeResponse(NotificationTemplateResponseDto)
  @Post('templates')
  @ApiOperation({ summary: 'Create a notification template' })
  @RequirePermissions('notifications.manage')
  createTemplate(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(upsertTemplateSchema)) dto: UpsertTemplateDto) {
    return this.service.createTemplate(dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(NotificationTemplateResponseDto)
  @Patch('templates/:id')
  @ApiOperation({ summary: 'Update a notification template' })
  @RequirePermissions('notifications.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateTemplate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateTemplateSchema)) dto: UpdateTemplateDto,
  ) {
    return this.service.updateTemplate(id, dto, user.id);
  }

  @ApiOkTypedEnvelopeResponse(DeleteNotificationTemplateResponseDto)
  @Delete('templates/:id')
  @ApiOperation({ summary: 'Delete a notification template' })
  @RequirePermissions('notifications.manage')
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteTemplate(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.deleteTemplate(id, user.id);
  }

  @ApiOkTypedEnvelopeResponse(NotificationLogListResponseDto)
  @Get('logs')
  @RequirePermissions('notifications.manage')
  @ApiOperation({ summary: 'Notification delivery log' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava@example.com' })
  @ApiQuery({ name: 'channel', required: false, example: 'EMAIL' })
  @ApiQuery({ name: 'status', required: false, example: 'SENT' })
  @ApiQuery({ name: 'templateKey', required: false, example: 'booking.confirm' })
  logs(@Query(new ZodValidationPipe(logQuerySchema)) q: LogQueryDto) {
    return this.service.listLogs(q);
  }

  @ApiOkTypedEnvelopeResponse(RetryNotificationLogResponseDto)
  @Post('logs/:id/retry')
  @RequirePermissions('notifications.manage')
  @ApiOperation({ summary: 'Retry a FAILED notification delivery (stored body re-sent)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  retryLog(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.retryFailedLog(id, user.id);
  }

  @ApiCreatedTypedEnvelopeResponse(TestSendNotificationResponseDto)
  @Post('test-send')
  @ApiOperation({ summary: 'Send a test notification (rate-limited)' })
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('notifications.manage')
  testSend(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(testSendSchema)) dto: TestSendDto) {
    return this.service.testSend(dto, user.id);
  }
}
