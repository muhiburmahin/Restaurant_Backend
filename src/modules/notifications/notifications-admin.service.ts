/**
 * Notifications admin service — admins manage message templates, read send
 * logs, retry failures and send a test message.
 */
import type { Logger } from '@nestjs/common';
import type { NotificationStatus, Prisma } from '@prisma/client';
import { restaurantName } from '../../config/brand';
import { ListQueryDto, parseSort } from '../../common/dto/list-query.dto';
import { paginate } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../../integrations/email/email.service';
import {
  isTransientDeliveryError, SmsService,
} from '../../integrations/sms/sms.service';
import {
  assertEnumFilter, normalizePhoneE164, phoneVariants, writeAudit,
} from '../audit-logs/shared.util';
import type {
  LogQueryDto, TestSendDto, UpdateTemplateDto, UpsertTemplateDto,
} from './notifications.dto';
import { DEFAULT_TEMPLATES, sanitizeSubject } from './notifications.types';
import {
  MAX_SMS_SEGMENTS, NotificationsDeliveryService, isInternalLog,
  isMarketingLog, isPlaceholderRecipient, retryMarker, smsSegmentCount,
} from './notifications-delivery.service';

/**
 * Admin template/log management, FAILED-log retry and test sends.
 * Composed by NotificationsService.
 */
/**
 * Log projection (round 15): stored bodies can carry live credentials
 * (newsletter confirm/unsubscribe token URLs) and the error column can
 * hold an internal claim token — scrub both on read. The stored row is
 * untouched, so retry still re-sends the original body.
 */
export function presentLog<T extends { subject: string | null; body: string; error: string | null }>(
  log: T,
): T {
  const scrub = (value: string | null): string | null =>
    value === null
      ? null
      : value
          .replace(/([?&](?:token|code)=)[^\s&"']+/gi, '$1[redacted]')
          .replace(/\b(?:retry-)?claimed:[^\s"']+/gi, '[redacted]');
  return { ...log, subject: scrub(log.subject), body: scrub(log.body) ?? log.body, error: scrub(log.error) };
}

export class NotificationsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly sms: SmsService,
    private readonly delivery: NotificationsDeliveryService,
    private readonly logger: Logger,
  ) {}

  // ------------------------------------------------------------------ admin
  async listTemplates(q: ListQueryDto) {
    const [items, total] = await Promise.all([
      this.prisma.notificationTemplate.findMany({
        orderBy: parseSort(q.sort, ['key', 'channel', 'updatedAt'], { key: 'asc' }),
        skip: q.skip, take: q.take,
      }),
      this.prisma.notificationTemplate.count(),
    ]);
    return {
      ...paginate(items, total, q.page, q.limit),
      builtInDefaults: Object.keys(DEFAULT_TEMPLATES),
    };
  }

  async createTemplate(dto: UpsertTemplateDto, actorId: string) {
    const existing = await this.prisma.notificationTemplate.findUnique({
      where: { key_channel: { key: dto.key, channel: dto.channel } },
    });
    if (existing) {
      throw AppError.conflict(
        `Template "${dto.key}" already exists for ${dto.channel}. Edit it instead.`,
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const template = await tx.notificationTemplate.create({
        data: {
          key: dto.key, channel: dto.channel, subject: dto.subject ?? null,
          body: dto.body, isEnabled: dto.isEnabled ?? true,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'notification.template_create',
        entityType: 'NotificationTemplate', entityId: template.id,
        after: { key: template.key, channel: template.channel },
      });
      return template;
    });
  }

  async updateTemplate(id: string, dto: UpdateTemplateDto, actorId: string) {
    const template = await this.prisma.notificationTemplate.findUnique({ where: { id } });
    if (!template) throw AppError.notFound('Notification template');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.notificationTemplate.update({
        where: { id },
        data: {
          ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
          ...(dto.body !== undefined ? { body: dto.body } : {}),
          ...(dto.isEnabled !== undefined ? { isEnabled: dto.isEnabled } : {}),
        },
      });
      await writeAudit(tx, {
        actorId, action: 'notification.template_update',
        entityType: 'NotificationTemplate', entityId: id,
        before: { isEnabled: template.isEnabled }, after: { isEnabled: updated.isEnabled },
      });
      return updated;
    });
  }

  async deleteTemplate(id: string, actorId: string) {
    const template = await this.prisma.notificationTemplate.findUnique({ where: { id } });
    if (!template) throw AppError.notFound('Notification template');
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationTemplate.delete({ where: { id } });
      await writeAudit(tx, {
        actorId, action: 'notification.template_delete',
        entityType: 'NotificationTemplate', entityId: id,
        before: { key: template.key, channel: template.channel },
      });
    });
    return { id, deleted: true, note: 'Built-in default template applies again if one exists.' };
  }

  async listLogs(q: LogQueryDto) {
    const channel = assertEnumFilter(q.channel, ['EMAIL', 'SMS'], 'channel');
    const status = assertEnumFilter(
      q.status, ['QUEUED', 'SENT', 'FAILED', 'STUBBED', 'SKIPPED_NO_CONSENT'], 'status',
    );
    const where: Prisma.NotificationLogWhereInput = {
      ...(channel ? { channel } : {}),
      ...(status ? { status } : {}),
      ...(q.templateKey ? { templateKey: q.templateKey } : {}),
      ...(q.search ? { toAddress: { contains: q.search, mode: 'insensitive' } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.notificationLog.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'status']),
        skip: q.skip, take: q.take,
      }),
      this.prisma.notificationLog.count({ where }),
    ]);
    return paginate(items.map(presentLog), total, q.page, q.limit);
  }

  /**
   * Admin retry of a FAILED delivery (round-6 dead-letter visibility):
   * re-sends the stored subject/body. The row is claimed by CAS
   * (FAILED -> QUEUED with a claim token in `error`, same pattern as
   * flushQueued) so two admins / a flusher cannot double-send.
   * Consent is rechecked at retry time; quiet hours are NOT reapplied
   * (an explicit admin retry is a deliberate send). A FAILED row with
   * no body (missing template) cannot be retried — fix the template
   * and use test-send / re-trigger the business event instead.
   * Note: if the provider actually delivered but reported failure,
   * the guest may receive a duplicate — that is inherent to retry.
   * Clock (round 41B): the claim token and sentAt below use the
   * instance clock — this is an HTTP-triggered path with no
   * DB-anchored tick now to thread (unlike the flush job). The
   * flush compares the token against its DB-anchored clock; the
   * 10m lease dwarfs NTP-disciplined skew, so the only effect is
   * reclaim timing shifting by the skew, never a stolen fresh
   * claim under any sane clock discipline.
   *
   * Round 44B request-timeout cap (round 43C admin gift-card
   * precedent): the inline email used the full 3-attempt SMTP
   * budget (~121s worst case), outliving the default 60s
   * REQUEST_TIMEOUT_MS — the admin got a 504 while the send
   * finished in the background, with no way to tell whether
   * it landed. The inline attempt is now single (~40s worst
   * case, inside the default request timeout alongside the
   * claim/consent/audit DB work; SMS was already a single
   * 10s attempt). A transient failure is not lost and does
   * not need the admin to babysit it: the row goes back to
   * QUEUED with a retry marker (marketing/internal flags
   * preserved) and the flush job re-sends it with the full
   * attempt budget and backoff, exactly as after a handler-
   * path transient failure — so the response status can be
   * QUEUED, not only SENT/FAILED. Definitive failures stay
   * FAILED for a deliberate admin decision. Residual: a
   * REQUEST_TIMEOUT_MS configured well below the default can
   * still cut across one attempt; the claim lease + flush
   * reclaim then own recovery, as before.
   */
  async retryFailedLog(id: string, actorId: string) {
    const entry = await this.prisma.notificationLog.findUnique({
      where: { id },
    });
    if (!entry) throw AppError.notFound('Notification log');
    if (entry.status !== 'FAILED') {
      throw AppError.conflict(
        `Notification log is ${entry.status}, not FAILED; only failed deliveries can be retried.`,
      );
    }
    if (!entry.body) {
      throw AppError.conflict(
        'Notification log has no stored body (missing template); fix the template first.',
      );
    }
    const claimToken = `retry-claimed:${new Date().toISOString()}:${entry.id}`;
    const claimed = await this.prisma.notificationLog.updateMany({
      where: { id, status: 'FAILED' },
      data: { status: 'QUEUED', error: claimToken },
    });
    if (claimed.count === 0) {
      throw AppError.conflict(
        'Notification log changed state concurrently; refresh and retry.',
      );
    }
    const marketing = isMarketingLog(entry);
    // Round 19B: staff-alert rows (contact.received / payment.alert)
    // are internal — the guest-consent recheck must not block an
    // admin retrying one. Placeholder recipients and over-long SMS
    // bodies are refused the same as in send()/flush.
    const internal = isInternalLog(entry);
    const blocked = entry.channel === 'EMAIL'
      && isPlaceholderRecipient(entry.toAddress)
      ? 'Recipient is an anonymized/no-email placeholder address'
      : entry.channel === 'SMS'
        && smsSegmentCount(entry.body) > MAX_SMS_SEGMENTS
        ? `SMS body is ${smsSegmentCount(entry.body)} segments (max ${MAX_SMS_SEGMENTS}); shorten the template`
        : null;
    const consented = !blocked && (internal
      || await this.delivery.hasConsent({
        email: entry.channel === 'EMAIL' ? entry.toAddress : undefined,
        phone: entry.channel === 'SMS' ? entry.toAddress : undefined,
        channel: entry.channel,
        marketing,
      }));
    let status: NotificationStatus;
    let error: string | null = null;
    let providerRef: string | null = null;
    if (blocked) {
      status = entry.channel === 'EMAIL' ? 'SKIPPED_NO_CONSENT' : 'FAILED';
      error = blocked;
    } else if (!consented) {
      status = 'SKIPPED_NO_CONSENT';
      error = 'No consent on record at retry time';
    } else {
      try {
        const result =
          entry.channel === 'EMAIL'
            ? await this.email.send({
                to: entry.toAddress,
                // Round 18A: legacy FAILED rows may carry CRLF in
                // the stored subject; never into the header.
                subject: sanitizeSubject(entry.subject ?? restaurantName()),
                text: entry.body,
              }, { maxAttempts: 1 })
            : await this.sms.send(entry.toAddress, entry.body);
        status = result.stubbed ? 'STUBBED' : 'SENT';
        providerRef = result.providerRef ?? null;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isTransientDeliveryError(err)) {
          // Round 44B: single inline attempt spent — hand the
          // row to the flush job (full budget + backoff)
          // instead of parking it FAILED until an admin
          // notices. Attempt count restarts: the admin's
          // explicit retry is a fresh decision, and the flush
          // cap (MAX_DELIVERY_ATTEMPTS) bounds this chain.
          status = 'QUEUED';
          error = retryMarker(1, message, marketing, { internal });
        } else {
          status = 'FAILED';
          error = message;
        }
      }
    }
    await this.prisma.notificationLog.updateMany({
      where: { id, status: 'QUEUED', error: claimToken },
      data: {
        status,
        error,
        providerRef,
        sentAt: status === 'SENT' || status === 'STUBBED' ? new Date() : null,
      },
    });
    await writeAudit(this.prisma, {
      actorId,
      action: 'notification.log.retry',
      entityType: 'NotificationLog',
      entityId: id,
      before: { status: 'FAILED', channel: entry.channel, templateKey: entry.templateKey },
      after: { status, channel: entry.channel, templateKey: entry.templateKey },
    });
    this.logger.log({
      event: 'notification.retry',
      notificationLogId: id,
      channel: entry.channel,
      status,
    });
    return { id, status };
  }

  /**
   * Test sends may only go to a staff member's own email/phone on file —
   * never an arbitrary guest/third-party address (spam/abuse vector).
   * Round 44B request-timeout check: this is the other synchronous
   * admin send path, and it is already safe — delivery.send makes
   * one SMTP attempt (~40s worst case, round 41B; SMS one 10s
   * attempt), inside the default 60s REQUEST_TIMEOUT_MS, and a
   * transient failure logs a QUEUED retry row for the flush job.
   * No cap needed here; do not route this around delivery.send
   * to a full-budget provider call.
   */
  async testSend(dto: TestSendDto, actorId: string) {
    const to = dto.channel === 'SMS'
      ? (normalizePhoneE164(dto.to) ?? dto.to)
      : dto.to.trim().toLowerCase();
    const staff = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        role: { not: 'CUSTOMER' },
        ...(dto.channel === 'EMAIL'
          ? { email: to }
          : { phone: { in: phoneVariants(dto.to) } }),
      },
      select: { id: true },
    });
    if (!staff) {
      throw AppError.forbidden(
        'Test sends can only go to a staff email/phone on file.',
      );
    }
    const result = await this.delivery.send({
      templateKey: dto.templateKey,
      channel: dto.channel,
      to,
      variables: dto.variables ?? {},
      relatedType: 'AdminTest',
      throwOnMissingTemplate: true,
      // Staff address on file, explicitly requested by an admin:
      // guest consent/quiet-hours must not silently queue/skip it.
      internal: true,
    });
    await writeAudit(this.prisma, {
      actorId, action: 'notification.test_send', entityType: 'NotificationLog',
      entityId: result.logId,
      after: {
        templateKey: dto.templateKey, channel: dto.channel,
        recipientEmail: dto.channel === 'EMAIL' ? to : undefined,
        recipientPhone: dto.channel === 'SMS' ? to : undefined,
        recipientUserId: staff.id,
      },
    });
    return result;
  }
}
