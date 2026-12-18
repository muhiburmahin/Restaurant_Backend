/**
 * Round-13 data-retention/privacy review. Failing-first coverage for:
 * anonymize completeness across ALL models (child rows, free text, JSON
 * payloads, case/formatting variants), export completeness, audit/log
 * PII redaction, consent synchronisation, newsletter unsubscribe, and
 * resume retention. Mocked Prisma — no DB.
 */
import type { PrismaService } from '../../database/prisma.service';
import { redact, redactString } from '../../common/logging/json-logger';
import { phoneVariants, redactAuditValue } from './shared.util';
import { CustomersService } from '../customers/customers.service';
import { PublicContentInbox } from '../public-content/public-content-inbox';
import { makeNewsletterToken } from '../public-content/public-content-helpers';
import { CareersService } from '../careers/careers.service';
import type { StorageService } from '../../integrations/storage/storage.service';
import type { JobsService } from '../../common/jobs/jobs.service';

const EMAIL = 'jane.doe@example.com';
const PHONE = '+12125550123';

/**
 * Loose shape of the Prisma argument bags the services pass to delegates.
 * The recording mocks capture them verbatim; assertions narrow the fields
 * they check (presence via the helpers below, `where.id.in` via `idIn`).
 */
type DelegateValue =
  | string
  | number
  | boolean
  | null
  | Date
  | DelegateValue[]
  | { [key: string]: DelegateValue };

interface DelegateArgs {
  where?: {
    [key: string]: DelegateValue | undefined;
    id?: string | { in: string[] };
    status?: string;
    OR?: Array<Record<string, string>>;
  };
  data?: {
    [key: string]: DelegateValue | undefined;
    status?: string;
    fileName?: string;
    deletedAt?: Date;
    unsubscribedAt?: Date;
    filters?: Record<string, DelegateValue>;
  };
  select?: Record<string, boolean | { [key: string]: DelegateValue }>;
}

type DelegateMethod = (args: DelegateArgs) => Promise<unknown>;

/** Partial delegate: hand-written mocks only implement touched methods. */
interface MockDelegate {
  updateMany?: DelegateMethod;
  deleteMany?: DelegateMethod;
  update?: DelegateMethod;
  delete?: DelegateMethod;
  create?: DelegateMethod;
  findMany?: DelegateMethod;
  findFirst?: DelegateMethod;
  findUnique?: DelegateMethod;
  findUniqueOrThrow?: DelegateMethod;
  count?: DelegateMethod;
  upsert?: DelegateMethod;
}

type TransactionFn = (
  cb: (tx: MockPrisma) => Promise<unknown>,
) => Promise<unknown>;

type MockPrisma = Record<
  string,
  MockDelegate | TransactionFn | jest.Mock<Promise<number>, unknown[]>
>;

/** Narrow a model entry of a mock Prisma to its delegate (not $transaction). */
function delegate(prisma: MockPrisma, model: string): MockDelegate {
  const entry = prisma[model];
  if (!entry || typeof entry === 'function') {
    throw new Error(`mock prisma has no delegate for ${model}`);
  }
  return entry;
}

type Calls = Record<string, Array<{ method: string; args: DelegateArgs }>>;

type MockRow = Record<string, unknown>;

function recordingDelegate(
  calls: Calls,
  model: string,
  findManyRows: MockRow[] = [],
): Required<MockDelegate> {
  const rec = (method: string, impl: DelegateMethod) =>
    jest.fn(async (args: DelegateArgs) => {
      (calls[model] ??= []).push({ method, args });
      return impl(args);
    });
  return {
    updateMany: rec('updateMany', async () => ({ count: 1 })),
    deleteMany: rec('deleteMany', async () => ({ count: 1 })),
    update: rec('update', async (a) => ({ id: a.where?.id, ...a.data })),
    delete: rec('delete', async (a) => ({ id: a.where?.id })),
    create: rec('create', async (a) => ({ id: 'new-1', ...a.data })),
    findMany: rec('findMany', async () => findManyRows),
    findFirst: rec('findFirst', async () => null),
    findUnique: rec('findUnique', async () => null),
    findUniqueOrThrow: rec('findUniqueOrThrow', async () => null),
    count: rec('count', async () => 0),
    upsert: rec('upsert', async () => ({})),
  };
}

function callsFor(calls: Calls, model: string, method: string): DelegateArgs[] {
  return (calls[model] ?? []).filter((c) => c.method === method).map((c) => c.args);
}

/** First captured call; throws (failing the test) when the service never made it. */
function firstCall(calls: Calls, model: string, method: string): DelegateArgs {
  const call = callsFor(calls, model, method)[0];
  if (!call) throw new Error(`expected a ${model}.${method} call, got none`);
  return call;
}

function whereOf(args: DelegateArgs | undefined): NonNullable<DelegateArgs['where']> {
  if (!args?.where) throw new Error('expected call args to carry a where clause');
  return args.where;
}

function dataOf(args: DelegateArgs | undefined): NonNullable<DelegateArgs['data']> {
  if (!args?.data) throw new Error('expected call args to carry a data payload');
  return args.data;
}

function firstWhere(calls: Calls, model: string, method: string) {
  return whereOf(firstCall(calls, model, method));
}

function firstData(calls: Calls, model: string, method: string) {
  return dataOf(firstCall(calls, model, method));
}

function firstSelect(
  calls: Calls,
  model: string,
  method: string,
): NonNullable<DelegateArgs['select']> {
  const select = firstCall(calls, model, method).select;
  if (!select) throw new Error(`expected ${model}.${method} to carry a select`);
  return select;
}

/** `where.id.in` list of a bulk call; throws when the call used another shape. */
function idIn(args: DelegateArgs): string[] {
  const id = args.where?.id;
  if (!id || typeof id === 'string') {
    throw new Error('expected call args to carry where.id.in');
  }
  return id.in;
}

describe('audit + log PII redaction (round 13)', () => {
  it('redactAuditValue removes names, addresses, free text and full email/phone', () => {
    const out = redactAuditValue({
      guestName: 'Jane Doe',
      firstName: 'Jane',
      recipientName: 'Jane Doe',
      senderName: 'Jane Doe',
      authorName: 'Jane Doe',
      email: EMAIL,
      guestPhone: PHONE,
      deliveryAddress: { line1: '1 Main St', city: 'NYC', postalCode: '10001' },
      allergyNote: 'peanut allergy',
      guestNote: 'window seat, birthday',
      message: 'call me',
      body: 'review text',
      subject: 'hi',
      fileName: 'Jane-Doe-CV.pdf',
      birthday: '1990-01-01',
      ipAddress: '203.0.113.7',
      userAgent: 'Mozilla',
      status: 'CONFIRMED',
      totalCents: 4200,
    }) as Record<string, unknown>;
    const json = JSON.stringify(out);
    for (const leak of ['Jane', 'jane.doe', 'example.com', '5550123', 'Main St',
      '10001', 'peanut', 'window seat', 'call me', 'review text',
      'Jane-Doe-CV', '1990-01-01', '203.0.113.7', 'Mozilla']) {
      expect(json).not.toContain(leak);
    }
    expect(out.status).toBe('CONFIRMED');
    expect(out.totalCents).toBe(4200);
  });

  it('redactAuditValue masks email/phone embedded in prose values', () => {
    const out = redactAuditValue({
      reason: `customer ${EMAIL} called from (212) 555-0123`,
    }) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toContain('jane.doe');
    expect(JSON.stringify(out)).not.toContain('555-0123');
  });

  it('log redact covers person-name variants and personal fields', () => {
    const out = redact({
      senderName: 'Jane Doe', driverName: 'Jane Doe', customerName: 'Jane Doe',
      authorName: 'Jane Doe', birthday: '1990-01-01', anniversary: '2015-06-01',
      allergyNote: 'peanut', dietaryNote: 'vegan', occasion: 'birthday',
      subject: 'hi Jane', body: 'dear Jane', ipAddress: '203.0.113.7',
      userAgent: 'Mozilla', fileName: 'Jane-Doe-CV.pdf',
      templateName: 'newsletter.welcome', statusCode: 200,
    }) as Record<string, unknown>;
    const json = JSON.stringify(out);
    for (const leak of ['Jane', '1990', '2015', 'peanut', 'vegan',
      '203.0.113.7', 'Mozilla', 'Jane-Doe-CV', '"occasion":"birthday"']) {
      expect(json).not.toContain(leak);
    }
    expect(out.templateName).toBe('newsletter.welcome');
    expect(out.statusCode).toBe(200);
  });

  it('redactString masks bare digit phone numbers', () => {
    expect(redactString('call 2125550123 now')).not.toContain('2125550123');
    expect(redactString('call 12125550123 now')).not.toContain('12125550123');
  });

  it('phoneVariants includes formatted spellings stored by guest flows', () => {
    const variants = phoneVariants(PHONE);
    expect(variants).toContain('(212) 555-0123');
    expect(variants).toContain('212-555-0123');
    expect(variants).toContain('212.555.0123');
    expect(variants).toContain('212 555 0123');
    expect(variants).toContain('+1 212-555-0123');
  });
});

describe('anonymize completeness across models (round 13)', () => {
  function makeService() {
    const calls: Calls = {};
    const auditRow = {
      id: 'audit-1', entityId: 'order-1', actorId: 'staff-1',
      before: { guestName: 'Jane Doe', guestEmail: EMAIL },
      after: { guestPhone: PHONE }, ipAddress: '203.0.113.7',
    };
    const prisma: MockPrisma = {
      user: {
        findFirst: jest.fn(async () => ({
          id: 'cust-1', role: 'CUSTOMER', email: EMAIL, phone: PHONE,
          firstName: 'Jane', lastName: 'Doe', deletedAt: null,
        })),
        update: jest.fn(async (a: DelegateArgs) => { (calls.user ??= []).push({ method: 'update', args: a }); return {}; }),
      },
      $executeRaw: jest.fn(async () => 1), // round 56C advisory lock
      $transaction: jest.fn(async (cb: (tx: MockPrisma) => Promise<unknown>) => cb(prisma)),
    };
    const jsonRows: Record<string, MockRow[]> = {
      jobApplication: [{ id: 'app-1', resumeUrl: 'asset:asset-1' }],
      auditLog: [auditRow],
      outboxEvent: [
        { id: 'ob-1', status: 'PENDING', payload: { email: EMAIL, name: 'Jane Doe' } },
        { id: 'ob-2', status: 'SENT', payload: { phone: PHONE } },
        { id: 'ob-3', status: 'PENDING', payload: { email: 'other@example.com' } },
      ],
      idempotencyRecord: [
        { id: 'idem-1', responseBody: { guestEmail: EMAIL } },
        { id: 'idem-2', responseBody: { ok: true } },
      ],
      stripeEvent: [{ id: 'se-1', payload: { data: { object: { billing_details: { email: EMAIL, name: 'Jane Doe' } } } } }],
      payment: [{ id: 'pay-1', providerMeta: { buyerEmail: EMAIL, recipientName: 'Jane Doe' } }],
      exportJob: [{ id: 'exp-1', filters: { search: EMAIL } }],
    };
    for (const model of [
      'customerProfile', 'authSession', 'refreshToken', 'passwordResetToken',
      'emailVerificationToken', 'order', 'orderItem', 'reservation',
      'reservationGuest', 'reservationNote', 'reservationStatusHistory',
      'eventBooking', 'waitlistEntry', 'enquiry', 'contactMessage', 'review',
      'reviewHelpfulVote', 'giftCard', 'giftCardDelivery',
      'giftCardTransaction', 'loyaltyTransaction', 'newsletterSubscriber',
      'jobApplication', 'consentRecord', 'notificationLog', 'uploadAsset',
      'invitation', 'staffInvite', 'auditLog', 'outboxEvent', 'paymentAttempt', 'refund',
      'idempotencyRecord', 'stripeEvent', 'payment', 'exportJob',
    ]) {
      prisma[model] = recordingDelegate(calls, model, jsonRows[model] ?? []);
    }
    // Audit findMany honours an entity/actor-only where, like the real DB:
    // a row about the customer's ORDER (entityId=order-1, actor=staff)
    // is invisible to the old scrub query.
    delegate(prisma, 'auditLog').findMany = jest.fn(async (args: DelegateArgs) => {
      (calls.auditLog ??= []).push({ method: 'findMany', args });
      const or = args.where?.OR;
      if (or && !or.some((c) => c.entityId === auditRow.entityId || c.actorId === auditRow.actorId)) {
        return [];
      }
      return [auditRow];
    });
    return { service: new CustomersService(prisma as unknown as PrismaService), calls };
  }

  it('scrubs child rows, free text, sessions, invites and JSON payloads', async () => {
    const { service, calls } = makeService();
    await service.adminAnonymize('cust-1', 'gdpr request', 'admin-1');

    // Case-insensitive email + formatted-phone matching on guest rows.
    const orderWhere = JSON.stringify(firstWhere(calls, 'order', 'updateMany'));
    expect(orderWhere).toContain('"mode":"insensitive"');
    expect(orderWhere).toContain('(212) 555-0123');

    // Child / free-text models.
    expect(firstData(calls, 'orderItem', 'updateMany')).toMatchObject({ note: null });
    expect(firstData(calls, 'reservationNote', 'updateMany').body).toBe('[anonymized]');
    expect(firstData(calls, 'reservationStatusHistory', 'updateMany')).toMatchObject({ reason: null });
    expect(firstData(calls, 'giftCard', 'updateMany')).toMatchObject({ occasion: null });
    expect(firstData(calls, 'giftCardDelivery', 'updateMany'))
      .toMatchObject({ recipientName: null, recipientEmail: null, error: null });
    expect(firstData(calls, 'giftCardTransaction', 'updateMany')).toMatchObject({ note: null });
    expect(firstData(calls, 'loyaltyTransaction', 'updateMany')).toMatchObject({ reason: null });
    expect(firstData(calls, 'review', 'updateMany')).toMatchObject({ ownerReply: null });
    expect(firstWhere(calls, 'reviewHelpfulVote', 'deleteMany')).toMatchObject({ userId: 'cust-1' });

    // Session/device PII, not just revocation.
    expect(firstData(calls, 'authSession', 'updateMany'))
      .toMatchObject({ userAgent: null, ipAddress: null, deviceLabel: null });
    expect(firstData(calls, 'refreshToken', 'updateMany'))
      .toMatchObject({ userAgent: null, ipAddress: null });

    // Job application remainder + resume asset marked for purge.
    expect(firstData(calls, 'jobApplication', 'updateMany'))
      .toMatchObject({ availability: [], yearsExperience: null, workAuthorised: null });
    const assetScrub = callsFor(calls, 'uploadAsset', 'updateMany')
      .find((a) => JSON.stringify(a.where).includes('asset-1'));
    expect(assetScrub).toBeDefined();
    expect(dataOf(assetScrub).fileName).toBe('resume.pdf');
    // Round 48C: deletedAt is stamped in a separate update guarded
    // by deletedAt: null so already-deleted rows keep their grace.
    const assetStamp = callsFor(calls, 'uploadAsset', 'updateMany')
      .find((a) => dataOf(a).deletedAt instanceof Date);
    expect(assetStamp).toBeDefined();
    expect(JSON.stringify(assetStamp!.where)).toContain('"deletedAt":null');

    // Pending staff invites to this email must not stay redeemable.
    expect(callsFor(calls, 'invitation', 'deleteMany')).toHaveLength(1);
    expect(callsFor(calls, 'staffInvite', 'deleteMany')).toHaveLength(1);

    // Queued notifications are cancelled, not sent to the placeholder.
    // Round 39C: claim-aware — the cancel excludes rows under a
    // flush/admin-retry claim token (settled/fenced by the sweep).
    const queuedCancel = callsFor(calls, 'notificationLog', 'updateMany')
      .find((a) => JSON.stringify(a.where).includes('"status":"QUEUED"'));
    expect(queuedCancel).toBeDefined();
    expect(JSON.stringify(queuedCancel!.where)).toContain('claimed:');
    expect(dataOf(queuedCancel).status).toBe('SKIPPED_NO_CONSENT');

    // JSON payloads: pending outbox cancelled + scrubbed, sent scrubbed,
    // unrelated rows untouched. Round 39C: every scrub update is
    // conditional on current status (never fences a claimed event);
    // core bulk updates carry where.id.in, sweep updates are per-row.
    const outboxUpdates = callsFor(calls, 'outboxEvent', 'updateMany');
    const bulkOutbox = outboxUpdates.filter(
      (a) => typeof a.where?.id === 'object',
    );
    expect(bulkOutbox.flatMap((a) => idIn(a)).sort()).toEqual(['ob-1', 'ob-2']);
    expect(dataOf(bulkOutbox.find((a) => idIn(a).includes('ob-1'))).status).toBe('DEAD_LETTER');
    expect(dataOf(bulkOutbox.find((a) => idIn(a).includes('ob-2'))).status).toBeUndefined();
    for (const update of outboxUpdates) {
      expect(JSON.stringify(update.where)).toContain('"status"');
    }
    expect(JSON.stringify(outboxUpdates)).not.toContain('jane.doe');
    expect(JSON.stringify(outboxUpdates)).not.toContain('5550123');

    // Idempotency response bodies, Stripe payloads, payment meta, export filters.
    expect(idIn(firstCall(calls, 'idempotencyRecord', 'deleteMany'))).toEqual(['idem-1']);
    expect(JSON.stringify(callsFor(calls, 'stripeEvent', 'update'))).not.toContain('jane.doe');
    expect(JSON.stringify(callsFor(calls, 'payment', 'update'))).not.toContain('jane.doe');
    expect(firstData(calls, 'exportJob', 'update').filters).toEqual({});

    // Audit rows about their aggregates (not just entity/actor = customer).
    const auditUpdates = callsFor(calls, 'auditLog', 'update');
    expect(auditUpdates).toHaveLength(1);
    expect(JSON.stringify(auditUpdates)).not.toContain('Jane');
    expect(JSON.stringify(auditUpdates)).not.toContain('jane.doe');
  });
});

describe('export completeness (round 13)', () => {
  it('includes every account-linked and email/phone-matched collection', async () => {
    const calls: Calls = {};
    const prisma: MockPrisma = {
      user: {
        findFirst: async () => ({
          id: 'cust-1', email: EMAIL, phone: PHONE, firstName: 'Jane',
          lastName: 'Doe', status: 'ACTIVE', createdAt: new Date(),
          lastLoginAt: null, lastActiveAt: null, profile: { id: 'prof-1' },
          loyaltyAccount: { id: 'loy-1', pointsBalance: 10, tier: 'BRONZE' },
        }),
      },
      auditLog: { create: async () => ({}) },
    };
    for (const model of [
      'reservation', 'order', 'review', 'giftCard', 'eventBooking',
      'loyaltyTransaction', 'consentRecord', 'contactMessage',
      'reservationGuest', 'reservationNote', 'orderItem', 'payment',
      'giftCardTransaction', 'giftCardDelivery', 'authSession',
      'reviewHelpfulVote', 'newsletterSubscriber', 'jobApplication',
      'waitlistEntry', 'notificationLog', 'enquiry',
    ]) {
      prisma[model] = recordingDelegate(calls, model, [{ id: `${model}-1` }]);
    }
    const service = new CustomersService(prisma as unknown as PrismaService);
    /** Export payload: named collections plus a per-collection count map. */
    interface DataExport {
      [collection: string]: unknown;
      counts: Record<string, number>;
    }
    const out = (await service.adminDataExport(
      'cust-1',
      'admin-1',
    )) as unknown as DataExport;

    for (const key of [
      'contactMessages', 'reservationGuests', 'reservationNotes', 'orderItems',
      'payments', 'giftCardTransactions', 'giftCardDeliveries', 'authSessions',
      'reviewHelpfulVotes', 'newsletterSubscriptions', 'jobApplications',
      'waitlistEntries', 'notificationLogs', 'enquiries',
    ]) {
      expect(out[key]).toHaveLength(1);
      expect(out.counts[key]).toBe(1);
    }
    // Full guest fields on already-included collections, no secrets.
    const orderSelect = callsFor(calls, 'order', 'findMany')[0]?.select;
    expect(orderSelect === undefined || (orderSelect.guestNote && orderSelect.deliveryAddress)).toBeTruthy();
    const giftSelect = firstSelect(calls, 'giftCard', 'findMany');
    expect(giftSelect.recipientEmail).toBe(true);
    expect(giftSelect.codeHash).toBeUndefined();
    expect(giftSelect.pinHash).toBeUndefined();
    const sessionSelect = firstSelect(calls, 'authSession', 'findMany');
    expect(sessionSelect.refreshTokenHash).toBeUndefined();
    expect(sessionSelect.ipAddress).toBe(true);
  });
});

describe('newsletter + consent synchronisation (round 13)', () => {
  interface NewsletterSubscriberRow {
    id: string;
    email: string;
    name: string;
    unsubscribedAt: Date | null;
    source: string;
  }

  function makeInbox(existing: NewsletterSubscriberRow) {
    const calls: Calls = {};
    const prisma: MockPrisma = {
      $transaction: jest.fn(async (cb: (tx: MockPrisma) => Promise<unknown>) => cb(prisma)),
    };
    for (const model of [
      'newsletterSubscriber', 'consentRecord', 'outboxEvent', 'user',
      'customerProfile', 'notificationLog',
    ]) {
      prisma[model] = recordingDelegate(calls, model);
    }
    delegate(prisma, 'newsletterSubscriber').findUnique = jest.fn(async () => existing);
    delegate(prisma, 'user').findUnique = jest.fn(async () => ({ id: 'cust-1', email: EMAIL }));
    const config = {
      get: (key: string) =>
        key === 'NEWSLETTER_TOKEN_SECRET' ? 'round13-newsletter-secret' : undefined,
    };
    return {
      inbox: new PublicContentInbox(prisma as unknown as PrismaService, config as never),
      calls,
    };
  }

  it('a stale confirm link cannot re-subscribe after unsubscribe', async () => {
    const { inbox, calls } = makeInbox({
      id: 'sub-1', email: EMAIL, name: 'Jane',
      unsubscribedAt: new Date(), source: 'unsubscribed',
    });
    const token = makeNewsletterToken(EMAIL, 'confirm', new Date(Date.now() + 3600_000), 'round13-newsletter-secret');
    await expect(inbox.confirmNewsletter(token, {})).rejects.toThrow(/no longer valid|subscribe again/i);
    expect(callsFor(calls, 'newsletterSubscriber', 'update')).toHaveLength(0);
  });

  it('unsubscribe withdraws profile email-marketing consent and queued welcome mail', async () => {
    const { inbox, calls } = makeInbox({
      id: 'sub-1', email: EMAIL, name: 'Jane', unsubscribedAt: null, source: 'footer',
    });
    const token = makeNewsletterToken(EMAIL, 'unsubscribe', new Date(Date.now() + 3600_000), 'round13-newsletter-secret');
    await inbox.unsubscribeNewsletter(token, {});
    expect(firstData(calls, 'customerProfile', 'updateMany'))
      .toMatchObject({ consentEmail: false });
    const cancel = firstCall(calls, 'notificationLog', 'updateMany');
    expect(cancel.where).toMatchObject({ status: 'QUEUED' });
    expect(dataOf(cancel).status).toBe('SKIPPED_NO_CONSENT');
  });

  it('confirm grants profile email-marketing consent for account holders', async () => {
    const { inbox, calls } = makeInbox({
      id: 'sub-1', email: EMAIL, name: 'Jane',
      unsubscribedAt: new Date(), source: 'pending:footer',
    });
    const token = makeNewsletterToken(EMAIL, 'confirm', new Date(Date.now() + 3600_000), 'round13-newsletter-secret');
    await inbox.confirmNewsletter(token, {});
    expect(firstData(calls, 'customerProfile', 'updateMany'))
      .toMatchObject({ consentEmail: true });
  });

  it('withdrawing consent in preferences unsubscribes newsletter + waitlist SMS', async () => {
    const calls: Calls = {};
    const prisma: MockPrisma = {
      $transaction: jest.fn(async (cb: (tx: MockPrisma) => Promise<unknown>) => cb(prisma)),
      customerProfile: {
        upsert: jest.fn(async () => ({ consentSms: true, consentEmail: true })),
        update: jest.fn(async (a: DelegateArgs) => { (calls.customerProfile ??= []).push({ method: 'update', args: a }); return {}; }),
      },
      user: { findUniqueOrThrow: jest.fn(async () => ({ email: EMAIL, phone: PHONE })) },
      consentRecord: recordingDelegate(calls, 'consentRecord'),
      newsletterSubscriber: recordingDelegate(calls, 'newsletterSubscriber'),
      waitlistEntry: recordingDelegate(calls, 'waitlistEntry'),
    };
    const service = new CustomersService(prisma as unknown as PrismaService);
    await service.updateMyPreferences('cust-1', { consentEmail: false, consentSms: false });
    const unsub = firstCall(calls, 'newsletterSubscriber', 'updateMany');
    expect(unsub.where).toMatchObject({ email: EMAIL, unsubscribedAt: null });
    expect(dataOf(unsub).unsubscribedAt).toBeInstanceOf(Date);
    const waitlist = firstCall(calls, 'waitlistEntry', 'updateMany');
    expect(waitlist.data).toMatchObject({ smsConsent: false });
    expect(JSON.stringify(waitlist.where)).toContain('212');
  });
});

describe('resume retention (round 13)', () => {
  it('purges orphan/anonymized/rejected-old resumes, keeps referenced ones', async () => {
    const calls: Calls = {};
    const now = new Date('2026-12-18T00:00:00Z');
    const old = new Date(now.getTime() - 48 * 3600_000);
    const prisma: MockPrisma = {
      // Round 37C: NOT EXISTS query returns only purgeable assets
      // (the referenced resume is excluded in SQL, not in the loop).
      $queryRaw: jest.fn(async () => [
        { id: 'orphan', publicId: 'resumes/orphan.pdf', deletedAt: null },
        { id: 'anonymized', publicId: 'resumes/anonymized.pdf', deletedAt: old },
        { id: 'rejected-asset', publicId: 'resumes/rejected.pdf', deletedAt: null },
      ]) as never,
      uploadAsset: recordingDelegate(calls, 'uploadAsset', [
        { id: 'orphan', publicId: 'resumes/orphan.pdf', deletedAt: null, createdAt: old },
        { id: 'referenced', publicId: 'resumes/referenced.pdf', deletedAt: null, createdAt: old },
        { id: 'anonymized', publicId: 'resumes/anonymized.pdf', deletedAt: old, createdAt: old },
        { id: 'rejected-asset', publicId: 'resumes/rejected.pdf', deletedAt: null, createdAt: old },
      ]),
      jobApplication: recordingDelegate(calls, 'jobApplication', [
        { id: 'app-old', resumeUrl: 'asset:rejected-asset' },
      ]),
    };
    // Round 55C: page reference race-guard is one resumeUrl IN
    // query; the anonymize step already nulled app-old's pointer,
    // so no page asset is referenced at guard time.
    delegate(prisma, 'jobApplication').findMany = jest.fn(
      async (a: DelegateArgs) =>
        (a.where && 'resumeUrl' in a.where
          ? []
          : [{ id: 'app-old', resumeUrl: 'asset:rejected-asset' }]),
    );
    const deletedKeys: string[] = [];
    const storage = { delete: jest.fn(async (k: string) => { deletedKeys.push(k); }) };
    const jobs = { register: jest.fn() };
    const service = new CareersService(
      prisma as unknown as PrismaService,
      storage as unknown as StorageService,
      jobs as unknown as JobsService,
    );
    service.onModuleInit();
    expect(jobs.register).toHaveBeenCalledWith(
      'careers.purge-expired-resumes', expect.any(Function),
    );

    const result = await service.purgeExpiredResumes(now);
    expect(deletedKeys.sort()).toEqual([
      'resumes/anonymized.pdf', 'resumes/orphan.pdf', 'resumes/rejected.pdf',
    ]);
    expect(callsFor(calls, 'uploadAsset', 'delete').map((a) => a.where?.id).sort())
      .toEqual(['anonymized', 'orphan', 'rejected-asset']);
    // Rejected application older than the retention window is anonymized.
    const scrub = firstCall(calls, 'jobApplication', 'updateMany');
    expect(scrub.data).toMatchObject({ resumeUrl: null, experienceText: null, coverNote: null });
    expect(result.purgedAssets).toBe(3);
    expect(result.anonymizedApplications).toBe(1);
  });
});
