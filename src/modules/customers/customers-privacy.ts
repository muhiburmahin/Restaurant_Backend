/** Customer data export + anonymize/audit scrub (round-11 split
 * from CustomersService). */
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { anonymizedEmail } from '../../config/brand';
import { phoneVariants, redactAuditValue, validationError, writeAudit } from '../audit-logs/shared.util';
import {
  FLUSH_CLAIM_LEASE_MS, parseClaimedAtMs,
} from '../notifications/notifications-delivery.service';
import {
  EXPORT_ANONYMIZE_LOCK_KEY, PII_EXPORT_TYPES,
} from '../exports/exports.service';
import type { StorageService } from '../../integrations/storage/storage.service';

/** Audit rows redacted per short transaction during anonymize (see below). */
export const AUDIT_SCRUB_BATCH_SIZE = 500;

/**
 * Round 39C: how long anonymize waits, after the core scrub commits,
 * for work that was already in flight (a claimed outbox event, a
 * claimed QUEUED notification) to settle so it can be scrubbed in its
 * settled state instead of being fenced mid-claim. One email/SMS send
 * is normally well inside this; see settleInFlightScrub for what
 * happens when the budget runs out.
 */
export const ANONYMIZE_SETTLE_BUDGET_MS = 30_000;
export const ANONYMIZE_SETTLE_POLL_MS = 200;

export class CustomersPrivacy {
  private readonly logger = new Logger(CustomersPrivacy.name);
  private readonly settleBudgetMs: number;
  private readonly settlePollMs: number;
  private readonly storage?: StorageService;

  constructor(
    private readonly prisma: PrismaService,
    opts?: {
      settleBudgetMs?: number;
      settlePollMs?: number;
      /** Round 56C: immediate export-file deletion after the core
       * scrub. Optional so unit constructions without storage keep
       * working — invalidation still blocks downloads and the
       * exports purge job deletes the files. */
      storage?: StorageService;
    },
  ) {
    this.settleBudgetMs = opts?.settleBudgetMs ?? ANONYMIZE_SETTLE_BUDGET_MS;
    this.settlePollMs = opts?.settlePollMs ?? ANONYMIZE_SETTLE_POLL_MS;
    this.storage = opts?.storage;
  }

  /** Cursor-fetch every row (round 2: exports must not silently
   * truncate at take:200/10000 caps inherited from the detail view). */
  private async fetchAll<T extends { id: string }>(
    page: (cursorId: string | null, take: number) => Promise<T[]>,
  ): Promise<T[]> {
    const batchSize = 1000;
    const all: T[] = [];
    let cursor: string | null = null;
    for (;;) {
      const rows = await page(cursor, batchSize);
      all.push(...rows);
      if (rows.length < batchSize) return all;
      cursor = rows[rows.length - 1]!.id;
    }
  }

  /** Full personal-data export for one customer (audited). Complete
   * (round 13): every collection that can hold this person's data is
   * cursor-fetched in full — account-linked rows by userId, child rows
   * through their parent relation, and the email/phone-keyed collections
   * anonymize also scrubs (newsletter, job applications, waitlist,
   * notification logs) matched case-insensitively / by phone variants.
   * Secrets are never exported (gift-card code/PIN hashes, session token
   * hashes). */
  async adminDataExport(id: string, actorId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, role: 'CUSTOMER', deletedAt: null },
      select: {
        id: true, email: true, phone: true, firstName: true, lastName: true,
        status: true, avatarUrl: true, emailVerifiedAt: true,
        createdAt: true, lastLoginAt: true, lastActiveAt: true,
        profile: true,
        loyaltyAccount: {
          select: {
            id: true, pointsBalance: true, lifetimePoints: true, tier: true,
            createdAt: true,
          },
        },
      },
    });
    if (!user) throw AppError.notFound('Customer');
    const email = user.email.toLowerCase();
    const phones = phoneVariants(user.phone);
    const emailMatch = { equals: email, mode: 'insensitive' as const };
    const cursorArgs = (cursor: string | null, take: number) => ({
      orderBy: { id: 'asc' as const },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const all = <T extends { id: string }>(
      page: (cursor: string | null, take: number) => Promise<T[]>,
    ) => this.fetchAll(page);
    const [
      reservations, orders, reviews, giftCards, eventBookings,
      loyaltyTransactions, consentRecords, contactMessages,
      reservationGuests, reservationNotes, orderItems, payments,
      giftCardTransactions, giftCardDeliveries, authSessions,
      reviewHelpfulVotes, newsletterSubscriptions, jobApplications,
      waitlistEntries, notificationLogs, enquiries,
    ] = await Promise.all([
      // Full rows: guest name/contact, notes, address and cancel reasons
      // are the subject's own data and belong in the export.
      all((c, t) => this.prisma.reservation.findMany({
        where: { userId: id }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.order.findMany({
        where: { userId: id }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.review.findMany({
        where: { userId: id }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.giftCard.findMany({
        where: { buyerUserId: id }, ...cursorArgs(c, t),
        select: {
          id: true, code: true, codeLast4: true, initialAmountCents: true,
          balanceCents: true, status: true, recipientName: true,
          recipientEmail: true, senderName: true, message: true,
          occasion: true, deliveryMethod: true, scheduledAt: true,
          buyerEmail: true, isCorporate: true, expiresAt: true,
          createdAt: true,
        },
      })),
      all((c, t) => this.prisma.eventBooking.findMany({
        where: { userId: id }, ...cursorArgs(c, t),
      })),
      user.loyaltyAccount
        ? all((c, t) => this.prisma.loyaltyTransaction.findMany({
            where: { accountId: user.loyaltyAccount!.id }, ...cursorArgs(c, t),
          }))
        : Promise.resolve([]),
      all((c, t) => this.prisma.consentRecord.findMany({
        where: {
          OR: [
            { userId: id }, { email: emailMatch },
            ...(phones.length ? [{ phone: { in: phones } }] : []),
          ],
        },
        ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.contactMessage.findMany({
        where: { userId: id }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.reservationGuest.findMany({
        where: { OR: [{ userId: id }, { reservation: { userId: id } }] },
        ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.reservationNote.findMany({
        where: { reservation: { userId: id } }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.orderItem.findMany({
        where: { order: { userId: id } }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.payment.findMany({
        where: {
          OR: [
            { order: { userId: id } },
            { reservation: { userId: id } },
            { eventBooking: { userId: id } },
            { giftCard: { buyerUserId: id } },
          ],
        },
        ...cursorArgs(c, t),
        select: {
          id: true, purpose: true, provider: true, status: true,
          amountCents: true, currency: true, orderId: true,
          reservationId: true, giftCardId: true, eventBookingId: true,
          createdAt: true,
        },
      })),
      all((c, t) => this.prisma.giftCardTransaction.findMany({
        where: { giftCard: { buyerUserId: id } }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.giftCardDelivery.findMany({
        where: { giftCard: { buyerUserId: id } }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.authSession.findMany({
        where: { userId: id }, ...cursorArgs(c, t),
        select: {
          id: true, deviceLabel: true, userAgent: true, ipAddress: true,
          createdAt: true, lastUsedAt: true, expiresAt: true,
          revokedAt: true,
        },
      })),
      all((c, t) => this.prisma.reviewHelpfulVote.findMany({
        where: { userId: id }, ...cursorArgs(c, t),
        select: { id: true, reviewId: true, createdAt: true },
      })),
      all((c, t) => this.prisma.newsletterSubscriber.findMany({
        where: { email: emailMatch }, ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.jobApplication.findMany({
        where: {
          OR: [
            { email: emailMatch },
            ...(phones.length ? [{ phone: { in: phones } }] : []),
          ],
        },
        ...cursorArgs(c, t),
      })),
      phones.length
        ? all((c, t) => this.prisma.waitlistEntry.findMany({
            where: { guestPhone: { in: phones } }, ...cursorArgs(c, t),
          }))
        : Promise.resolve([]),
      all((c, t) => this.prisma.notificationLog.findMany({
        where: {
          OR: [
            { toAddress: emailMatch },
            ...(phones.length ? [{ toAddress: { in: phones } }] : []),
          ],
        },
        ...cursorArgs(c, t),
      })),
      all((c, t) => this.prisma.enquiry.findMany({
        where: {
          OR: [
            { guestEmail: emailMatch },
            ...(phones.length ? [{ guestPhone: { in: phones } }] : []),
          ],
        },
        ...cursorArgs(c, t),
      })),
    ]);
    await writeAudit(this.prisma, {
      actorId, action: 'customer.data_export', entityType: 'User', entityId: id,
    });
    return {
      exportedAt: new Date().toISOString(),
      customer: {
        ...user,
        loyaltyAccount: user.loyaltyAccount
          ? { ...user.loyaltyAccount, transactions: loyaltyTransactions }
          : null,
        consentRecords,
        reservations,
        orders,
      },
      reviews, giftCards, eventBookings, contactMessages,
      reservationGuests, reservationNotes, orderItems, payments,
      giftCardTransactions, giftCardDeliveries, authSessions,
      reviewHelpfulVotes, newsletterSubscriptions, jobApplications,
      waitlistEntries, notificationLogs, enquiries,
      counts: {
        reservations: reservations.length,
        orders: orders.length,
        reviews: reviews.length,
        giftCards: giftCards.length,
        eventBookings: eventBookings.length,
        loyaltyTransactions: loyaltyTransactions.length,
        consentRecords: consentRecords.length,
        contactMessages: contactMessages.length,
        reservationGuests: reservationGuests.length,
        reservationNotes: reservationNotes.length,
        orderItems: orderItems.length,
        payments: payments.length,
        giftCardTransactions: giftCardTransactions.length,
        giftCardDeliveries: giftCardDeliveries.length,
        authSessions: authSessions.length,
        reviewHelpfulVotes: reviewHelpfulVotes.length,
        newsletterSubscriptions: newsletterSubscriptions.length,
        jobApplications: jobApplications.length,
        waitlistEntries: waitlistEntries.length,
        notificationLogs: notificationLogs.length,
        enquiries: enquiries.length,
      },
      notes: [
        'Account-linked rows are matched by account id; newsletter, job-application, waitlist, consent and notification rows are matched by the account email/phone (the same matching anonymize scrubs).',
        'Guest checkouts under a different email/phone are not attributed to this account.',
        'Secrets (password/token/PIN hashes) are never exported.',
        'Export is complete (cursor-fetched); counts above are full totals.',
      ],
    };
  }

  /**
   * Anonymize/delete a customer (audit finding 3): identity scrubbed
   * everywhere it was copied — including guest rows matched by the
   * account's email/phone, notes, addresses, consent/notification PII,
   * review text and prior audit snapshots. Financial aggregates (amounts,
   * points balances) are kept without identity. Sessions revoked. Audited.
   */
  async adminAnonymize(id: string, reason: string, actorId: string) {
    const anonymousEmail = anonymizedEmail(`deleted-${id}`);
    const user = await this.prisma.user.findFirst({
      where: { id, role: 'CUSTOMER' },
    });
    // A previous run whose core transaction committed but whose audit
    // scrub was interrupted (timeout/crash) leaves deletedAt set with the
    // anonymous email. That state is resumable, not "not found": the core
    // scrub is already durable, so a retry only re-runs the batched audit
    // scrub (idempotent) and writes the final audit row. A customer
    // deleted any other way stays not-found.
    const resumed = Boolean(user?.deletedAt) && user?.email === anonymousEmail;
    if (!user || (user.deletedAt && !resumed)) throw AppError.notFound('Customer');
    if (!reason?.trim()) throw validationError('reason is required.', 'reason');
    const email = user.email.toLowerCase();
    const phones = phoneVariants(user.phone);
    // Guest flows store email/phone as typed (trimmed only), so matching
    // must be case-insensitive for email and variant-based for phone —
    // exact matching missed 'Jane.Doe@Example.com' / '(212) 555-0123'
    // rows entirely (round 13).
    const emailMatch = { equals: email, mode: 'insensitive' as const };
    const guestIdentity = {
      OR: [
        { userId: id },
        { guestEmail: emailMatch },
        ...(phones.length ? [{ guestPhone: { in: phones } }] : []),
      ],
    };
    const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ');
    const notificationMatch = {
      OR: [
        { toAddress: emailMatch },
        ...(phones.length ? [{ toAddress: { in: phones } }] : []),
      ],
    };
    // JSON payloads (outbox/idempotency/Stripe/payment meta/export
    // filters) carry copies of the identity with no FK to match on.
    // Scan BEFORE the core transaction (read-only; a failure here
    // mutates nothing and a retry starts fresh), then apply the scrub
    // inside the core transaction so it commits atomically with the
    // rest — a resumed run never needs the original email again.
    const jsonScrub = resumed
      ? null
      : await this.collectJsonScrub(email, phones, fullName);
    const scrubbedCounts: Record<string, number> = {};
    // Core scrub: every statement is a single set-based updateMany/
    // deleteMany, so one transaction stays bounded regardless of history
    // size. The audit scrub is NOT here: it is per-row (JSON redaction in
    // JS), so folding an unbounded number of rows into this transaction
    // would time it out and roll back the whole anonymize. It runs after
    // commit in short per-batch transactions (scrubAuditLogs); if it is
    // interrupted, re-running anonymize resumes it (see `resumed` above).
    // Round 56C: export files invalidated by the core transaction,
    // with the storage keys to delete once it commits.
    let invalidatedExports: Array<{
      id: string; fileUrl: string | null; format: string; status: string;
    }> = [];
    if (!resumed) await this.prisma.$transaction(async (tx) => {
      const track = (key: string, result: { count: number }) => {
        scrubbedCounts[key] = result.count;
      };
      // Round 56C: serialise against PII export generation (see
      // EXPORT_ANONYMIZE_LOCK_KEY). Taken first, before any row
      // lock, so the wait cannot deadlock against a generating
      // export. The 30s core timeout includes this wait: a
      // generation outliving it fails the anonymize with a
      // transaction timeout and the admin retries — delayed,
      // never silently half-scrubbed.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${EXPORT_ANONYMIZE_LOCK_KEY})`;
      await tx.user.update({
        where: { id },
        data: {
          email: anonymousEmail, phone: null, firstName: 'Deleted', lastName: 'Customer',
          passwordHash: '!', avatarUrl: null, status: 'DEACTIVATED',
          deletedAt: new Date(), mfaSecret: null, mfaEnabledAt: null,
          lastLoginAt: null, lastActiveAt: null, emailVerifiedAt: null,
          suspendedAt: null, failedLoginCount: 0, lockedUntil: null,
          // Round 18A: bump, never null — nulling would let a
          // pre-anonymize access token pass the pwdAt check again
          // if the row were ever un-deleted/reactivated.
          passwordChangedAt: new Date(),
        },
      });
      track('profile', await tx.customerProfile.updateMany({
        where: { userId: id },
        data: {
          allergenNotes: null, seatingPreference: null, birthday: null,
          anniversary: null, adminNotes: null, tags: [], dietaryTags: [],
          consentSms: false, consentEmail: false, lastVisitAt: null,
        },
      }));
      await tx.authSession.updateMany({
        where: { userId: id },
        data: { userAgent: null, ipAddress: null, deviceLabel: null },
      });
      await tx.authSession.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'Account anonymized' },
      });
      await tx.refreshToken.updateMany({
        where: { userId: id },
        data: { userAgent: null, ipAddress: null },
      });
      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.passwordResetToken.deleteMany({ where: { userId: id } });
      await tx.emailVerificationToken.deleteMany({ where: { userId: id } });
      track('orders', await tx.order.updateMany({
        where: guestIdentity,
        data: {
          guestName: 'Deleted Customer', guestPhone: '0000000', guestEmail: null,
          // Prisma.DbNull actually clears the JSON column (undefined was a no-op).
          deliveryAddress: Prisma.DbNull,
          driverName: null, pickupCode: null, allergyNote: null,
          customerNote: null, cancelReason: null,
        },
      }));
      track('reservations', await tx.reservation.updateMany({
        where: guestIdentity,
        data: {
          guestName: 'Deleted Customer', guestPhone: '0000000', guestEmail: null,
          occasion: null, allergyNote: null, guestNote: null, cancelReason: null,
        },
      }));
      track('orderItems', await tx.orderItem.updateMany({
        where: { order: guestIdentity },
        data: { note: null },
      }));
      track('reservationNotes', await tx.reservationNote.updateMany({
        where: { OR: [{ reservation: guestIdentity }, { authorId: id }] },
        data: { body: '[anonymized]' },
      }));
      track('reservationStatusHistory', await tx.reservationStatusHistory.updateMany({
        where: { reservation: guestIdentity },
        data: { reason: null },
      }));
      track('reservationGuests', await tx.reservationGuest.updateMany({
        where: {
          OR: [
            { userId: id }, { email: emailMatch },
            { reservation: guestIdentity },
            ...(phones.length ? [{ phone: { in: phones } }] : []),
          ],
        },
        data: { name: 'Deleted Customer', phone: null, email: null, notes: null },
      }));
      track('eventBookings', await tx.eventBooking.updateMany({
        where: guestIdentity,
        data: {
          guestName: 'Deleted Customer', guestPhone: '0000000',
          guestEmail: anonymousEmail, dietaryNote: null,
        },
      }));
      track('waitlist', await tx.waitlistEntry.updateMany({
        where: phones.length ? { guestPhone: { in: phones } } : { id: '__none__' },
        data: {
          guestName: 'Deleted Customer', guestPhone: '0000000',
          occasion: null, allergyNote: null, smsConsent: false,
        },
      }));
      await tx.waitlistEntry.updateMany({
        where: {
          ...(phones.length ? { guestPhone: { in: phones } } : { id: '__none__' }),
          status: { in: ['WAITING', 'NOTIFIED'] },
        },
        data: { status: 'LEFT', leftAt: new Date() },
      });
      track('enquiries', await tx.enquiry.updateMany({
        where: {
          OR: [
            { guestEmail: emailMatch },
            ...(phones.length ? [{ guestPhone: { in: phones } }] : []),
          ],
        },
        data: {
          guestName: 'Deleted Customer', guestEmail: anonymousEmail,
          guestPhone: null, companyName: null, occasion: null,
          dietaryNote: null, message: null, lostReason: null,
        },
      }));
      track('contactMessages', await tx.contactMessage.updateMany({
        where: {
          OR: [
            { userId: id }, { email: emailMatch },
            ...(phones.length ? [{ phone: { in: phones } }] : []),
          ],
        },
        data: {
          name: 'Deleted Customer', email: anonymousEmail, phone: null,
          subject: null, message: '[anonymized]',
        },
      }));
      track('reviews', await tx.review.updateMany({
        where: { userId: id },
        data: {
          authorName: 'Deleted Customer', title: null,
          body: '[removed at customer request]', dishTags: [], occasion: null,
          recoveryNote: null, ownerReply: null, ownerRepliedAt: null,
          guestConsentContact: false, visitedAt: null,
          reservationCode: null, isVerified: false, isPinned: false,
          status: 'HIDDEN', moderationReason: 'PRIVATE_DATA',
        },
      }));
      track('reviewHelpfulVotes', await tx.reviewHelpfulVote.deleteMany({
        where: { userId: id },
      }));
      track('giftCards', await tx.giftCard.updateMany({
        where: {
          OR: [
            { buyerUserId: id }, { buyerEmail: emailMatch },
            { recipientEmail: emailMatch },
          ],
        },
        data: {
          recipientName: null, recipientEmail: null, senderName: null,
          message: null, buyerEmail: null, occasion: null,
        },
      }));
      const giftCardMatch = {
        OR: [
          { buyerUserId: id }, { buyerEmail: emailMatch },
          { recipientEmail: emailMatch },
        ],
      };
      track('giftCardDeliveries', await tx.giftCardDelivery.updateMany({
        where: { OR: [{ giftCard: giftCardMatch }, { recipientEmail: emailMatch }] },
        data: { recipientName: null, recipientEmail: null, error: null },
      }));
      await tx.giftCardDelivery.updateMany({
        where: {
          OR: [{ giftCard: giftCardMatch }, { recipientEmail: emailMatch }],
          status: { in: ['PENDING', 'SCHEDULED'] },
        },
        data: { status: 'FAILED', error: 'Recipient anonymized' },
      });
      track('giftCardTransactions', await tx.giftCardTransaction.updateMany({
        where: { giftCard: giftCardMatch },
        data: { note: null },
      }));
      track('loyaltyTransactions', await tx.loyaltyTransaction.updateMany({
        where: { account: { userId: id } },
        data: { reason: null },
      }));
      track('paymentAttempts', await tx.paymentAttempt.updateMany({
        where: {
          payment: {
            OR: [
              { order: { userId: id } }, { reservation: { userId: id } },
              { eventBooking: { userId: id } },
              { giftCard: { buyerUserId: id } },
            ],
          },
        },
        data: { failureMessage: null },
      }));
      track('refunds', await tx.refund.updateMany({
        where: {
          payment: {
            OR: [
              { order: { userId: id } }, { reservation: { userId: id } },
              { eventBooking: { userId: id } },
              { giftCard: { buyerUserId: id } },
            ],
          },
        },
        data: { reason: null },
      }));
      track('newsletter', await tx.newsletterSubscriber.updateMany({
        where: { email: emailMatch },
        data: {
          email: anonymousEmail, name: null, unsubscribedAt: new Date(),
          source: 'anonymized',
        },
      }));
      const applicationMatch = {
        OR: [
          { email: emailMatch },
          ...(phones.length ? [{ phone: { in: phones } }] : []),
        ],
      };
      // Resume PDFs outlive the application row unless the asset is
      // marked deleted here; the careers retention job then deletes the
      // file + asset row (round 13). Capture asset ids before scrubbing
      // resumeUrl away.
      const applications = await tx.jobApplication.findMany({
        where: applicationMatch, select: { resumeUrl: true },
      });
      const resumeAssetIds = applications
        .map((a) => a.resumeUrl)
        .filter((u): u is string => Boolean(u?.startsWith('asset:')))
        .map((u) => u.slice('asset:'.length));
      track('jobApplications', await tx.jobApplication.updateMany({
        where: applicationMatch,
        data: {
          fullName: 'Deleted Applicant', email: anonymousEmail,
          phone: '0000000', resumeUrl: null, experienceText: null,
          coverNote: null, consent: false, availability: [],
          yearsExperience: null, workAuthorised: null,
        },
      }));
      // Round 48C: scrub every matched asset (already soft-deleted
      // rows included — their fileName/altText can still hold PII),
      // but stamp deletedAt only where it is still null. Restamping
      // an already-deleted row restarted its purge grace: the media
      // sweep (round 47B, resume assets included as a backstop)
      // waits 24h from deletedAt before removing file + row. Two
      // updates per set: scrub-all, then
      // stamp-the-still-live; the tracked count stays the number of
      // assets scrubbed.
      if (resumeAssetIds.length > 0) {
        const scrubbedResumeAssets = await tx.uploadAsset.updateMany({
          where: { id: { in: resumeAssetIds }, credit: 'private:resume' },
          data: { fileName: 'resume.pdf', altText: null },
        });
        await tx.uploadAsset.updateMany({
          where: {
            id: { in: resumeAssetIds }, credit: 'private:resume',
            deletedAt: null,
          },
          data: { deletedAt: new Date() },
        });
        track('resumeAssets', scrubbedResumeAssets);
      }
      const scrubbedUploadedAssets = await tx.uploadAsset.updateMany({
        where: { uploadedById: id },
        data: { fileName: '[anonymized]', altText: null },
      });
      await tx.uploadAsset.updateMany({
        where: { uploadedById: id, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      track('uploadedAssets', scrubbedUploadedAssets);
      // Pending staff invites addressed to this email stay redeemable
      // (token hash) unless deleted with the identity.
      track('invitations', await tx.invitation.deleteMany({
        where: { email: emailMatch },
      }));
      track('staffInvites', await tx.staffInvite.deleteMany({
        where: { email: emailMatch },
      }));
      track('consentRecords', await tx.consentRecord.updateMany({
        where: {
          OR: [
            { userId: id }, { email: emailMatch },
            ...(phones.length ? [{ phone: { in: phones } }] : []),
          ],
        },
        data: {
          email: null, phone: null, ipAddress: null, userAgent: null,
          granted: false, withdrawnAt: new Date(),
        },
      }));
      // Queued mail/SMS must be cancelled, not delivered to the
      // placeholder address by the quiet-hours flush. Round 39C:
      // claim-aware — a QUEUED row under a flush/admin-retry claim
      // (claim token in `error`, round 37C lease) is being sent right
      // now by a worker holding the original address/body in memory.
      // Cancelling it here would fence that worker's completion CAS
      // (QUEUED + token) and record SKIPPED for a message that may
      // actually have been delivered, losing providerRef/sentAt.
      // Claimed rows are left for settleInFlightScrub, which scrubs
      // them once settled (or fences them if they never settle).
      // A row claimed after this statement is protected the same
      // way: the claim CAS rewrites `error`, so it no longer matches
      // the unclaimed predicate below — and if the claim lands
      // first, this update no longer matches the row.
      const queuedScrubbed = await tx.notificationLog.updateMany({
        where: {
          AND: [
            notificationMatch,
            { status: 'QUEUED' as const },
            {
              OR: [
                { error: null },
                {
                  AND: [
                    { error: { not: { startsWith: 'claimed:' } } },
                    { error: { not: { startsWith: 'retry-claimed:' } } },
                  ],
                },
              ],
            },
          ],
        },
        data: {
          status: 'SKIPPED_NO_CONSENT', toAddress: anonymousEmail,
          subject: null, body: '[anonymized]', error: 'Recipient anonymized',
        },
      });
      // Settled rows scrub in place. FAILED stays FAILED (error
      // cleared): an admin retry that claimed it first moved it to
      // QUEUED + token, so it is excluded here and handled by the
      // settle sweep; one that claims after this scrub re-sends the
      // copy it already holds in memory (unavoidable, see
      // settleInFlightScrub) but its completion cannot reintroduce
      // the address/body.
      const settledScrubbed = await tx.notificationLog.updateMany({
        where: {
          ...notificationMatch,
          status: { in: ['SENT', 'FAILED', 'STUBBED', 'SKIPPED_NO_CONSENT'] },
        },
        data: {
          toAddress: anonymousEmail, subject: null, body: '[anonymized]',
          error: null,
        },
      });
      scrubbedCounts.notificationLogs =
        queuedScrubbed.count + settledScrubbed.count;
      // JSON payload scrub collected pre-transaction (see above).
      if (jsonScrub) {
        // Round 39C: claim-aware. The collected ids are re-checked
        // against their CURRENT status inside this transaction —
        // between the collect scan and here an event may have been
        // claimed (PENDING -> PROCESSING, handler now holds the
        // payload in memory) or even delivered (SENT). The previous
        // unconditional update dead-lettered PROCESSING events,
        // fencing the handler's completion/failure CAS
        // (id + PROCESSING + claim stamp): a delivered event was
        // recorded DEAD_LETTER with attempts/processedAt lost, and
        // an event delivered after the scan was flipped SENT ->
        // DEAD_LETTER. PROCESSING events are not touched here at
        // all; settleInFlightScrub scrubs their payload without
        // disturbing the claim once the core commits.
        const cancellableIds = jsonScrub.outbox
          .filter((r) => r.status !== 'SENT' && r.status !== 'PROCESSING')
          .map((r) => r.id);
        const sentIds = jsonScrub.outbox
          .filter((r) => r.status === 'SENT')
          .map((r) => r.id);
        let outboxScrubbed = 0;
        if (cancellableIds.length > 0) {
          const cancelled = await tx.outboxEvent.updateMany({
            where: {
              id: { in: cancellableIds },
              status: { in: ['PENDING', 'FAILED', 'DEAD_LETTER'] },
            },
            data: {
              payload: { anonymized: true }, status: 'DEAD_LETTER',
              lastError: 'Recipient anonymized',
            },
          });
          outboxScrubbed += cancelled.count;
        }
        if (sentIds.length > 0) {
          const sent = await tx.outboxEvent.updateMany({
            where: { id: { in: sentIds }, status: 'SENT' },
            data: { payload: { anonymized: true }, lastError: null },
          });
          outboxScrubbed += sent.count;
        }
        if (jsonScrub.outbox.length > 0) {
          scrubbedCounts.outboxEvents = outboxScrubbed;
        }
        if (jsonScrub.idempotencyIds.length > 0) {
          track('idempotencyRecords', await tx.idempotencyRecord.deleteMany({
            where: { id: { in: jsonScrub.idempotencyIds } },
          }));
        }
        for (const row of jsonScrub.stripeEvents) {
          await tx.stripeEvent.update({
            where: { id: row.id },
            data: { payload: row.payload as Prisma.InputJsonValue },
          });
        }
        if (jsonScrub.stripeEvents.length > 0) {
          scrubbedCounts.stripeEvents = jsonScrub.stripeEvents.length;
        }
        for (const row of jsonScrub.payments) {
          await tx.payment.update({
            where: { id: row.id },
            data: { providerMeta: row.providerMeta as Prisma.InputJsonValue },
          });
        }
        if (jsonScrub.payments.length > 0) {
          scrubbedCounts.paymentMeta = jsonScrub.payments.length;
        }
        for (const rowId of jsonScrub.exportJobIds) {
          await tx.exportJob.update({
            where: { id: rowId }, data: { filters: {} },
          });
        }
        if (jsonScrub.exportJobIds.length > 0) {
          scrubbedCounts.exportJobs = jsonScrub.exportJobIds.length;
        }
      }
      // Round 56C: export FILES. The scrub above only cleared
      // identity-mentioning filters; a COMPLETED export file
      // holding this person's rows stayed downloadable for its
      // full 7-day life, and a RUNNING export that had read
      // pre-scrub rows finalized a fresh downloadable file after
      // anonymize. An ExportJob carries no subject linkage, so
      // which files contain this person is unknowable without
      // reading them (PDF text is transliterated/truncated — a
      // content search can miss), therefore every not-yet-purged
      // PII-bearing export is invalidated fail-closed: status
      // EXPIRED + expiry now, fileUrl KEPT so the purge job (and
      // the post-commit delete below) can remove the file.
      // Exports are regenerable in seconds; a selective fix
      // needs a subject manifest schema (owner decision).
      // PENDING/RUNNING rows are included even with no file yet:
      // the finalize CAS (exports.service) then refuses to
      // resurrect them. FAILED/EXPIRED rows only when a file
      // pointer remains (otherwise nothing to purge and the
      // failure diagnostics stay readable). Payments exports
      // carry no identity columns and are untouched.
      const exportInvalidationWhere: Prisma.ExportJobWhereInput = {
        type: { in: [...PII_EXPORT_TYPES] },
        OR: [
          { status: { in: ['PENDING', 'RUNNING', 'COMPLETED'] } },
          { fileUrl: { not: null } },
        ],
      };
      invalidatedExports = await tx.exportJob.findMany({
        where: exportInvalidationWhere,
        select: { id: true, fileUrl: true, format: true, status: true },
      });
      const invalidated = await tx.exportJob.updateMany({
        where: exportInvalidationWhere,
        data: { status: 'EXPIRED', expiresAt: new Date() },
      });
      if (invalidated.count > 0) {
        scrubbedCounts.exportFilesInvalidated = invalidated.count;
      }
    }, { timeout: 30_000 });
    // Round 56C: delete the invalidated files now that the core
    // scrub is durable, instead of leaving PII on disk until the
    // purge tick. Best-effort per file: a failure keeps fileUrl +
    // past expiry, so exports.purge-expired retries exactly those
    // rows; downloads are already blocked by the EXPIRED status.
    // RUNNING/PENDING rows have no fileUrl yet, but generation
    // writes a deterministic key — deleting it removes the file
    // of a generation that stored bytes and then crashed before
    // finalize (its finalize CAS / rollback delete covers the
    // live-process paths). Without storage wired (unit
    // constructions) this step is skipped and the purge job owns
    // deletion, as before.
    if (!resumed && this.storage && invalidatedExports.length > 0) {
      let deleteFailures = 0;
      for (const job of invalidatedExports) {
        const key =
          job.fileUrl ??
          (job.status === 'PENDING' || job.status === 'RUNNING'
            ? `exports/${job.id}.${job.format === 'PDF' ? 'pdf' : 'csv'}`
            : null);
        if (!key) continue;
        try {
          await this.storage.delete(key);
          if (job.fileUrl) {
            await this.prisma.exportJob.updateMany({
              where: { id: job.id, fileUrl: job.fileUrl },
              data: { fileUrl: null },
            });
          }
        } catch (err) {
          deleteFailures += 1;
          this.logger.error({
            event: 'customers.anonymize_export_file_delete_failed',
            exportJobId: job.id,
            storageKey: key,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (deleteFailures > 0) {
        scrubbedCounts.exportFileDeleteFailures = deleteFailures;
      }
    }
    // Round 39C: scrub whatever was in flight during the core
    // transaction (claimed outbox events / claimed QUEUED
    // notifications the core deliberately did not fence), waiting
    // briefly for it to settle. Skipped on a resumed run: the
    // original identity is gone, so identity-matched rows can no
    // longer be found (same limitation as audit identity-mention
    // rows below).
    if (!resumed && jsonScrub) {
      await this.settleInFlightScrub({
        outboxIds: jsonScrub.outbox.map((r) => r.id),
        notificationMatch,
        anonymousEmail,
        scrubbedCounts,
      });
    }
    scrubbedCounts.auditLogs = await this.scrubAuditLogs(id, email, phones, fullName);
    // Written last, after the scrub, so this row is not itself scrubbed
    // and its counts are the final totals. It must not reintroduce PII:
    // the free-text `reason` is required from the admin but deliberately
    // NOT stored (it can contain the customer's name/phone/email, and
    // redactAuditValue only masks structured email/phone/sensitive keys,
    // not prose). Only counts and the resumed flag are recorded.
    await writeAudit(this.prisma, {
      actorId, action: 'customer.anonymize', entityType: 'User', entityId: id,
      after: { scrubbedCounts, ...(resumed ? { resumed: true } : {}) },
    });
    return { id, anonymized: true, resumed, scrubbedCounts };
  }

  /**
   * Does a JSON payload mention this identity? Email (case-insensitive),
   * phone (digit-sequence, so any formatting matches) or full name.
   * Used for payloads with no FK to the customer (outbox, idempotency
   * responses, Stripe events, payment meta, export filters, audit
   * snapshots about their aggregates).
   */
  private identityMatcher(email: string, phones: string[], fullName: string) {
    const digitForms = phones.map((p) => p.replace(/\D/g, ''));
    const national = digitForms.find((d) => d.length === 10)
      ?? digitForms
        .filter((d) => d.length === 11 && d.startsWith('1'))
        .map((d) => d.slice(1))[0]
      ?? digitForms.find((d) => d.length >= 7);
    const name = fullName.trim().toLowerCase();
    return (value: unknown): boolean => {
      if (value === null || value === undefined) return false;
      const text = JSON.stringify(value).toLowerCase();
      if (email && text.includes(email)) return true;
      if (name.length >= 5 && text.includes(name)) return true;
      if (national && text.replace(/\D/g, '').includes(national)) return true;
      return false;
    };
  }

  /** Cursor-scan a table's JSON column for identity matches (round 13). */
  private async scanJson<T extends { id: string }>(
    page: (cursor: string | null, take: number) => Promise<T[]>,
    matches: (row: T) => boolean,
  ): Promise<T[]> {
    const found: T[] = [];
    let cursor: string | null = null;
    for (;;) {
      const rows = await page(cursor, AUDIT_SCRUB_BATCH_SIZE);
      found.push(...rows.filter(matches));
      if (rows.length < AUDIT_SCRUB_BATCH_SIZE) return found;
      cursor = rows[rows.length - 1]!.id;
    }
  }

  /**
   * Collect JSON-payload rows mentioning the customer, read-only, before
   * the core anonymize transaction applies the scrub atomically.
   * Unclaimed pending outbox events are cancelled (dead-lettered) so a
   * queued confirmation/welcome mail is never sent after anonymize;
   * sent payloads are scrubbed in place; claimed (PROCESSING) events
   * are scrubbed claim-preservingly by settleInFlightScrub (round
   * 39C). Idempotency responses are deleted
   * (they replay the original guest PII). Stripe/payment payloads are
   * redacted, keeping amounts/ids for financial records.
   */
  private async collectJsonScrub(email: string, phones: string[], fullName: string) {
    const matches = this.identityMatcher(email, phones, fullName);
    const cursorArgs = (cursor: string | null, take: number) => ({
      orderBy: { id: 'asc' as const },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const [outbox, idempotency, stripe, payments, exportJobs] = await Promise.all([
      this.scanJson(
        (c, t) => this.prisma.outboxEvent.findMany({
          ...cursorArgs(c, t),
          select: { id: true, status: true, payload: true, updatedAt: true },
        }),
        (row) => matches(row.payload),
      ),
      this.scanJson(
        (c, t) => this.prisma.idempotencyRecord.findMany({
          ...cursorArgs(c, t),
          select: { id: true, responseBody: true },
        }),
        (row) => matches(row.responseBody),
      ),
      this.scanJson(
        (c, t) => this.prisma.stripeEvent.findMany({
          ...cursorArgs(c, t),
          select: { id: true, payload: true },
        }),
        (row) => matches(row.payload),
      ),
      this.scanJson(
        (c, t) => this.prisma.payment.findMany({
          ...cursorArgs(c, t),
          select: { id: true, providerMeta: true },
        }),
        (row) => matches(row.providerMeta),
      ),
      this.scanJson(
        (c, t) => this.prisma.exportJob.findMany({
          ...cursorArgs(c, t),
          select: { id: true, filters: true },
        }),
        (row) => matches(row.filters),
      ),
    ]);
    return {
      // Status here is the collect-time snapshot only; the core
      // transaction and the settle sweep re-check current status
      // conditionally (round 39C), so a claim/delivery landing
      // between this scan and the scrub is never fenced.
      outbox: outbox.map((r) => ({
        id: r.id, status: r.status, updatedAt: r.updatedAt,
      })),
      idempotencyIds: idempotency.map((r) => r.id),
      stripeEvents: stripe.map((r) => ({
        id: r.id, payload: redactAuditValue(r.payload),
      })),
      payments: payments.map((r) => ({
        id: r.id, providerMeta: redactAuditValue(r.providerMeta),
      })),
      exportJobIds: exportJobs.map((r) => r.id),
    };
  }

  /**
   * Round 39C: scrub work that was in flight while the core anonymize
   * transaction ran, without fencing its claim.
   *
   * Semantics, honestly bounded: a worker that already claimed an
   * outbox event or a QUEUED notification holds the original payload
   * (recipient, body) in memory. Nothing anonymize does to the row
   * can recall a send that worker is about to make or has just made —
   * that one in-flight send may still go out with the pre-anonymize
   * identity. What IS achievable, and what this guarantees:
   *  - no NEW send after anonymize completes: unclaimed queued work
   *    was cancelled in the core transaction; a claimed outbox
   *    event's stored payload is scrubbed here, so a handler failure
   *    re-queues an anonymized payload (retry delivers no identity)
   *    and a stale-claim reclaim likewise; a claimed notification
   *    that never settles is fenced (below) before its claim lease
   *    could be reclaimed and re-sent;
   *  - no corrupted claim state: PROCESSING outbox payloads are
   *    scrubbed with the claim stamp (`updatedAt`) preserved, so the
   *    handler's completion/failure CAS still matches and SENT /
   *    retry / DEAD_LETTER bookkeeping stays truthful; claimed
   *    notifications are scrubbed only after they settle, so their
   *    SENT/FAILED bookkeeping (providerRef, sentAt) survives.
   *
   * The sweep polls for up to settleBudgetMs: handlers also create
   * fresh notification logs (direct send() logs after sending), so
   * identity-matched logs are re-scrubbed each pass until nothing is
   * in flight. Per-item isolation: one row failing to scrub does not
   * abort the sweep; it is retried next pass and counted in
   * scrubSweepFailures if it never lands.
   *
   * Budget exhausted with work still in flight:
   *  - outbox PROCESSING: left alone (payload already scrubbed, claim
   *    intact), counted as outboxInFlight. Residual: that handler
   *    may still create a PII notification log after the sweep ends.
   *  - claimed QUEUED notification: fenced — SKIPPED + scrubbed
   *    conditionally on its claim token, counted as
   *    notificationLogsFencedInFlight. Leaving it would let a later
   *    flush reclaim the stale lease and send to the original
   *    address after anonymize; fencing only risks the worker's
   *    completion bookkeeping, and only for a send that outlived
   *    the whole settle budget.
   */
  private async settleInFlightScrub(args: {
    outboxIds: string[];
    notificationMatch: {
      OR: Array<Record<string, unknown>>;
    };
    anonymousEmail: string;
    scrubbedCounts: Record<string, number>;
  }): Promise<void> {
    const { outboxIds, notificationMatch, anonymousEmail, scrubbedCounts } = args;
    const deadline = Date.now() + this.settleBudgetMs;
    let failures = 0;
    // A row scrubbed as PROCESSING then cancelled after a handler
    // failure is one scrubbed row, not two.
    const countedOutboxIds = new Set<string>();
    for (;;) {
      const pass = await this.settleSweepPass(
        outboxIds, notificationMatch, anonymousEmail, scrubbedCounts,
        countedOutboxIds,
      );
      failures = pass.failures;
      if (pass.processingOutbox === 0 && pass.claimedNotifications.length === 0) {
        break;
      }
      if (Date.now() >= deadline) {
        if (pass.processingOutbox > 0) {
          scrubbedCounts.outboxInFlight = pass.processingOutbox;
        }
        let fenced = 0;
        for (const row of pass.claimedNotifications) {
          try {
            const done = await this.prisma.notificationLog.updateMany({
              where: { id: row.id, status: 'QUEUED', error: row.error },
              data: {
                status: 'SKIPPED_NO_CONSENT', toAddress: anonymousEmail,
                subject: null, body: '[anonymized]',
                error: 'Recipient anonymized',
              },
            });
            fenced += done.count;
            scrubbedCounts.notificationLogs =
              (scrubbedCounts.notificationLogs ?? 0) + done.count;
          } catch {
            failures += 1;
          }
        }
        if (fenced > 0) scrubbedCounts.notificationLogsFencedInFlight = fenced;
        break;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, Math.min(this.settlePollMs, deadline - Date.now()));
      });
    }
    if (failures > 0) scrubbedCounts.scrubSweepFailures = failures;
  }

  /** One settle-sweep pass; see settleInFlightScrub. */
  private async settleSweepPass(
    outboxIds: string[],
    notificationMatch: { OR: Array<Record<string, unknown>> },
    anonymousEmail: string,
    scrubbedCounts: Record<string, number>,
    countedOutboxIds: Set<string>,
  ): Promise<{
    processingOutbox: number;
    claimedNotifications: Array<{ id: string; error: string }>;
    failures: number;
  }> {
    let failures = 0;
    let processingOutbox = 0;
    if (outboxIds.length > 0) {
      const rows = await this.prisma.outboxEvent.findMany({
        where: { id: { in: outboxIds } },
        select: { id: true, status: true, payload: true, updatedAt: true },
      });
      for (const row of rows) {
        if (row.status === 'PROCESSING') processingOutbox += 1;
        const payload = row.payload as { anonymized?: unknown } | null;
        // Already-scrubbed terminal/claimed rows need nothing, but a
        // re-queued PENDING/FAILED row is cancelled even with an
        // anonymized payload — otherwise the retry still fires the
        // handler (and burns attempts) for a deleted customer.
        if (
          payload && payload.anonymized === true
          && row.status !== 'PENDING' && row.status !== 'FAILED'
        ) {
          continue;
        }
        try {
          let done: { count: number };
          if (row.status === 'PROCESSING') {
            // Claim-preserving payload scrub: conditional on the
            // claim stamp and writing it back unchanged, so the
            // handler's completion/failure CAS still matches. A
            // stamp change means the event was reclaimed or settled
            // since this read; the next pass handles its new state.
            done = await this.prisma.outboxEvent.updateMany({
              where: {
                id: row.id, status: 'PROCESSING', updatedAt: row.updatedAt,
              },
              data: {
                payload: { anonymized: true }, updatedAt: row.updatedAt,
              },
            });
          } else if (row.status === 'PENDING' || row.status === 'FAILED') {
            // Handler failed and re-queued a retry (or an admin
            // re-queued a dead letter) with the original payload:
            // cancel it before the retry can send.
            done = await this.prisma.outboxEvent.updateMany({
              where: { id: row.id, status: { in: ['PENDING', 'FAILED'] } },
              data: {
                payload: { anonymized: true }, status: 'DEAD_LETTER',
                lastError: 'Recipient anonymized',
              },
            });
          } else {
            // SENT / DEAD_LETTER: terminal, scrub payload in place.
            done = await this.prisma.outboxEvent.updateMany({
              where: { id: row.id, status: row.status },
              data: {
                payload: { anonymized: true },
                lastError: row.status === 'SENT'
                  ? null
                  : 'Recipient anonymized',
              },
            });
          }
          if (done.count > 0 && !countedOutboxIds.has(row.id)) {
            countedOutboxIds.add(row.id);
            scrubbedCounts.outboxEvents =
              (scrubbedCounts.outboxEvents ?? 0) + done.count;
          }
        } catch {
          failures += 1;
        }
      }
    }
    const claimedNotifications: Array<{ id: string; error: string }> = [];
    // Identity-matched logs still holding the original address:
    // claimed QUEUED rows the core skipped, plus any log an
    // in-flight handler created after the core committed. Scrubbed
    // rows stop matching (address rewritten), so this stays small.
    const logs = await this.prisma.notificationLog.findMany({
      where: notificationMatch as Prisma.NotificationLogWhereInput,
      select: { id: true, status: true, error: true },
      take: 1000,
    });
    for (const row of logs) {
      const claimedAtMs = row.status === 'QUEUED'
        ? parseClaimedAtMs(row.error)
        : null;
      if (
        claimedAtMs !== null
        && Date.now() - claimedAtMs < FLUSH_CLAIM_LEASE_MS
      ) {
        claimedNotifications.push({ id: row.id, error: row.error! });
        continue;
      }
      try {
        // Conditional on the exact state read: a claim landing
        // between read and update rewrites status/error and this
        // matches nothing (next pass sees the claimed row).
        const done = row.status === 'QUEUED'
          ? await this.prisma.notificationLog.updateMany({
              where: { id: row.id, status: 'QUEUED', error: row.error },
              data: {
                status: 'SKIPPED_NO_CONSENT', toAddress: anonymousEmail,
                subject: null, body: '[anonymized]',
                error: 'Recipient anonymized',
              },
            })
          : await this.prisma.notificationLog.updateMany({
              where: { id: row.id, status: row.status },
              data: {
                toAddress: anonymousEmail, subject: null,
                body: '[anonymized]', error: null,
              },
            });
        scrubbedCounts.notificationLogs =
          (scrubbedCounts.notificationLogs ?? 0) + done.count;
      } catch {
        failures += 1;
      }
    }
    return { processingOutbox, claimedNotifications, failures };
  }

  /**
   * Redact ALL prior audit snapshots about/by this customer, in cursor
   * batches of AUDIT_SCRUB_BATCH_SIZE, each batch in its own short
   * transaction. Round 13: the scan covers every audit row, not only
   * entityId/actorId = customer — snapshots about their order or
   * reservation (entityId = aggregate, actor = staff) embedded guest
   * name/email/phone and survived anonymize. A row is redacted when it
   * is about/by the customer or its snapshot mentions their identity.
   * No row cap: the loop ends only on a short/empty page. Idempotent —
   * redactAuditValue on an already-redacted value is a no-op and
   * ipAddress is already null — so a retry after an interruption
   * re-walks from the start and completes the remainder (on a resumed
   * run the original email is gone, so matching falls back to
   * entity/actor, which covers rows the first run had not reached
   * only if they are about/by the customer; identity-mention rows are
   * redacted on the first pass). Returns rows redacted.
   */
  private async scrubAuditLogs(
    customerId: string, email: string, phones: string[], fullName: string,
  ): Promise<number> {
    const matches = this.identityMatcher(email, phones, fullName);
    let cursor: string | undefined;
    let total = 0;
    for (;;) {
      const batch = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.auditLog.findMany({
          orderBy: { id: 'asc' },
          take: AUDIT_SCRUB_BATCH_SIZE,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: {
            id: true, entityId: true, actorId: true,
            before: true, after: true,
          },
        });
        let redacted = 0;
        for (const row of rows) {
          const aboutCustomer =
            row.entityId === customerId || row.actorId === customerId;
          if (!aboutCustomer && !matches(row.before) && !matches(row.after)) {
            continue;
          }
          redacted += 1;
          await tx.auditLog.update({
            where: { id: row.id },
            data: {
              before: (row.before === null
                ? null
                : redactAuditValue(row.before)) as Prisma.InputJsonValue,
              after: (row.after === null
                ? null
                : redactAuditValue(row.after)) as Prisma.InputJsonValue,
              ipAddress: null,
            },
          });
        }
        return { rows, redacted };
      }, { timeout: 30_000 });
      total += batch.redacted;
      if (batch.rows.length < AUDIT_SCRUB_BATCH_SIZE) return total;
      cursor = batch.rows[batch.rows.length - 1]!.id;
    }
  }
}
