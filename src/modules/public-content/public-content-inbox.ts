/** Contact inbox + newsletter lifecycle and their admin views
 * (round-11 split from PublicContentService). */
import { HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import { randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import { codeRef, restaurantName } from '../../config/brand';
import { assertEnumFilter, validationError, writeAudit } from '../audit-logs/shared.util';
import { CSV_UTF8_BOM, csvSafeCell } from '../../common/utils/security.util';
import type { ContactDto, ContactMessageQueryDto, NewsletterQueryDto, NewsletterDto } from './dto';
import {
  bad,
  makeNewsletterToken,
  newsletterLink,
  resolveNewsletterSecret,
  verifyNewsletterToken,
} from './public-content-helpers';

export class PublicContentInbox {
  constructor(
    private readonly prisma: PrismaService,
    // Round 35B: newsletter secret + link base come from the validated
    // env schema via ConfigService, never process.env. Optional only
    // so unit tests can construct the inbox directly; the newsletter
    // paths fail closed (503) when no config was injected.
    private readonly config?: ConfigService<Env, true>,
  ) {}

  private newsletterSecret(): string {
    return resolveNewsletterSecret(this.config);
  }

  private newsletterUrl(path: string, token: string): string {
    const base = this.config?.get('PUBLIC_WEB_URL') || this.config?.get('APP_URL') || '';
    return newsletterLink(path, token, base);
  }

  /**
   * Contact form: message + outbox notification row in one transaction
   * (the outbox drainer delivers the staff notification; payload holds
   * ids/topic only, not the message body).
   */
  async submitContact(dto: ContactDto, _meta: { ipAddress?: string }) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = `${codeRef('MSG')}-${Date.now().toString(36).toUpperCase()}${randomBytes(2)
        .toString('hex')
        .toUpperCase()}`;
      try {
        const message = await this.prisma.$transaction(async (tx) => {
          const created = await tx.contactMessage.create({
            data: {
              code,
              name: dto.name.trim(),
              email: dto.email.trim().toLowerCase(),
              phone: dto.phone ?? null,
              topic: dto.topic ?? 'OTHER',
              subject: dto.subject ?? null,
              message: dto.message.trim(),
            },
          });
          // Round 53C: id only. Code/topic/name/guest email
          // derive from the ContactMessage row at drain; the
          // submitter IP was never used by template or handler
          // (staff alert + guest ack), so it is not stored here.
          await tx.outboxEvent.create({
            data: {
              aggregateType: 'ContactMessage',
              aggregateId: created.id,
              eventType: 'contact.message.received',
              payload: { contactMessageId: created.id },
            },
          });
          return created;
        });
        return {
          code: message.code,
          status: message.status,
          message: 'Thanks — your message has been received. We will reply by email.',
        };
      } catch (err) {
        const isUniqueClash =
          err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
        if (!isUniqueClash || attempt === 2) throw err;
      }
    }
    // Unreachable: the loop either returns or throws.
    throw new AppError(
      ErrorCodes.INTERNAL_ERROR,
      'Could not save your message. Please try again.',
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }

  /**
   * Newsletter double opt-in (finding 18): signup creates a PENDING
   * subscriber (unsubscribedAt set + source "pending:<origin>") and emails
   * a signed confirm link. Only confirmation activates marketing consent.
   * Upsert + one P2002 retry makes concurrent signups race-safe.
   */
  async subscribeNewsletter(
    dto: NewsletterDto,
    _meta: { ipAddress?: string; userAgent?: string },
  ) {
    if (dto.consent !== true) {
      throw bad('consent must be true to subscribe to the newsletter.');
    }
    const email = dto.email.trim().toLowerCase();
    const origin = (dto.source ?? 'website').slice(0, 40);
    const existing = await this.prisma.newsletterSubscriber.findUnique({
      where: { email },
    });
    if (existing && !existing.unsubscribedAt) {
      return {
        email, subscribed: true, alreadySubscribed: true,
        pendingConfirmation: false,
        message: 'You are already subscribed.',
      };
    }
    const confirmToken = makeNewsletterToken(
      email, 'confirm', new Date(Date.now() + 48 * 3600 * 1000),
      this.newsletterSecret(),
    );
    const attempt = () => this.prisma.$transaction(async (tx) => {
      const row = await tx.newsletterSubscriber.upsert({
        where: { email },
        update: {
          name: dto.name ?? existing?.name ?? null,
          consentAt: new Date(),
          unsubscribedAt: new Date(), // pending until confirmed
          source: `pending:${origin}`,
        },
        create: {
          email, name: dto.name ?? null,
          unsubscribedAt: new Date(), source: `pending:${origin}`,
        },
      });
      // Round 53C: email/name derive from the subscriber row
      // at drain; IP/user-agent were unused by template and
      // handler. confirmUrl stays: the signed token (HMAC over
      // email+purpose+expiry) is minted here with the config
      // secret and is not stored in the DB, so the handler
      // cannot re-derive this exact link (see 53C spec).
      await tx.outboxEvent.create({
        data: {
          aggregateType: 'NewsletterSubscriber',
          aggregateId: row.id,
          eventType: 'newsletter.confirmation_requested',
          payload: {
            subscriberId: row.id,
            confirmUrl: this.newsletterUrl('/newsletter/confirm', confirmToken),
          },
        },
      });
      return row;
    });
    try {
      await attempt();
    } catch (err) {
      const clash = err instanceof Prisma.PrismaClientKnownRequestError
        && err.code === 'P2002';
      if (!clash) throw err;
      await attempt(); // lost the create race; upsert path now applies
    }
    return {
      email, subscribed: false, alreadySubscribed: false,
      pendingConfirmation: true,
      message: 'Almost there — please confirm via the email we just sent.',
    };
  }

  async confirmNewsletter(token: string, meta: { ipAddress?: string; userAgent?: string }) {
    const { email } = verifyNewsletterToken(token, 'confirm', this.newsletterSecret());
    const existing = await this.prisma.newsletterSubscriber.findUnique({
      where: { email },
    });
    if (!existing) throw bad('This subscription link is no longer valid.');
    if (!existing.unsubscribedAt) {
      return { email, subscribed: true, alreadySubscribed: true, message: 'Already confirmed.' };
    }
    // Only a PENDING signup may confirm (round 13): a confirm link
    // issued before an unsubscribe stayed valid for 48h and silently
    // re-subscribed the address, overriding the withdrawal.
    if (!existing.source?.startsWith('pending:')) {
      throw bad('This subscription link is no longer valid. Please subscribe again.');
    }
    const origin = existing.source.slice('pending:'.length);
    const unsubscribeToken = makeNewsletterToken(
      email, 'unsubscribe', new Date(Date.now() + 365 * 24 * 3600 * 1000),
      this.newsletterSecret(),
    );
    await this.prisma.$transaction(async (tx) => {
      // Round-18C: conditional on still-pending — an unsubscribe that
      // landed after the read above must win over this confirm.
      const claimed = await tx.newsletterSubscriber.updateMany({
        where: { email, source: { startsWith: 'pending:' } },
        data: { consentAt: new Date(), unsubscribedAt: null, source: origin },
      });
      if (claimed.count === 0) {
        throw bad('This subscription link is no longer valid. Please subscribe again.');
      }
      const row = existing;
      await tx.consentRecord.create({
        data: {
          email, type: 'EMAIL_MARKETING', granted: true,
          source: `newsletter:${origin}`,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
      });
      // Keep the account marketing flag in step with the newsletter
      // state (round 13): two sources of truth let a confirmed
      // subscriber still look opted-out (and vice versa).
      const account = await tx.user.findUnique({
        where: { email }, select: { id: true },
      });
      if (account) {
        await tx.customerProfile.updateMany({
          where: { userId: account.id }, data: { consentEmail: true },
        });
      }
      await tx.outboxEvent.create({
        data: {
          aggregateType: 'NewsletterSubscriber',
          aggregateId: row.id,
          eventType: 'newsletter.subscribed',
          payload: {
            subscriberId: row.id,
            unsubscribeUrl: this.newsletterUrl('/newsletter/unsubscribe', unsubscribeToken),
          },
        },
      });
    });
    return {
      email, subscribed: true, alreadySubscribed: false,
      message: `Subscription confirmed — welcome to the ${restaurantName()} list.`,
    };
  }

  async unsubscribeNewsletter(token: string, meta: { ipAddress?: string }) {
    const { email } = verifyNewsletterToken(token, 'unsubscribe', this.newsletterSecret());
    const existing = await this.prisma.newsletterSubscriber.findUnique({
      where: { email },
    });
    if (!existing) return { email, subscribed: false, message: 'You are unsubscribed.' };
    if (existing.unsubscribedAt && !existing.source?.startsWith('pending:')) {
      return { email, subscribed: false, message: 'You are already unsubscribed.' };
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.newsletterSubscriber.update({
        where: { email },
        data: { unsubscribedAt: new Date(), source: 'unsubscribed' },
      });
      await tx.consentRecord.create({
        data: {
          email, type: 'EMAIL_MARKETING', granted: false,
          source: 'newsletter:unsubscribe',
          ipAddress: meta.ipAddress ?? null,
          withdrawnAt: new Date(),
        },
      });
      const account = await tx.user.findUnique({
        where: { email }, select: { id: true },
      });
      if (account) {
        await tx.customerProfile.updateMany({
          where: { userId: account.id }, data: { consentEmail: false },
        });
      }
      // A queued marketing welcome must not land after unsubscribe.
      await tx.notificationLog.updateMany({
        where: {
          toAddress: email, status: 'QUEUED',
          templateKey: 'newsletter.welcome',
        },
        data: { status: 'SKIPPED_NO_CONSENT' },
      });
    });
    return { email, subscribed: false, message: 'You have been unsubscribed.' };
  }

  // ---------------------------------------------------------- admin: newsletter
  private newsletterStatus(row: { unsubscribedAt: Date | null; source: string | null }) {
    if (!row.unsubscribedAt) return 'confirmed';
    return row.source?.startsWith('pending:') ? 'pending' : 'unsubscribed';
  }

  async adminNewsletterList(query: NewsletterQueryDto) {
    const status = assertEnumFilter(
      query.status, ['pending', 'confirmed', 'unsubscribed'], 'status',
    );
    const where: Prisma.NewsletterSubscriberWhereInput = {
      ...(status === 'confirmed' ? { unsubscribedAt: null } : {}),
      ...(status === 'pending'
        ? { unsubscribedAt: { not: null }, source: { startsWith: 'pending:' } }
        : {}),
      ...(status === 'unsubscribed'
        ? {
            unsubscribedAt: { not: null },
            NOT: { source: { startsWith: 'pending:' } },
          }
        : {}),
      ...(query.search
        ? { email: { contains: query.search, mode: 'insensitive' as const } }
        : {}),
    };
    const [items, total, confirmed, pending, unsubscribed] = await Promise.all([
      this.prisma.newsletterSubscriber.findMany({
        where,
        orderBy: parseSort(query.sort, ['createdAt', 'email'], { createdAt: 'desc' }),
        skip: query.skip, take: query.take,
      }),
      this.prisma.newsletterSubscriber.count({ where }),
      this.prisma.newsletterSubscriber.count({ where: { unsubscribedAt: null } }),
      this.prisma.newsletterSubscriber.count({
        where: { unsubscribedAt: { not: null }, source: { startsWith: 'pending:' } },
      }),
      this.prisma.newsletterSubscriber.count({
        where: {
          unsubscribedAt: { not: null },
          NOT: { source: { startsWith: 'pending:' } },
        },
      }),
    ]);
    return {
      ...paginate(
        items.map((row) => ({ ...row, status: this.newsletterStatus(row) })),
        total, query.page, query.limit,
      ),
      counts: { confirmed, pending, unsubscribed },
    };
  }

  /** Confirmed subscribers only, CSV, audited by the controller permission. */
  async adminNewsletterExport(actorId: string): Promise<string> {
    // Canonical cell safety (round 20A): the local copy missed CR-prefixed
    // formulas and the |/% starters csvSafeCell now covers.
    const cell = csvSafeCell;
    // Round-3 perf: cursor-batched fetch (was one 50,000-row findMany).
    // Row objects in memory are bounded by the batch; the returned CSV
    // string itself is the deliverable. The 50,000-row cap and
    // createdAt-ascending order are unchanged (id breaks ties so the
    // cursor is stable).
    const BATCH = 5000;
    const MAX_ROWS = 50000;
    const lines = ['email,name,source,consentAt'];
    let cursorId: string | undefined;
    let rowCount = 0;
    while (rowCount < MAX_ROWS) {
      const take = Math.min(BATCH, MAX_ROWS - rowCount);
      const rows = await this.prisma.newsletterSubscriber.findMany({
        where: { unsubscribedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        select: { id: true, email: true, name: true, source: true, consentAt: true },
      });
      if (rows.length === 0) break;
      for (const r of rows) {
        lines.push(
          [r.email, r.name, r.source, r.consentAt.toISOString()].map(cell).join(','),
        );
      }
      rowCount += rows.length;
      cursorId = rows[rows.length - 1]!.id;
      if (rows.length < take) break;
    }
    await writeAudit(this.prisma, {
      actorId, action: 'newsletter.export', entityType: 'NewsletterSubscriber',
      after: { rowCount },
    });
    // BOM first, like buildCsv, for unicode subscriber names in Excel.
    return CSV_UTF8_BOM + lines.join('\r\n') + '\r\n';
  }

  // ---------------------------------------------------------- admin: contact inbox
  async adminContactList(query: ContactMessageQueryDto) {
    const status = assertEnumFilter(query.status, [
      'NEW', 'READ', 'REPLIED', 'ARCHIVED', 'SPAM',
    ], 'status');
    const topic = assertEnumFilter(query.topic, [
      'RESERVATION_HELP', 'PRIVATE_DINING', 'CATERING', 'LOST_AND_FOUND',
      'FEEDBACK', 'OTHER',
    ], 'topic');
    const where: Prisma.ContactMessageWhereInput = {
      ...(status ? { status } : {}),
      ...(topic ? { topic } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' as const } },
              { email: { contains: query.search, mode: 'insensitive' as const } },
              { code: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [items, total, grouped] = await Promise.all([
      this.prisma.contactMessage.findMany({
        where,
        orderBy: parseSort(query.sort, ['createdAt', 'status'], { createdAt: 'desc' }),
        skip: query.skip, take: query.take,
      }),
      this.prisma.contactMessage.count({ where }),
      this.prisma.contactMessage.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    return {
      ...paginate(items, total, query.page, query.limit),
      statusCounts: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])),
    };
  }

  async adminContactDetail(id: string) {
    const message = await this.prisma.contactMessage.findUnique({ where: { id } });
    if (!message) throw AppError.notFound('Contact message');
    return message;
  }

  async adminContactUpdate(id: string, statusRaw: string, actorId: string) {
    const status = assertEnumFilter(statusRaw, [
      'NEW', 'READ', 'REPLIED', 'ARCHIVED', 'SPAM',
    ], 'status');
    if (!status) throw validationError('status is required.', 'status');
    const message = await this.prisma.contactMessage.findUnique({ where: { id } });
    if (!message) throw AppError.notFound('Contact message');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.contactMessage.update({
        where: { id },
        data: {
          status,
          ...(status === 'REPLIED' && !message.repliedAt
            ? { repliedAt: new Date() }
            : {}),
        },
      });
      await writeAudit(tx, {
        actorId, action: 'contact.update', entityType: 'ContactMessage',
        entityId: id, before: { status: message.status }, after: { status },
      });
      return updated;
    });
  }
}
