/**
 * Notifications service file — only re-exports the public names (service,
 * controller, module, DTOs) so old imports keep working. The real logic is
 * in notifications.facade.ts and the notifications-*.service.ts files.
 */
// Public names that lived in this file before the round-10 split;
// re-exported so existing imports (app module, controllers, specs)
// are unchanged. The facade class itself is in
// notifications.facade.ts to keep the extracted controller/module
// free of import cycles.
export {
  LogQueryDto, TestSendDto, UpdateTemplateDto, UpsertTemplateDto,
} from './notifications.dto';
export {
  DEFAULT_TEMPLATES, EVENT_NOTIFICATIONS, MARKETING_TEMPLATE_KEYS,
  NOTIFICATIONS_DEFAULTS, isQuietHour, renderTemplate,
  type NotificationsConfig, type SendParams,
} from './notifications.types';
export { NotificationsService } from './notifications.facade';
export { AdminNotificationsController } from './notifications.controller';
export { NotificationsModule } from './notifications.module';
