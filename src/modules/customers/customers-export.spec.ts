/**
 * Data export completeness (round 2): export used to inherit
 * adminDetail's UI caps (200 reservations/orders, 50 loyalty/consent)
 * and take:10000 caps, silently truncating. It now cursor-fetches
 * every collection in full. Mocked Prisma — no DB.
 */
import type { PrismaService } from '../../database/prisma.service';
import { CustomersService } from './customers.service';

function rows(prefix: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${String(i).padStart(6, '0')}`,
  }));
}

function pager(all: { id: string }[]) {
  return async (args: { cursor?: { id: string }; skip?: number; take: number }) => {
    const start = args.cursor
      ? all.findIndex((r) => r.id === args.cursor!.id) + (args.skip ?? 0)
      : 0;
    return all.slice(start, start + args.take);
  };
}

describe('adminDataExport completeness', () => {
  it('exports beyond the old 200/10000 caps with full counts', async () => {
    const reservations = rows('res', 2500);
    const orders = rows('ord', 210);
    const reviews = rows('rev', 10001);
    const prisma = {
      user: {
        findFirst: async () => ({
          id: 'cust-1', email: 'a@b.c', phone: null, firstName: 'A',
          lastName: null, status: 'ACTIVE', createdAt: new Date(),
          lastLoginAt: null, lastActiveAt: null, profile: null,
          loyaltyAccount: { id: 'loy-1', pointsBalance: 10, tier: 'BRONZE' },
        }),
      },
      reservation: { findMany: pager(reservations) },
      order: { findMany: pager(orders) },
      review: { findMany: pager(reviews) },
      giftCard: { findMany: pager(rows('gift', 3)) },
      eventBooking: { findMany: pager(rows('evt', 2)) },
      loyaltyTransaction: { findMany: pager(rows('ltx', 75)) },
      consentRecord: { findMany: pager(rows('con', 60)) },
      contactMessage: { findMany: pager(rows('msg', 4)) },
      reservationGuest: { findMany: pager(rows('rguest', 5)) },
      reservationNote: { findMany: pager(rows('rnote', 6)) },
      orderItem: { findMany: pager(rows('oitem', 7)) },
      payment: { findMany: pager(rows('pay', 8)) },
      giftCardTransaction: { findMany: pager(rows('gtx', 9)) },
      giftCardDelivery: { findMany: pager(rows('gdel', 2)) },
      authSession: { findMany: pager(rows('sess', 3)) },
      reviewHelpfulVote: { findMany: pager(rows('vote', 11)) },
      newsletterSubscriber: { findMany: pager(rows('news', 1)) },
      jobApplication: { findMany: pager(rows('app', 1)) },
      waitlistEntry: { findMany: pager(rows('wait', 2)) },
      notificationLog: { findMany: pager(rows('notif', 12)) },
      enquiry: { findMany: pager(rows('enq', 3)) },
      auditLog: { create: async () => ({}) },
    } as unknown as PrismaService;
    const service = new CustomersService(prisma);
    const out = await service.adminDataExport('cust-1', 'admin-1');
    expect(out.counts).toEqual({
      reservations: 2500,
      orders: 210,
      reviews: 10001,
      giftCards: 3,
      eventBookings: 2,
      loyaltyTransactions: 75,
      consentRecords: 60,
      contactMessages: 4,
      reservationGuests: 5,
      reservationNotes: 6,
      orderItems: 7,
      payments: 8,
      giftCardTransactions: 9,
      giftCardDeliveries: 2,
      authSessions: 3,
      reviewHelpfulVotes: 11,
      newsletterSubscriptions: 1,
      jobApplications: 1,
      waitlistEntries: 0,
      notificationLogs: 12,
      enquiries: 3,
    });
    expect(out.customer.reservations).toHaveLength(2500);
    expect(out.reviews[10000]!.id).toBe('rev-010000');
  });

  it('404s for unknown customer', async () => {
    const prisma = {
      user: { findFirst: async () => null },
    } as unknown as PrismaService;
    const service = new CustomersService(prisma);
    await expect(service.adminDataExport('nope', 'admin-1')).rejects.toMatchObject({
      status: 404,
    });
  });
});
