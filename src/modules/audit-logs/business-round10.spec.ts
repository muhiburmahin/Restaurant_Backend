/**
 * Round-10 adversarial review: business-logic edge hunt.
 * Pricing/tax rounding, promo+gift+loyalty stacking, deposit modify
 * diffs, waitlist promotion fairness, event tier pricing, enquiry
 * quote math, loyalty tier thresholds, gift scheduled delivery, order
 * status transitions, reservation no-show/complete side effects.
 * Each DEFECT test failed against the pre-fix code.
 */
import { priceOrder, type PricingInput } from '../orders/pricing';
import { evaluatePromo, type PromoRow } from '../promotions/promo-validation';
import {
  depositForParty, evaluateCancellation, evaluateModifyCancellation,
} from '../reservations/reservation-engine';
import { WaitlistService } from '../waitlist/waitlist.service';
import { EventsService } from '../events/events.service';
import { computeEstimate } from '../enquiries/enquiries-estimate';
import { EnquiriesService } from '../enquiries/enquiries.service';
import {
  LoyaltyService, sanitizeLoyaltyConfig, tierForLifetime, LOYALTY_DEFAULTS,
} from '../loyalty/loyalty.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { OrdersService } from '../orders/orders.service';
import { ReservationsAdminService } from '../reservations/reservations-admin.service';
import {
  DEFAULT_TEMPLATES, EVENT_NOTIFICATIONS,
} from '../notifications/notifications.service';

type Rec = Record<string, unknown>;
const txOf = (tx: Rec) => jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx));
const future = (days = 7) => new Date(Date.now() + days * 24 * 3600_000);

const basePricing: PricingInput = {
  subtotalCents: 10000, promo: null, orderType: 'PICKUP',
  deliveryFeeCents: 495, freeDeliveryThresholdCents: 7500,
  taxRateMilliPercent: 8875, tipCents: 0, giftCardBalanceCents: 0,
  loyalty: null,
};

describe('round10 pricing / tax rounding combos', () => {
  it('DEFECT: fractional/negative money inputs never yield fractional or negative cents', () => {
    const b = priceOrder({
      ...basePricing, orderType: 'DELIVERY', subtotalCents: 1000,
      taxRateMilliPercent: -8875, deliveryFeeCents: 495.9,
      freeDeliveryThresholdCents: null,
      promo: { type: 'PERCENT', percentOff: 50, amountOffCents: null, maxDiscountCents: 333.9 },
    });
    expect(b.discountCents).toBe(333);
    expect(b.taxCents).toBe(0);
    expect(b.deliveryFeeCents).toBe(495);
    for (const v of [b.subtotalCents, b.discountCents, b.taxCents, b.deliveryFeeCents, b.totalCents]) {
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    const fixed = priceOrder({
      ...basePricing,
      promo: { type: 'FIXED_AMOUNT', percentOff: null, amountOffCents: 100.9, maxDiscountCents: null },
    });
    expect(fixed.discountCents).toBe(100);
    expect(Number.isInteger(fixed.totalCents)).toBe(true);
  });

  it('DEFECT: absurd tax rate is clamped, not multiplied into the total', () => {
    const b = priceOrder({ ...basePricing, taxRateMilliPercent: 10_000_000 });
    expect(b.taxRateMilliPercent).toBeLessThanOrEqual(100_000);
    expect(b.taxCents).toBeLessThanOrEqual(b.subtotalCents);
  });

  it('DEFECT: evaluatePromo returns integer subtotal fields', () => {
    const promo: PromoRow = {
      code: 'X10', type: 'PERCENT', percentOff: 10, amountOffCents: null,
      minSubtotalCents: 0, maxDiscountCents: null, startsAt: null,
      endsAt: null, usageLimit: null, usedCount: 0, isActive: true,
      deletedAt: null,
    };
    const out = evaluatePromo(promo, { subtotalCents: 1000.9 });
    expect(out).toMatchObject({
      valid: true, discountCents: 100, subtotalCents: 1000,
      subtotalAfterDiscountCents: 900,
    });
  });
});

describe('round10 promo+gift+loyalty stacking limits', () => {
  it('DEFECT: zero-benefit promo is not applied (must not consume usage)', () => {
    const zeroPercent = priceOrder({
      ...basePricing,
      promo: { type: 'PERCENT', percentOff: 0, amountOffCents: null, maxDiscountCents: null },
    });
    expect(zeroPercent.promoApplied).toBe(false);
    const roundsToZero = priceOrder({
      ...basePricing, subtotalCents: 4,
      promo: { type: 'PERCENT', percentOff: 10, amountOffCents: null, maxDiscountCents: null },
    });
    expect(roundsToZero.discountCents).toBe(0);
    expect(roundsToZero.promoApplied).toBe(false);
    const zeroFixed = priceOrder({
      ...basePricing,
      promo: { type: 'FIXED_AMOUNT', percentOff: null, amountOffCents: 0, maxDiscountCents: null },
    });
    expect(zeroFixed.promoApplied).toBe(false);
  });

  it('DEFECT: free-delivery promo already covered by threshold grants nothing', () => {
    const b = priceOrder({
      ...basePricing, orderType: 'DELIVERY', subtotalCents: 9000,
      promo: { type: 'FREE_DELIVERY', percentOff: null, amountOffCents: null, maxDiscountCents: null },
    });
    expect(b.deliveryFeeCents).toBe(0);
    expect(b.promoApplied).toBe(false);
    const real = priceOrder({
      ...basePricing, orderType: 'DELIVERY', subtotalCents: 3000,
      promo: { type: 'FREE_DELIVERY', percentOff: null, amountOffCents: null, maxDiscountCents: null },
    });
    expect(real.promoApplied).toBe(true);
  });

  it('stacking still reconciles: promo, gift capped, points whole blocks', () => {
    const b = priceOrder({
      ...basePricing, orderType: 'DELIVERY', tipCents: 1,
      promo: { type: 'PERCENT', percentOff: 33, amountOffCents: null, maxDiscountCents: null },
      giftCardBalanceCents: 999_999,
      loyalty: { pointsBalance: 5000, pointsRequested: 5000, redeemPoints: 500, redeemValueCents: 2500 },
    });
    expect(b.totalCents).toBe(0);
    expect(b.pointsRedeemed).toBe(0); // gift already covered everything
    expect(
      b.subtotalCents - b.discountCents + b.taxCents + b.deliveryFeeCents
      + b.tipCents - b.giftCardAppliedCents - b.pointsValueCents,
    ).toBe(b.totalCents);
  });
});

describe('round10 deposit modify diffs', () => {
  const policy = {
    depositPerGuestCents: 2500, depositPartyThreshold: 6,
    depositAreaSlugs: ['chefs-counter'],
  };
  it('DEFECT: depositForParty sanitizes party/per-guest/threshold', () => {
    expect(depositForParty(-3, 'chefs-counter', false, policy)).toBe(0);
    expect(depositForParty(6.9, null, false, policy)).toBe(15000);
    expect(depositForParty(2, null, false, { ...policy, depositPartyThreshold: 0 })).toBe(0);
    expect(depositForParty(6, null, false, { ...policy, depositPerGuestCents: -2500 })).toBe(0);
  });

  it('DEFECT: evaluateCancellation never returns negative forfeit/refund', () => {
    const out = evaluateCancellation({
      now: new Date(), startsAt: future(1), freeCancelHours: -24,
      depositPaidCents: -5000,
    });
    expect(out.forfeitCents).toBeGreaterThanOrEqual(0);
    expect(out.refundableCents).toBeGreaterThanOrEqual(0);
    expect(out.freeCancelDeadline.getTime()).toBeLessThanOrEqual(future(1).getTime());
  });

  it('DEFECT: stepwise party reduction forfeits the same as one direct reduction', () => {
    const startsAt = future(1);
    const common = {
      now: new Date(startsAt.getTime() - 3600_000),
      originalStartsAt: startsAt, newStartsAt: startsAt, freeCancelHours: 24,
    };
    const direct = evaluateModifyCancellation({
      ...common, originalPartySize: 3, newPartySize: 1, depositPaidCents: 101,
    });
    const step1 = evaluateModifyCancellation({
      ...common, originalPartySize: 3, newPartySize: 2, depositPaidCents: 101,
    });
    const step2 = evaluateModifyCancellation({
      ...common, originalPartySize: 2, newPartySize: 1,
      depositPaidCents: step1.creditCents,
    });
    expect(step1.forfeitCents + step2.forfeitCents).toBe(direct.forfeitCents);
    expect(step2.creditCents).toBe(direct.creditCents);
  });
});

describe('round10 waitlist promotion fairness', () => {
  function waitlistFakes(earlier: Rec[], entryOverrides: Rec = {}) {
    const entry: Rec = {
      id: 'w2', locationId: 'loc1', areaId: null, area: null, partySize: 2,
      guestName: 'Later', guestPhone: '+12125550124', preferredWindow: 'ASAP',
      occasion: null, allergyNote: null, smsConsent: true, status: 'WAITING',
      joinedAt: new Date(), notifiedAt: null, claimedAt: null,
      seatedAt: null, holdExpiresAt: null, ...entryOverrides,
    };
    const table = {
      id: 't1', label: 'T1', seats: 4, maxSeats: 4, minSeats: 1,
      area: { id: 'a1', slug: 'dining' },
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: entry.id }]),
      $executeRaw: jest.fn(async () => 1),
      waitlistEntry: {
        findUnique: jest.fn(async () => entry),
        findUniqueOrThrow: jest.fn()
          .mockResolvedValueOnce(entry)
          .mockResolvedValue({ ...entry, status: 'NOTIFIED', area: { slug: 'dining', name: 'Dining' } }),
        // Held-hold lookup returns []; the earlier-queue lookup returns `earlier`.
        findMany: jest.fn(async ({ where }: { where: Rec }) =>
          (where.status === 'WAITING' ? earlier : [])),
        // Round-17 fairness gate: fit predicate lives in the DB query, so
        // emulate it — first earlier party whose size fits min..capacity.
        findFirst: jest.fn(async ({ where }: { where: Rec }) => {
          const size = where.partySize as { gte: number; lte: number };
          const hit = earlier.find(
            (e) => (e.partySize as number) >= size.gte && (e.partySize as number) <= size.lte,
          );
          return hit ? { id: hit.id } : null;
        }),
        updateMany: jest.fn(async () => ({ count: 1 })),
        update: jest.fn(async () => ({ ...entry, status: 'NOTIFIED' })),
      },
      reservationPolicy: {
        findMany: jest.fn(async () => [{
          locationId: 'loc1', isActive: true, waitlistHoldMinutes: 10,
          waitlistExtensionMinutes: 5, defaultDurationMinutes: 105,
          updatedAt: new Date(),
        }]),
      },
      restaurantTable: { findMany: jest.fn(async () => [table]) },
      reservationTable: { findMany: jest.fn(async () => []) },
      outboxEvent: {
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async () => []),
        create: jest.fn(async () => ({})),
      },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      waitlistEntry: { count: jest.fn(async () => 1) },
      location: { findUnique: jest.fn(async () => ({ walkInWaitMinutes: 25 })) },
      outboxEvent: { findFirst: jest.fn(async () => null) },
    };
    return { entry, tx, service: new WaitlistService(prisma as never) };
  }

  it('DEFECT: notify cannot jump an earlier waiting party that fits the table', async () => {
    const { service, tx } = waitlistFakes([{
      id: 'w1', partySize: 2, areaId: null,
      joinedAt: new Date(Date.now() - 600_000),
    }]);
    await expect(service.notify('w2')).rejects.toThrow(/earlier|ahead|queue/i);
    expect((tx.waitlistEntry as Rec).updateMany).not.toHaveBeenCalled();
  });

  it('earlier party that cannot fit the table does not block promotion', async () => {
    const { service } = waitlistFakes([{
      id: 'w1', partySize: 12, areaId: null,
      joinedAt: new Date(Date.now() - 600_000),
    }]);
    await expect(service.notify('w2')).resolves.toMatchObject({ status: 'NOTIFIED' });
  });

  it('DEFECT: stale WAITING entry cannot be notified ahead of fresh queue', async () => {
    const { service } = waitlistFakes([], {
      joinedAt: new Date(Date.now() - 7 * 3600_000),
    });
    await expect(service.notify('w2')).rejects.toThrow(/stale|rejoin the waitlist/i);
  });
});

describe('round10 event tier pricing', () => {
  const guest = {
    guestName: 'Jane Doe', guestEmail: 'jane@example.com',
    guestPhone: '+12125550123', quantity: 2,
  };
  function bookFakes(event: Rec, booked = 0) {
    const create = jest.fn(async ({ data }: { data: Rec }) => ({
      id: 'b1', createdAt: new Date(), updatedAt: new Date(), ...data,
    }));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      event: { findFirst: jest.fn(async () => event) },
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: booked } })),
        findFirst: jest.fn(async () => null),
        count: jest.fn(async () => 0),
        create,
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      eventBooking: { findMany: jest.fn(async () => []) },
      $transaction: txOf(tx),
    };
    const payments = {
      createIntent: jest.fn(async () => ({
        paymentId: 'p1', clientSecret: 'cs', providerRef: 'pi_1', stub: true,
      })),
    };
    return { create, tx, service: new EventsService(prisma as never, payments as never) };
  }
  const paidEvent = (tiers: Rec[]): Rec => ({
    id: 'evt1', title: 'Tasting', status: 'PUBLISHED', startsAt: future(),
    capacity: 10, isFree: false, tiers,
  });

  it('DEFECT: default tier tie-break is cheapest, not arbitrary DB order', async () => {
    const { create, service } = bookFakes(paidEvent([
      { id: 'vip', priceCents: 20000, capacity: null, isActive: true, sortOrder: 0 },
      { id: 'std', priceCents: 5000, capacity: null, isActive: true, sortOrder: 0 },
    ]));
    const out = await service.book('evt1', { ...guest });
    expect(out.totalCents).toBe(10000);
    expect((create.mock.calls[0]![0] as Rec).data).toMatchObject({ tierId: 'std' });
  });

  it('DEFECT: quantity larger than total capacity can never waitlist forever', async () => {
    const { create, service } = bookFakes(paidEvent([
      { id: 't1', priceCents: 5000, capacity: 4, isActive: true, sortOrder: 0 },
    ]), 4);
    await expect(service.book('evt1', { ...guest, quantity: 5, joinWaitlist: true }))
      .rejects.toThrow(/capacity|never|at most/i);
    expect(create).not.toHaveBeenCalled();
  });

  it('DEFECT: waitlist position is max+1, not count+1 (no duplicates after cancels)', async () => {
    const { create, tx, service } = bookFakes(paidEvent([
      { id: 't1', priceCents: 5000, capacity: null, isActive: true, sortOrder: 0 },
    ]), 10);
    // Code lookup returns null; waitlist-position lookup returns position 3
    // (positions 1 and 3 remain after position 2 cancelled; count would be 2).
    (tx.eventBooking as Rec).findFirst = jest.fn(async ({ where }: { where: Rec }) =>
      (where.status === 'WAITLISTED' ? { waitlistPosition: 3 } : null));
    (tx.eventBooking as Rec).count = jest.fn(async () => 2);
    const out = await service.book('evt1', { ...guest, joinWaitlist: true });
    expect(out.waitlistPosition).toBe(4);
    expect((create.mock.calls[0]![0] as Rec).data).toMatchObject({ waitlistPosition: 4 });
  });

  it('DEFECT: tier seatsLeft never exceeds event seatsLeft', async () => {
    const prisma: Rec = {
      eventBooking: {
        findMany: jest.fn(async () => []),
        aggregate: jest.fn(async ({ where }: { where: Rec }) => ({
          _sum: { quantity: where.tierId ? 0 : 9 },
        })),
        // Round-31C: present() reads booked totals via one groupBy
        // (9 untiered seats booked, 0 on tier t1 — same totals).
        groupBy: jest.fn(async () => [
          { eventId: 'evt1', tierId: null, _sum: { quantity: 9 } },
        ]),
      },
      event: {
        findFirst: jest.fn(async () => ({
          id: 'evt1', title: 'Tasting', status: 'PUBLISHED',
          startsAt: future(), capacity: 10, isFree: false,
          tiers: [{ id: 't1', priceCents: 5000, capacity: 100, isActive: true, sortOrder: 0 }],
        })),
      },
    };
    const service = new EventsService(prisma as never, {} as never);
    const out = await service.publicDetail('evt1') as Rec;
    expect(out.seatsLeft).toBe(1);
    expect((out.tiers as Rec[])[0]!.seatsLeft).toBe(1);
  });

  it('DEFECT: guest cannot cancel a NO_SHOW / past booking for a full refund', async () => {
    const booking: Rec = {
      id: 'b1', code: 'EO-EVT-0001', eventId: 'evt1', tierId: 't1',
      guestName: 'Jane', guestEmail: 'jane@example.com',
      guestPhone: '+12125550123', quantity: 2, status: 'NO_SHOW',
      paymentStatus: 'PAID', totalCents: 10000, waitlistPosition: null,
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      eventBooking: {
        findUnique: jest.fn(async () => booking),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: jest.fn(async () => ({ ...booking, status: 'CANCELLED' })),
        findMany: jest.fn(async () => []),
      },
      event: {
        findUnique: jest.fn(async () => ({
          id: 'evt1', capacity: 10, startsAt: new Date(Date.now() - 3600_000), tiers: [],
        })),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      payment: {
        findFirst: jest.fn(async () => ({ id: 'pay1', amountCents: 10000 })),
      },
      eventBooking: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const payments = {
      refund: jest.fn(async () => ({ refundId: 'r1', amountCents: 10000, status: 'SUCCEEDED' })),
    };
    const service = new EventsService(prisma as never, payments as never);
    await expect(service.guestCancelBooking('b1', 'jane@example.com'))
      .rejects.toThrow(/no-show|started|cannot/i);
    expect(payments.refund).not.toHaveBeenCalled();
  });
});

describe('round10 enquiry quote math', () => {
  it('DEFECT: percents/money are clamped; deposit never exceeds total', () => {
    const out = computeEstimate({
      guests: 10, perPersonCents: 1000, roomFeeCents: -5000,
      serviceFeePercent: 250, depositPercent: 250,
      addOns: [{ slug: 'a', name: 'A', priceCents: -100, isPerPerson: true }],
    });
    expect(out.roomFeeCents).toBe(0);
    expect(out.addOnsTotalCents).toBe(0);
    expect(out.serviceFeePercent).toBeLessThanOrEqual(100);
    expect(out.depositPercent).toBeLessThanOrEqual(100);
    expect(out.depositCents).toBeLessThanOrEqual(out.estimatedTotalCents);
    expect(out.estimatedTotalCents).toBeGreaterThanOrEqual(0);
  });

  it('DEFECT: duplicate add-on slugs are charged once; fractional cents truncated', () => {
    const out = computeEstimate({
      guests: 2, perPersonCents: 1000.9, depositPercent: 25,
      addOns: [
        { slug: 'bar', name: 'Bar', priceCents: 500, isPerPerson: false },
        { slug: 'bar', name: 'Bar', priceCents: 500, isPerPerson: false },
      ],
    });
    expect(out.perPersonCents).toBe(1000);
    expect(out.addOnsTotalCents).toBe(500);
    expect(out.estimatedTotalCents).toBe(2500);
    expect(out.depositCents).toBe(625);
  });

  it('DEFECT: corrupted enquiry config falls back to sane percents', async () => {
    const prisma: Rec = {
      siteSetting: {
        findUnique: jest.fn(async () => ({
          value: { depositPercent: 9999, cateringServiceFeePercent: -50, slaHours: -1 },
        })),
      },
    };
    const config = await new EnquiriesService(prisma as never).getConfig();
    expect(config.depositPercent).toBeLessThanOrEqual(100);
    expect(config.cateringServiceFeePercent).toBeGreaterThanOrEqual(0);
    expect(config.slaHours).toBeGreaterThan(0);
  });
});

describe('round10 loyalty tier thresholds', () => {
  it('DEFECT: inverted/duplicate tier ladder falls back to defaults', () => {
    const inverted = sanitizeLoyaltyConfig({
      tiers: [
        { name: 'MEMBER', minLifetimePoints: 5000 },
        { name: 'REGULAR', minLifetimePoints: 1000 },
        { name: 'VIP', minLifetimePoints: 0 },
      ],
    });
    expect(inverted.tiers).toEqual(LOYALTY_DEFAULTS.tiers);
    const duplicate = sanitizeLoyaltyConfig({
      tiers: [
        { name: 'MEMBER', minLifetimePoints: 0 },
        { name: 'VIP', minLifetimePoints: 100 },
        { name: 'VIP', minLifetimePoints: 5000 },
      ],
    });
    expect(duplicate.tiers).toEqual(LOYALTY_DEFAULTS.tiers);
    // Partial ladders are a supported admin choice and pass through.
    const partial = sanitizeLoyaltyConfig({
      tiers: [{ name: 'VIP', minLifetimePoints: 5000 }],
    });
    expect(partial.tiers).toEqual([{ name: 'VIP', minLifetimePoints: 5000 }]);
  });

  it('DEFECT: equal thresholds resolve to the highest rank regardless of order', () => {
    const tiers = [
      { name: 'REGULAR' as const, minLifetimePoints: 1000 },
      { name: 'VIP' as const, minLifetimePoints: 1000 },
      { name: 'MEMBER' as const, minLifetimePoints: 0 },
    ];
    expect(tierForLifetime(1000, tiers)).toBe('VIP');
    expect(tierForLifetime(999, tiers)).toBe('MEMBER');
  });

  it('DEFECT: pointsToNextReward is 0 at an exact redemption block', async () => {
    const prisma: Rec = {
      loyaltyAccount: {
        findUnique: jest.fn(async () => ({
          id: 'la1', userId: 'u1', pointsBalance: 500,
          lifetimePoints: 500, tier: 'MEMBER',
        })),
      },
      siteSetting: { findUnique: jest.fn(async () => null) },
    };
    const out = await new LoyaltyService(prisma as never).myAccount('u1');
    expect(out.redeemableValueCents).toBe(2500);
    expect(out.pointsToNextReward).toBe(0);
  });

  it('DEFECT: admin cannot save an inverted tier ladder', async () => {
    const prisma: Rec = {
      siteSetting: {
        findUnique: jest.fn(async () => null),
        upsert: jest.fn(async () => ({})),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const service = new LoyaltyService(prisma as never);
    await expect(service.adminUpdateConfig({
      tiers: [
        { name: 'MEMBER', minLifetimePoints: 5000 },
        { name: 'REGULAR', minLifetimePoints: 1000 },
        { name: 'VIP', minLifetimePoints: 0 },
      ],
    } as never, 'admin1')).rejects.toThrow(/tier/i);
    expect((prisma.siteSetting as Rec).upsert).not.toHaveBeenCalled();
  });
});

describe('round10 gift scheduled delivery', () => {
  function giftService(prisma: Rec, email: Rec = { send: jest.fn(async () => ({})) }) {
    return new GiftCardsService(
      prisma as never,
      { get: jest.fn(() => 'test-secret-at-least-32-characters-long') } as never,
      email as never, {} as never,
    );
  }

  it('DEFECT: expired card is never (re)delivered with a fresh secret', async () => {
    const card: Rec = {
      id: 'gc1', code: 'EO-GIFT-1000', status: 'ACTIVE', balanceCents: 5000,
      initialAmountCents: 5000, scheduledAt: new Date(Date.now() - 86400_000),
      expiresAt: new Date(Date.now() - 1000), deliveryMethod: 'EMAIL_SCHEDULED',
      recipientEmail: 'r@example.com', buyerEmail: 'b@example.com',
    };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'gc1' }]),
      giftCard: {
        findUnique: jest.fn(async () => card),
        update: jest.fn(async () => card),
      },
      giftCardDelivery: {
        findFirst: jest.fn(async () => ({ id: 'd1', status: 'SCHEDULED' })),
        update: jest.fn(async () => ({})),
        create: jest.fn(async () => ({ id: 'd1' })),
      },
    };
    const email = { send: jest.fn(async () => ({})) };
    const service = giftService({ $transaction: txOf(tx) }, email);
    await expect(service.deliverWithFreshSecret('gc1')).resolves.toBe(false);
    expect((tx.giftCard as Rec).update).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });

  it('DEFECT: deliverDue drains oldest scheduled first (no starvation)', async () => {
    const findMany = jest.fn(async (_args: Rec) => []);
    const service = giftService({ giftCardDelivery: { findMany } });
    await service.deliverDue(new Date());
    const arg = findMany.mock.calls[0]![0] as Rec;
    expect(JSON.stringify(arg.orderBy)).toContain('scheduledAt');
  });

  it('DEFECT: scheduledAt with a non-scheduled method / absurd horizon is rejected', async () => {
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      giftCardDesign: { findMany: jest.fn(async () => []) },
    };
    const service = giftService(prisma);
    await expect(service.createOrder({
      amountCents: 5000, deliveryMethod: 'EMAIL_NOW',
      scheduledAt: future(30).toISOString(),
      recipientEmail: 'r@example.com', buyerEmail: 'b@example.com',
      senderName: 'S',
    } as never)).rejects.toThrow(/scheduledAt/i);
    await expect(service.createOrder({
      amountCents: 5000, deliveryMethod: 'EMAIL_SCHEDULED',
      scheduledAt: future(3650).toISOString(),
      recipientEmail: 'r@example.com', buyerEmail: 'b@example.com',
      senderName: 'S',
    } as never)).rejects.toThrow(/scheduledAt/i);
  });
});

describe('round10 order status transitions / completion earn', () => {
  it('DEFECT: completion earn uses configured tier thresholds, not hardcoded 1000/5000', async () => {
    const order: Rec = {
      id: 'o1', code: 'EO-ORD-1000-AB12', type: 'PICKUP', status: 'READY',
      paymentStatus: 'PAID', refundStatus: null, guestName: 'Guest',
      guestPhone: '+15551234567', guestEmail: null, items: [],
      subtotalCents: 10000, discountCents: 0, taxRateMilliPercent: 0,
      taxCents: 0, deliveryFeeCents: 0, tipCents: 0,
      giftCardAppliedCents: 0, giftCardId: null, pointsRedeemed: 0,
      pointsValueCents: 0, totalCents: 10000, loyaltyPointsEarned: 0,
      commissionableBaseCents: 10000, userId: 'u1', promoCodeId: null,
      scheduledFor: null, promisedAt: null, prepMinutes: 15,
      pickupCode: '1234', driverName: null, deliveryAddress: null,
      allergyNote: null, customerNote: null, cancelReason: null,
      placedAt: new Date(), acceptedAt: null, readyAt: new Date(),
      completedAt: null, cancelledAt: null, version: 1,
    };
    const loyaltyUpdate = jest.fn(async () => ({}));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'o1', pointsBalance: 0, lifetimePoints: 90 }]),
      order: {
        findUnique: jest.fn(async () => ({ ...order })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: jest.fn(async () => ({
          ...order, status: 'COLLECTED', completedAt: new Date(),
        })),
      },
      loyaltyAccount: {
        findUnique: jest.fn(async () => ({ id: 'la1', userId: 'u1' })),
        update: loyaltyUpdate,
      },
      loyaltyTransaction: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
      },
      outboxEvent: { create: jest.fn(async () => ({})) },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      location: {
        findFirst: jest.fn(async () => ({
          id: 'loc1', slug: 'main', name: 'Main', timezone: 'America/New_York',
          settings: null,
        })),
      },
      taxConfiguration: { findFirst: jest.fn(async () => null) },
      siteSetting: {
        findUnique: jest.fn(async ({ where }: { where: Rec }) => (
          where.key === 'loyalty.config'
            ? {
              value: {
                earnPointsPerDollar: 1, redeemPoints: 500, redeemValueCents: 2500,
                tiers: [
                  { name: 'MEMBER', minLifetimePoints: 0 },
                  { name: 'REGULAR', minLifetimePoints: 100 },
                  { name: 'VIP', minLifetimePoints: 200 },
                ],
              },
            }
            : null
        )),
      },
    };
    const service = new OrdersService(
      prisma as never, {} as never, { get: jest.fn(() => 'x') } as never,
    );
    // Earns 100 pts: lifetime 90 -> 190. Configured REGULAR at 100;
    // hardcoded ladder would leave MEMBER until 1000.
    await service.changeStatus('o1', { status: 'COLLECTED' } as never, 'admin1');
    expect(loyaltyUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ tier: 'REGULAR', lifetimePoints: 190 }),
    }));
  });
});

describe('round10 reservation no-show / complete side effects', () => {
  it('DEFECT: completed/no-show/hold-expired/seated events have notification handlers', () => {
    for (const eventType of [
      'reservation.completed', 'reservation.no_show',
      'reservation.hold_expired', 'waitlist.seated',
    ]) {
      const mapping = EVENT_NOTIFICATIONS[eventType];
      expect(mapping).toBeDefined();
      expect(DEFAULT_TEMPLATES[mapping!.templateKey]).toBeDefined();
    }
  });

  it('DEFECT: loyalty earn events are handled (reservation earn actually grants)', async () => {
    const handlers = new Map<string, (e: Rec) => Promise<void>>();
    const outbox = {
      registerHandler: jest.fn((type: string, fn: (e: Rec) => Promise<void>) => {
        handlers.set(type, fn);
      }),
    };
    const jobs = { register: jest.fn() };
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'la1' }]),
      $executeRaw: jest.fn(async () => 1),
      loyaltyAccount: {
        findUnique: jest.fn(async () => ({
          id: 'la1', userId: 'u1', pointsBalance: 100,
          lifetimePoints: 100, tier: 'MEMBER',
        })),
        findUniqueOrThrow: jest.fn(async () => ({
          id: 'la1', userId: 'u1', pointsBalance: 100,
          lifetimePoints: 100, tier: 'MEMBER',
        })),
        update: jest.fn(async () => ({})),
        create: jest.fn(async () => ({})),
      },
      loyaltyTransaction: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
      },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      loyaltyAccount: {
        findUnique: jest.fn(async () => ({
          id: 'la1', userId: 'u1', pointsBalance: 100,
          lifetimePoints: 100, tier: 'MEMBER',
        })),
      },
      siteSetting: { findUnique: jest.fn(async () => null) },
      // Round 50B: earn handler DB-derives recipient + basis
      // (payload userId/depositCreditCents ignored).
      reservation: {
        findUnique: jest.fn(async () => ({ status: 'COMPLETED', userId: 'u1' })),
      },
      payment: {
        findMany: jest.fn(async () => [{ amountCents: 15000, refunds: [] }]),
      },
      outboxEvent: { findMany: jest.fn(async () => []) },
    };
    const service = new (LoyaltyService as never as new (
      ...args: unknown[]
    ) => LoyaltyService)(prisma, jobs, outbox);
    service.onModuleInit();
    expect(handlers.has('loyalty.earn_reservation')).toBe(true);
    expect(handlers.has('loyalty.earn_order')).toBe(true);
    await handlers.get('loyalty.earn_reservation')!({
      id: 'e1', aggregateType: 'Reservation', aggregateId: 'r1',
      eventType: 'loyalty.earn_reservation',
      payload: { reservationId: 'r1', userId: 'u1', depositCreditCents: 15000 },
    });
    expect((tx.loyaltyTransaction as Rec).create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'EARN_RESERVATION', points: 150, reservationId: 'r1',
        }),
      }),
    );
  });

  function adminFakes(status: string, credit: number, priorForfeit = 0) {
    const row: Rec = {
      id: 'r1', code: 'EO-RES-1000-AB12', status, version: 1,
      guestName: 'Jane', guestPhone: '+12125550123',
      guestEmail: 'jane@example.com', partySize: 6, userId: 'u1',
      date: future(1), time: '19:00', startsAt: future(1),
      endsAt: future(1), durationMinutes: 105, areaId: 'a1',
      area: { slug: 'chefs-counter', name: "Chef's Counter" },
      reservationTables: [], occasion: null, allergyNote: null,
      guestNote: null, depositRequiredCents: 15000,
      depositStatus: 'DEPOSIT_HELD', holdExpiresAt: null,
      locationId: 'loc1', seatedAt: new Date(), completedAt: null,
      cancelledAt: null, cancelReason: null, noShowAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    };
    const updateMany = jest.fn(async (_args: Rec) => ({ count: 1 }));
    const tx: Rec = {
      reservation: {
        findUnique: jest.fn(async () => row),
        updateMany,
        findUniqueOrThrow: jest.fn(async () => row),
      },
      reservationTable: { updateMany: jest.fn(async () => ({ count: 1 })) },
      reservationStatusHistory: { create: jest.fn(async () => ({})) },
      outboxEvent: {
        deleteMany: jest.fn(async () => ({ count: 0 })),
        create: jest.fn(async () => ({})),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const prisma: Rec = { $transaction: txOf(tx) };
    const enqueued: Rec[] = [];
    const outbox = {
      enqueue: jest.fn(async (_tx: unknown, params: Rec) => { enqueued.push(params); }),
    };
    const context = {
      lockReservationRow: jest.fn(async () => true),
      contextForReservation: jest.fn(async () => ({
        location: { id: 'loc1', slug: 'main', timezone: 'America/New_York' },
        policy: { graceMinutes: 15 },
        freeCancelHours: 24, noShowFeeCents: 0, noShowForfeitsDeposit: true,
      })),
    };
    const deposit = {
      depositCreditCents: jest.fn(async () => credit),
      forfeitedCents: jest.fn(async () => priorForfeit),
      enqueueForfeit: jest.fn(async () => undefined),
      enqueueDepositRefund: jest.fn(async () => 'evt1'),
      attemptDepositRefund: jest.fn(async () => ({ refunds: [], refundPending: false })),
    };
    const service = new ReservationsAdminService(
      prisma as never, outbox as never, context as never,
      deposit as never, {} as never, { warn: jest.fn() } as never,
    );
    return { service, updateMany, enqueued, row };
  }

  it('DEFECT: COMPLETED applies deposit credit (not DEPOSIT_HELD forever) + earn event enqueued', async () => {
    const { service, updateMany, enqueued } = adminFakes('SEATED', 15000);
    await service.changeStatus('r1', { status: 'COMPLETED' } as never, 'admin1');
    const data = (updateMany.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.depositStatus).toBe('PAID');
    const earn = enqueued.find((e) => e.eventType === 'loyalty.earn_reservation');
    expect(earn).toBeDefined();
    // Round 51B: ids only — the handler DB-derives the earn basis
    // (round 50B), so depositCreditCents no longer rides along.
    expect(earn!.payload).toEqual({ reservationId: 'r1' });
  });

  it('DEFECT: NO_SHOW with prior modify-forfeit and no credit left reads DEPOSIT_FORFEITED', async () => {
    const { service, updateMany } = adminFakes('CONFIRMED', 0, 15000);
    // startsAt is tomorrow; manager override with reason.
    await service.changeStatus('r1', {
      status: 'NO_SHOW', managerOverride: true, reason: 'guest called',
    } as never, 'admin1');
    const data = (updateMany.mock.calls[0]![0] as Rec).data as Rec;
    expect(data.depositStatus).toBe('DEPOSIT_FORFEITED');
  });
});
