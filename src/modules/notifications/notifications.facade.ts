import {
  Injectable, Logger, OnModuleInit, Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import type {
  NotificationChannel, NotificationStatus,
} from '@prisma/client';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { JobsService } from '../../common/jobs/jobs.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { PrismaService } from '../../database/prisma.service';
import {
  EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS, EmailService,
} from '../../integrations/email/email.service';
import {
  SMS_SEND_WORST_CASE_MS, SmsService,
} from '../../integrations/sms/sms.service';
import type {
  LogQueryDto, TestSendDto, UpdateTemplateDto, UpsertTemplateDto,
} from './notifications.dto';
import {
  EVENT_NOTIFICATIONS,
  type NotificationsConfig, type SendParams,
} from './notifications.types';
import { NotificationsAdminService } from './notifications-admin.service';
import { NotificationsDeliveryService } from './notifications-delivery.service';
import { NotificationsOutboxService } from './notifications-outbox.service';

export const NOTIFICATION_HANDLER_TIMEOUT_MS =
  2 * EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS + SMS_SEND_WORST_CASE_MS + 30_000;

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly sms: SmsService,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
    @Optional() private readonly config?: ConfigService<Env, true>,
  ) {}

  private delivery(): NotificationsDeliveryService {
    return new NotificationsDeliveryService(this.prisma, this.email, this.sms);
  }

  private outboxHandler(): NotificationsOutboxService {
    return new NotificationsOutboxService(
      this.prisma,
      this.delivery(),
      // Same base creation mints from (public-content-inbox
      // newsletterUrl): PUBLIC_WEB_URL, legacy APP_URL alias.
      () => this.config?.get('PUBLIC_WEB_URL')
        || this.config?.get('APP_URL')
        || '',
    );
  }

  private admin(): NotificationsAdminService {
    return new NotificationsAdminService(
      this.prisma, this.email, this.sms, this.delivery(), this.logger,
    );
  }

  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    for (const eventType of Object.keys(EVENT_NOTIFICATIONS)) {
      this.outbox?.registerHandler(eventType, async (event) => {
        await this.handleOutboxEvent(
          eventType, event.aggregateType, event.aggregateId,
          event.payload, event.id, event.nowAt,
        );
      }, { timeoutMs: NOTIFICATION_HANDLER_TIMEOUT_MS });
    }
    // Single-handler outbox: this module owns payment.succeeded side-effects
    // for event tickets / enquiry deposits (payments module emits it).
    this.outbox?.registerHandler('payment.succeeded', async (event) => {
      await this.handlePaymentSucceeded(event.payload, event.nowAt, event.aggregateId);
    }, { timeoutMs: NOTIFICATION_HANDLER_TIMEOUT_MS });
    this.outbox?.registerHandler('order.status_changed', async (event) => {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      if (payload.toStatus === 'READY') {
        await this.handleOutboxEvent(
          'order.ready', event.aggregateType, event.aggregateId,
          event.payload, event.id, event.nowAt,
        );
      }
    }, { timeoutMs: NOTIFICATION_HANDLER_TIMEOUT_MS });
    this.jobs?.register('notifications.flush-queued', async (now) => {
      await this.flushQueued(now);
    });
    if (!this.outbox) {
      this.logger.warn(
        'OutboxService not injectable in NotificationsModule — coordinator must provide it globally so notification handlers register.',
      );
    }
  }

  getConfig(): Promise<NotificationsConfig> {
    return this.delivery().getConfig();
  }

  hasConsent(params: {
    userId?: string;
    email?: string;
    phone?: string;
    channel: NotificationChannel;
    marketing?: boolean;
  }): Promise<boolean> {
    return this.delivery().hasConsent(params);
  }

  send(rawParams: SendParams): Promise<{ status: NotificationStatus; logId: string }> {
    return this.delivery().send(rawParams);
  }

  flushQueued(now = new Date()): Promise<{ sent: number; skipped: number }> {
    return this.delivery().flushQueued(now);
  }

  handleOutboxEvent(
    eventType: string,
    aggregateType: string,
    aggregateId: string,
    payload: unknown,
    outboxEventId?: string,
    nowAt?: () => Date,
  ): Promise<void> {
    return this.outboxHandler().handleOutboxEvent(
      eventType, aggregateType, aggregateId, payload, outboxEventId,
      nowAt,
    );
  }

  handlePaymentSucceeded(
    payload: unknown,
    nowAt?: () => Date,
    aggregatePaymentId?: string,
  ): Promise<void> {
    return this.outboxHandler().handlePaymentSucceeded(
      payload, nowAt, aggregatePaymentId,
    );
  }

  listTemplates(q: ListQueryDto) {
    return this.admin().listTemplates(q);
  }

  createTemplate(dto: UpsertTemplateDto, actorId: string) {
    return this.admin().createTemplate(dto, actorId);
  }

  updateTemplate(id: string, dto: UpdateTemplateDto, actorId: string) {
    return this.admin().updateTemplate(id, dto, actorId);
  }

  deleteTemplate(id: string, actorId: string) {
    return this.admin().deleteTemplate(id, actorId);
  }

  listLogs(q: LogQueryDto) {
    return this.admin().listLogs(q);
  }

  retryFailedLog(id: string, actorId: string) {
    return this.admin().retryFailedLog(id, actorId);
  }

  testSend(dto: TestSendDto, actorId: string) {
    return this.admin().testSend(dto, actorId);
  }
}
