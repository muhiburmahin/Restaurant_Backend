/**
 * Round 48C: anonymize must not restart the purge grace.
 * adminAnonymize soft-deletes resume assets + uploadedBy assets, but
 * it restamped deletedAt on rows that were already soft-deleted,
 * restarting the media purge sweep's 24h grace (round 47B; resume
 * assets included as a backstop) from the anonymize time instead of
 * the original soft-delete. Now deletedAt is stamped only where
 * still null, while the fileName/altText scrub still applies to
 * every matched row, already-deleted included. Mocked Prisma.
 */
import type { PrismaService } from '../../database/prisma.service';
import { CustomersService } from './customers.service';

const CUSTOMER_ID = 'cust-1';
const OLD_DELETED_AT = new Date('2026-12-01T00:00:00.000Z');

interface AssetRow {
  id: string;
  credit: string | null;
  uploadedById: string | null;
  fileName: string;
  altText: string | null;
  deletedAt: Date | null;
}

function makePrisma() {
  const assets: AssetRow[] = [
    {
      id: 'resume-old', credit: 'private:resume', uploadedById: null,
      fileName: 'Jane Doe CV.pdf', altText: 'Jane resume',
      deletedAt: new Date(OLD_DELETED_AT),
    },
    {
      id: 'resume-live', credit: 'private:resume', uploadedById: null,
      fileName: 'Jane Doe CV v2.pdf', altText: 'Jane resume',
      deletedAt: null,
    },
    {
      id: 'upload-old', credit: null, uploadedById: CUSTOMER_ID,
      fileName: 'jane-doe.png', altText: 'Jane',
      deletedAt: new Date(OLD_DELETED_AT),
    },
    {
      id: 'upload-live', credit: null, uploadedById: CUSTOMER_ID,
      fileName: 'jane-doe-2.png', altText: 'Jane',
      deletedAt: null,
    },
    {
      id: 'upload-other', credit: null, uploadedById: 'someone-else',
      fileName: 'other.png', altText: 'Other', deletedAt: null,
    },
  ];
  const user = {
    id: CUSTOMER_ID, role: 'CUSTOMER', email: 'jane.doe@example.com',
    phone: '+12125550123', firstName: 'Jane', lastName: 'Doe',
    deletedAt: null as Date | null,
  };
  const bulk = () => jest.fn(async () => ({ count: 1 }));
  const delegate = () => ({
    updateMany: bulk(), deleteMany: bulk(),
    update: jest.fn(async () => ({})),
    findMany: jest.fn(async () => []),
  });

  const prisma: Record<string, unknown> = {
    user: {
      findFirst: jest.fn(async () => ({ ...user })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(user, data);
        return { ...user };
      }),
    },
    auditLog: {
      findMany: jest.fn(async () => []),
      update: jest.fn(async () => ({})),
      create: jest.fn(async (args: { data: Record<string, unknown> }) => args.data),
    },
    uploadAsset: {
      updateMany: jest.fn(async (args: {
        where: {
          id?: { in: string[] };
          credit?: string;
          uploadedById?: string;
          deletedAt?: null;
        };
        data: Partial<AssetRow>;
      }) => {
        const matched = assets.filter((a) =>
          (args.where.id === undefined || args.where.id.in.includes(a.id)) &&
          (args.where.credit === undefined || a.credit === args.where.credit) &&
          (args.where.uploadedById === undefined ||
            a.uploadedById === args.where.uploadedById) &&
          (!('deletedAt' in args.where) || a.deletedAt === args.where.deletedAt),
        );
        for (const row of matched) Object.assign(row, args.data);
        return { count: matched.length };
      }),
    },
    jobApplication: {
      ...delegate(),
      findMany: jest.fn(async () => [
        { resumeUrl: 'asset:resume-old' },
        { resumeUrl: 'asset:resume-live' },
        { resumeUrl: 'https://example.com/jane.pdf' },
      ]),
    },
    $executeRaw: jest.fn(async () => 1), // round 56C advisory lock
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb(prisma),
    ),
  };
  for (const model of [
    'customerProfile', 'authSession', 'refreshToken', 'passwordResetToken',
    'emailVerificationToken', 'order', 'reservation', 'reservationGuest',
    'eventBooking', 'waitlistEntry', 'enquiry', 'contactMessage', 'review',
    'giftCard', 'newsletterSubscriber', 'consentRecord',
    'notificationLog', 'orderItem', 'reservationNote',
    'reservationStatusHistory', 'reviewHelpfulVote', 'giftCardDelivery',
    'giftCardTransaction', 'loyaltyTransaction', 'paymentAttempt',
    'refund', 'invitation', 'staffInvite', 'outboxEvent',
    'idempotencyRecord', 'stripeEvent', 'payment', 'exportJob',
  ]) {
    prisma[model] = delegate();
  }
  const service = new CustomersService(prisma as unknown as PrismaService);
  return { service, assets };
}

describe('round48C anonymize preserves asset deletedAt grace', () => {
  it('already-deleted assets keep deletedAt, live ones are stamped, all scrubbed', async () => {
    const { service, assets } = makePrisma();
    const before = Date.now();

    const result = await service.adminAnonymize(
      CUSTOMER_ID, 'gdpr request', 'admin-1',
    );

    const byId = (id: string) => assets.find((a) => a.id === id)!;
    // Grace preserved: original soft-delete time untouched.
    expect(byId('resume-old').deletedAt).toEqual(OLD_DELETED_AT);
    expect(byId('upload-old').deletedAt).toEqual(OLD_DELETED_AT);
    // Still-live assets are soft-deleted now.
    for (const id of ['resume-live', 'upload-live']) {
      const deletedAt = byId(id).deletedAt;
      expect(deletedAt).toBeInstanceOf(Date);
      expect(deletedAt!.getTime()).toBeGreaterThanOrEqual(before);
    }
    // Scrub completeness unchanged, already-deleted rows included.
    expect(byId('resume-old')).toMatchObject({ fileName: 'resume.pdf', altText: null });
    expect(byId('resume-live')).toMatchObject({ fileName: 'resume.pdf', altText: null });
    expect(byId('upload-old')).toMatchObject({ fileName: '[anonymized]', altText: null });
    expect(byId('upload-live')).toMatchObject({ fileName: '[anonymized]', altText: null });
    // Unrelated asset untouched.
    expect(byId('upload-other')).toMatchObject({
      fileName: 'other.png', altText: 'Other', deletedAt: null,
    });
    // Counts still report every asset scrubbed.
    expect(result.scrubbedCounts.resumeAssets).toBe(2);
    expect(result.scrubbedCounts.uploadedAssets).toBe(2);
  });
});
