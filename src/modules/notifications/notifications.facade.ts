/**
 * Notifications facade — the single front door other code calls to send
 * messages; it passes each job to the delivery, outbox or admin service.
 */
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

/**
 * Round 41B handler-timeout alignment. A notification handler
 * invocation sends at most two provider messages sequentially:
 * contact.message.received (staff + guest email) and
 * payment.succeeded (event-booking + enquiry email) are the
 * two-email cases; generic events are email+SMS at most. Since
 * round 41B the handler path makes ONE SMTP attempt per message
 * (delivery sendInner passes maxAttempts: 1; a transient failure
 * logs a QUEUED retry row the flush job re-sends with the full
 * 3-attempt budget), so the provider worst case per invocation
 * is 2 x 40s email + 10s SMS. The registered timeout adds 30s
 * for template/consent/aggregate DB lookups and log writes, so
 * the drainer no longer abandons a handler mid-send at the
 * default 30s and retries it after the 1m backoff alongside the
 * still-running original (round 37C flag). Round 40B dedupe
 * already suppressed that duplicate for generic events and the
 * payment.succeeded CAS for its sends; this removes the
 * abandoned-invocation window itself instead of relying on
 * them, and stops burning outbox attempts on in-progress
 * dedupe claims. 120s stays safely inside the outbox deliver
 * budget (claim stale 10m - 1m) and the jobs tick: the outbox
 * stage is deadline-capped at one 5m job timeout, so worst-case
 * overshoot is 5m + 120s < 8m tick budget < 10m lock transaction.
 * Residual: SMTP socketTimeout is inactivity-based, so a
 * trickling server can still outlive any finite timeout; then
 * dedupe in-progress (5m stale) / CAS absorb the redelivery,
 * as documented in round 40B W2.
 */
export const NOTIFICATION_HANDLER_TIMEOUT_MS =
  2 * EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS + SMS_SEND_WORST_CASE_MS + 30_000;

/**
 * NotificationsService — facade over the split collaborators:
 * - NotificationsDeliveryService: config, consent, send, log,
 *   quiet-hours queue flush.
 * - NotificationsOutboxService: outbox event handlers and
 *   payment.succeeded side-effects.
 * - NotificationsAdminService: templates, logs, retry, test-send.
 * - notifications.dto.ts / notifications.types.ts: DTOs, templates,
 *   event mapping and pure helpers.
 *
 * The public API, constructor signature and lifecycle behaviour are
 * identical to the pre-split service; collaborators are composed
 * here (not Nest providers) so manual construction in specs and the
 * module wiring stay unchanged. The class lives in this file (not
 * notifications.service.ts) so the controller/module extracted from
 * the old single file can import it without an import cycle through
 * the notifications.service.ts re-export barrel.
 *
 * Collaborators are built per call from the instance fields rather
 * than cached in the constructor: they are stateless wrappers, and
 * an existing spec builds the service via
 * Object.create(NotificationsService.prototype) with only
 * logger/prisma/email/sms assigned, then calls retryFailedLog.
 */
@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly sms: SmsService,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
    // Round 56B: newsletter link base for the drain-time host
    // check (ConfigModule is global, so Nest always injects it;
    // @Optional only keeps direct unit-test construction working,
    // where no base means only relative links render).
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

  // Round 37C: re-init guard. Jobs register by name (overwrite),
  // but outbox handlers are fresh closures each init and dedupe
  // only by identity — a second init double-delivered every event.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    for (const eventType of Object.keys(EVENT_NOTIFICATIONS)) {
      this.outbox?.registerHandler(eventType, async (event) => {
        // Round 40B: event.id is the dedupe key seed — it was
        // dropped here, which is why generic notifications were
        // at-least-once across redelivery.
        await this.handleOutboxEvent(
          eventType, event.aggregateType, event.aggregateId,
          // Round 53B: forward the drain's DB-anchored nowAt so
          // reminder/quiet-hours decisions leave the instance
          // clock (the flush job adopted its anchor in 41B).
          event.payload, event.id, event.nowAt,
        );
      }, { timeoutMs: NOTIFICATION_HANDLER_TIMEOUT_MS });
    }
    // Single-handler outbox: this module owns payment.succeeded side-effects
    // for event tickets / enquiry deposits (payments module emits it).
    this.outbox?.registerHandler('payment.succeeded', async (event) => {
      // Round 54C: aggregate payment is the authority (see
      // handlePaymentSucceeded).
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
    // Round 41B: adopt the tick's DB-anchored now (round 40C
    // threaded it to the other 10 jobs; this closure dropped it,
    // so flush lease/quiet-hours/retry decisions ran on the
    // instance clock while outbox claiming and every other job
    // used the DB clock — a skewed instance could steal a fresh
    // claim lease early or hold quiet-hours rows past opening).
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

  /**
   * Flush QUEUED notifications. The jobs tick passes its
   * DB-anchored now (round 41B); direct callers (specs, any future
   * admin-triggered flush) default to the instance clock, which
   * is appropriate there — an HTTP-triggered call has no DB
   * anchor to thread, and the 10m claim lease dwarfs any
   * NTP-disciplined skew between the two clocks.
   */
  flushQueued(now = new Date()): Promise<{ sent: number; skipped: number }> {
    return this.delivery().flushQueued(now);
  }

  handleOutboxEvent(
    eventType: string,
    aggregateType: string,
    aggregateId: string,
    payload: unknown,
    outboxEventId?: string,
    // Round 53B: anchored handler now; omitted by direct callers,
    // which fall back to the instance clock in the handler.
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
