import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';

/**
 * Notifications admin response DTOs (round 24D) — OpenAPI
 * documentation of NotificationsAdminService. Documentation only.
 * Log subject/body/error are scrubbed on read (token/code query
 * values and claim tokens redacted) — see presentLog.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS = '2026-12-18T00:00:00.000Z';

export const NOTIFICATION_CHANNEL_VALUES = ['EMAIL', 'SMS'] as const;

export const NOTIFICATION_STATUS_VALUES = [
  'QUEUED',
  'SENT',
  'FAILED',
  'STUBBED',
  'SKIPPED_NO_CONSENT',
] as const;

/** Full NotificationTemplate row. */
export class NotificationTemplateResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: 'booking.confirm' }) key!: string;
  @ApiProperty({ enum: NOTIFICATION_CHANNEL_VALUES, example: 'EMAIL' }) channel!: (typeof NOTIFICATION_CHANNEL_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, description: 'Email only' }) subject!: string | null;
  @ApiProperty({ example: 'Hi {name}, your table is confirmed for {time}.' }) body!: string;
  @ApiProperty({ example: true }) isEnabled!: boolean;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
}

/** data of GET /admin/notifications/templates. */
export class NotificationTemplateListResponseDto {
  @ApiProperty({ type: [NotificationTemplateResponseDto] }) items!: NotificationTemplateResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: [String], example: ['booking.confirm'], description: 'Keys with a built-in default template (apply when no DB row exists)' }) builtInDefaults!: string[];
}

/** data of DELETE /admin/notifications/templates/:id. */
export class DeleteNotificationTemplateResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ example: 'Built-in default template applies again if one exists.' }) note!: string;
}

/** Full NotificationLog row, subject/body/error scrubbed on read. */
export class NotificationLogResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: NOTIFICATION_CHANNEL_VALUES, example: 'EMAIL' }) channel!: (typeof NOTIFICATION_CHANNEL_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'booking.confirm' }) templateKey!: string | null;
  @ApiProperty({ example: 'jordan@example.com', description: 'Email or phone' }) toAddress!: string;
  @ApiProperty({ type: 'string', nullable: true, description: 'Token/code query values redacted' }) subject!: string | null;
  @ApiProperty({ description: 'Stored body with token/code query values redacted (retry re-sends the original)' }) body!: string;
  @ApiProperty({ enum: NOTIFICATION_STATUS_VALUES, example: 'SENT' }) status!: (typeof NOTIFICATION_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true }) providerRef!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Internal claim tokens redacted' }) error!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Reservation' }) relatedType!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) relatedId!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) sentAt!: string | null;
}

/** data of GET /admin/notifications/logs. */
export class NotificationLogListResponseDto {
  @ApiProperty({ type: [NotificationLogResponseDto] }) items!: NotificationLogResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of POST /admin/notifications/logs/:id/retry. */
export class RetryNotificationLogResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: NOTIFICATION_STATUS_VALUES, example: 'SENT', description: 'Status after the retry attempt' }) status!: (typeof NOTIFICATION_STATUS_VALUES)[number];
}

/** data of POST /admin/notifications/test-send (201). */
export class TestSendNotificationResponseDto {
  @ApiProperty({ enum: NOTIFICATION_STATUS_VALUES, example: 'SENT' }) status!: (typeof NOTIFICATION_STATUS_VALUES)[number];
  @ApiProperty({ example: ID_EXAMPLE, description: 'NotificationLog id of the test send' }) logId!: string;
}
