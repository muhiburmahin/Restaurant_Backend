/**
 * Round-5 timezone / DST / boundary adversarial tests.
 *
 * Business timezone America/New_York, storage UTC. Convention pinned
 * throughout: windows are [start, end) — an instant exactly AT a close /
 * expiry / deadline is already closed/expired — except where a policy
 * explicitly says otherwise (free cancellation AT the deadline is free;
 * promo validity includes both endpoint instants; last seating AT the
 * kitchen-close minute is bookable).
 *
 * Tests named DEFECT (round5-Tn) assert the correct invariant and fail
 * against the pre-fix code; the rest pin behaviour that already held.
 * No DB: Prisma is faked, following concurrency-round2.spec.ts patterns.
 */
import {
  computeServiceWindows,
  evaluateCancellation,
  evaluateModifyCancellation,
  generateSlots,
  isHoldExpired,
  localDateOf,
  localTimeOf,
  resolveSlot,
  zonedTimeToUtc,
  type ServiceWindow,
} from '../reservations/reservation-engine';
import {
  computeOpenStatus,
  type OpeningHourRow,
  type SpecialDateRow,
} from '../restaurant-config/open-status';
import { evaluatePromo, type PromoRow } from '../promotions/promo-validation';
import { giftCardExpiryDate, isGiftCardSpendable } from '../gift-cards/gift-card-money';
import { evaluateMenuAvailability } from '../menu/menu-availability';
import { bookedWhere, EventsService } from '../events/events.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { NotificationsService } from '../notifications/notifications.service';
import { OrdersService } from '../orders/orders.service';
import { WaitlistService } from '../waitlist/waitlist.service';
import { zonedMidnightUtc } from '../reports/date-range';

type Rec = Record<string, unknown>;
const txOf = (tx: Rec) => jest.fn(async (cb: (t: Rec) => Promise<unknown>) => cb(tx));
const TZ = 'America/New_York';

// 2026 DST: spring forward Sun 2026-03-08 02:00 EST -> 03:00 EDT;
// fall back Sun 2026-11-01 02:00 EDT -> 01:00 EST (01:xx repeats).

function window(
  name: string, startTime: string, lastSeatingTime: string,
  interval = 30, duration = 105,
): ServiceWindow {
  return {
    name, startTime, lastSeatingTime,
    slotIntervalMinutes: interval, durationMinutes: duration,
    maxCoversPerSlot: null,
  };
}

// ------------------------------------------------------------ DST slots
describe('reservation slots across DST (America/New_York)', () => {
  it('spring-forward morning: gap wall times are skipped, UTC stays continuous', () => {
    const slots = generateSlots('2026-03-08', [window('Brunch', '00:00', '04:00')]);
    expect(slots.map((s) => s.time)).toEqual([
      '00:00', '00:30', '01:00', '01:30', '03:00', '03:30', '04:00',
    ]);
    // 01:30 EST = 06:30Z, next slot 03:00 EDT = 07:00Z: no phantom hour.
    expect(slots.map((s) => s.startsAt.toISOString())).toEqual([
      '2026-03-08T05:00:00.000Z', '2026-03-08T05:30:00.000Z',
      '2026-03-08T06:00:00.000Z', '2026-03-08T06:30:00.000Z',
      '2026-03-08T07:00:00.000Z', '2026-03-08T07:30:00.000Z',
      '2026-03-08T08:00:00.000Z',
    ]);
  });

  it('spring-forward eve past-midnight service ends at the gap, never duplicates', () => {
    // Sat 2026-03-07 dinner, last seating 02:30 — that wall time never
    // occurs on 2026-03-08, so 01:30 EST is the last real seating.
    const slots = generateSlots('2026-03-07', [window('Dinner', '23:00', '02:30')]);
    expect(slots.map((s) => s.time)).toEqual([
      '23:00', '23:30', '00:00', '00:30', '01:00', '01:30',
    ]);
    expect(slots[slots.length - 1]!.startsAt.toISOString()).toBe('2026-03-08T06:30:00.000Z');
  });

  it('fall-back morning: one slot per wall time, first (EDT) occurrence', () => {
    const slots = generateSlots('2026-11-01', [window('Brunch', '00:00', '03:00')]);
    expect(slots.map((s) => s.time)).toEqual([
      '00:00', '00:30', '01:00', '01:30', '02:00', '02:30', '03:00',
    ]);
    // 01:30 EDT = 05:30Z; 02:00 EST = 07:00Z (the repeated hour is not
    // double-sold). UTC order is still strictly increasing.
    expect(slots.map((s) => s.startsAt.toISOString())).toEqual([
      '2026-11-01T04:00:00.000Z', '2026-11-01T04:30:00.000Z',
      '2026-11-01T05:00:00.000Z', '2026-11-01T05:30:00.000Z',
      '2026-11-01T07:00:00.000Z', '2026-11-01T07:30:00.000Z',
      '2026-11-01T08:00:00.000Z',
    ]);
    const conv = zonedTimeToUtc('2026-11-01', '01:30');
    expect(conv).toMatchObject({ exists: true, ambiguous: true });
    expect(zonedTimeToUtc('2026-03-08', '02:30').exists).toBe(false);
  });

  it('fall-back eve past-midnight: 01:30 seating is the EDT copy, ends after fallback', () => {
    const slots = generateSlots('2026-10-31', [window('Dinner', '23:30', '01:30')]);
    const last = slots[slots.length - 1]!;
    expect(last.time).toBe('01:30');
    expect(last.startsAt.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    // 105 elapsed minutes later the wall clock reads 02:15 EST.
    expect(last.endsAt.toISOString()).toBe('2026-11-01T07:15:00.000Z');
    expect(localTimeOf(last.endsAt, TZ)).toBe('02:15');
  });

  it('past-midnight slot resolves under yesterday service date', () => {
    const resolved = resolveSlot({
      date: '2026-12-20', time: '00:30', timeZone: TZ,
      windowsByServiceDate: new Map([
        ['2026-12-20', [window('Dinner', '17:00', '22:00')]],
        ['2026-12-19', [window('Dinner', '17:00', '00:30')]],
      ]),
    });
    expect(resolved?.serviceDate).toBe('2026-12-19');
    expect(resolved?.slot.startsAt.toISOString()).toBe('2026-12-20T05:30:00.000Z');
    expect(localDateOf(resolved!.slot.startsAt, TZ)).toBe('2026-12-20');
    // Same instant requested by SERVICE date (as availability
    // advertises it under Dec 19) resolves identically.
    const byServiceDate = resolveSlot({
      date: '2026-12-19', time: '00:30', timeZone: TZ,
      windowsByServiceDate: new Map([
        ['2026-12-19', [window('Dinner', '17:00', '00:30')]],
        ['2026-12-18', [window('Dinner', '17:00', '00:30')]],
      ]),
    });
    expect(byServiceDate?.serviceDate).toBe('2026-12-19');
    expect(byServiceDate?.slot.startsAt.toISOString()).toBe('2026-12-20T05:30:00.000Z');
  });

  it('DEFECT (round5-T1): resolveSlot must not match yesterday EVENING by time string', () => {
    // Guest asks 2026-12-20 23:30. Dec 20 last seating is 22:00; Dec 19
    // offered 23:30. Matching on HH:MM alone books them a day early.
    const resolved = resolveSlot({
      date: '2026-12-20', time: '23:30', timeZone: TZ,
      windowsByServiceDate: new Map([
        ['2026-12-20', [window('Dinner', '17:00', '22:00')]],
        ['2026-12-19', [window('Dinner', '17:00', '23:30')]],
      ]),
    });
    expect(resolved).toBeNull();
  });

  it('report day boundaries: spring day is 23h, fall day is 25h', () => {
    const spring = zonedMidnightUtc('2026-03-09').getTime()
      - zonedMidnightUtc('2026-03-08').getTime();
    const fall = zonedMidnightUtc('2026-11-02').getTime()
      - zonedMidnightUtc('2026-11-01').getTime();
    expect(spring).toBe(23 * 3_600_000);
    expect(fall).toBe(25 * 3_600_000);
  });
});

// ------------------------------------------- special-hours intersection
describe('special-hours intersection with service periods', () => {
  const opening = {
    isClosed: false, venueOpen: '17:00', venueClose: '23:00',
    kitchenOpen: '17:00', kitchenClose: '22:00',
  };
  const periods = [
    {
      name: 'Lunch', startTime: '11:00', endTime: '15:00',
      lastSeatingTime: '14:30', slotIntervalMinutes: 30,
      defaultDurationMinutes: 90, maxCoversPerSlot: null,
    },
    {
      name: 'Dinner', startTime: '17:00', endTime: '23:00',
      lastSeatingTime: '21:30', slotIntervalMinutes: 30,
      defaultDurationMinutes: 105, maxCoversPerSlot: null,
    },
  ];
  const policy = { slotIntervalMinutes: 15, defaultDurationMinutes: 105 };

  it('special early close caps every period; special open admits lunch', () => {
    const { windows } = computeServiceWindows({
      special: {
        isClosed: false, label: 'Christmas Eve', venueOpen: '12:00',
        venueClose: '20:00', kitchenClose: '19:00',
      },
      opening, periods, policy,
    });
    expect(windows.map((w) => [w.name, w.startTime, w.lastSeatingTime])).toEqual([
      ['Lunch', '12:00', '14:30'],
      ['Dinner', '17:00', '19:00'],
    ]);
  });

  it('special kitchenClose alone caps last seating at exactly that minute', () => {
    const { windows } = computeServiceWindows({
      special: {
        isClosed: false, label: 'Kitchen early', venueOpen: null,
        venueClose: null, kitchenClose: '20:00',
      },
      opening, periods, policy,
    });
    expect(windows.map((w) => [w.name, w.startTime, w.lastSeatingTime])).toEqual([
      ['Dinner', '17:00', '20:00'],
    ]);
    const slots = generateSlots('2026-12-24', windows);
    expect(slots[slots.length - 1]!.time).toBe('20:00');
  });

  it('non-closed special reopens a closed weekday; bare label does not', () => {
    const closedMonday = { ...opening, isClosed: true, venueOpen: null, venueClose: null, kitchenOpen: null, kitchenClose: null };
    const reopened = computeServiceWindows({
      special: {
        isClosed: false, label: 'Holiday Monday', venueOpen: '12:00',
        venueClose: '20:00', kitchenClose: '19:00',
      },
      opening: closedMonday, periods, policy,
    });
    expect(reopened.windows.length).toBeGreaterThan(0);
    const bare = computeServiceWindows({
      special: {
        isClosed: false, label: 'Note only', venueOpen: null,
        venueClose: null, kitchenClose: null,
      },
      opening: closedMonday, periods, policy,
    });
    expect(bare.windows).toEqual([]);
  });

  it('overnight special: kitchenClose 01:00 caps past-midnight last seating', () => {
    const { windows } = computeServiceWindows({
      special: {
        isClosed: false, label: 'New Year', venueOpen: '17:00',
        venueClose: '02:00', kitchenClose: '01:00',
      },
      opening,
      periods: [{
        name: 'Dinner', startTime: '17:00', endTime: '02:00',
        lastSeatingTime: '01:30', slotIntervalMinutes: 30,
        defaultDurationMinutes: 105, maxCoversPerSlot: null,
      }],
      policy,
    });
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({ startTime: '17:00', lastSeatingTime: '01:00' });
    const slots = generateSlots('2026-12-31', windows);
    expect(slots[slots.length - 1]!.startsAt.toISOString()).toBe('2027-01-01T06:00:00.000Z');
  });
});

// ------------------------------------------------ open status / spill
describe('open status: past-midnight attribution + DST kitchen close', () => {
  function hours(over: Partial<OpeningHourRow> = {}): OpeningHourRow[] {
    return Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek, isClosed: false, venueOpen: '17:00', venueClose: '02:00',
      kitchenOpen: '17:00', kitchenClose: '01:00', ...over,
    }));
  }
  const statusAt = (iso: string, h = hours(), specials: SpecialDateRow[] = []) =>
    computeOpenStatus({ now: new Date(iso), timezone: TZ, hours: h, specialDates: specials });

  it('DEFECT (round5-T2): today overnight window must not mask yesterday early close', () => {
    // Friday special closes 23:00; Saturday regular runs 17:00-02:00.
    // Saturday 01:00 belongs to Friday night: closed.
    const specials: SpecialDateRow[] = [{
      date: new Date('2026-12-25T00:00:00.000Z'), label: 'Christmas',
      isClosed: false, venueOpen: '17:00', venueClose: '23:00',
      kitchenClose: '22:00', note: null,
    }];
    const s = statusAt('2026-12-26T06:00:00Z', hours(), specials); // Sat 01:00 EST
    expect(s.localTime).toBe('01:00');
    expect(s.status).toBe('CLOSED');
    expect(s.kitchenOpen).toBe(false);
  });

  it('DEFECT (round5-T2b): yesterday kitchen spill counts even if today venue already open', () => {
    // Today (Sat) venue 00:00-23:00, kitchen 11:00-22:00; Friday
    // kitchen spills to 01:00. Sat 00:30 kitchen is open via Friday.
    const h = hours().map((row) => (row.dayOfWeek === 6
      ? { ...row, venueOpen: '00:00', venueClose: '23:00', kitchenOpen: '11:00', kitchenClose: '22:00' }
      : row));
    const s = statusAt('2026-12-26T05:30:00Z', h); // Sat 00:30 EST
    expect(s.isOpen).toBe(true);
    expect(s.kitchenOpen).toBe(true);
    expect(s.status).toBe('OPEN');
  });

  it('kitchen close instant is exclusive on both DST nights', () => {
    // Spring eve: kitchen until 01:00 EST Sun = 06:00Z; venue to 02:00
    // (gap) so at 03:00 EDT = 07:00Z the venue is closed.
    expect(statusAt('2026-03-08T05:59:00Z').kitchenOpen).toBe(true); // 00:59 EST
    expect(statusAt('2026-03-08T06:00:00Z').status).toBe('KITCHEN_CLOSED'); // 01:00 EST
    expect(statusAt('2026-03-08T07:00:00Z').status).toBe('CLOSED'); // 03:00 EDT
    // Fall eve: kitchen until 01:00 (first copy EDT = 05:00Z); the
    // repeated 01:xx EST hour does not reopen the kitchen.
    expect(statusAt('2026-11-01T04:59:00Z').kitchenOpen).toBe(true); // 00:59 EDT
    expect(statusAt('2026-11-01T05:00:00Z').kitchenOpen).toBe(false); // 01:00 EDT
    expect(statusAt('2026-11-01T06:30:00Z').kitchenOpen).toBe(false); // 01:30 EST
    expect(statusAt('2026-11-01T06:30:00Z').isOpen).toBe(true); // bar to 02:00 EST
    expect(statusAt('2026-11-01T07:00:00Z').status).toBe('CLOSED'); // 02:00 EST
  });

  it('menu overnight availability: start inclusive, end exclusive, prev-day spill', () => {
    const item = {
      status: 'LIVE', availableDays: [5], availableFrom: '22:00',
      availableTo: '02:00', schedules: [],
    };
    // Friday = 5, Saturday = 6.
    expect(evaluateMenuAvailability(item, { dayOfWeek: 5, minutes: 21 * 60 + 59 }).availableNow).toBe(false);
    expect(evaluateMenuAvailability(item, { dayOfWeek: 5, minutes: 22 * 60 }).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, { dayOfWeek: 6, minutes: 119 }).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, { dayOfWeek: 6, minutes: 120 }).availableNow).toBe(false);
    expect(evaluateMenuAvailability(item, { dayOfWeek: 6, minutes: 22 * 60 }).availableNow).toBe(false);
  });
});

// ------------------------------------------------------ deposit cutoff
describe('deposit free-cancel boundary (exactly at cutoff)', () => {
  const startsAt = new Date('2026-12-20T00:00:00.000Z'); // Sat 19:00 EST
  const deadline = new Date(startsAt.getTime() - 24 * 3_600_000);

  it('cancel AT the deadline is free; 1ms after forfeits in full', () => {
    const at = evaluateCancellation({
      now: deadline, startsAt, freeCancelHours: 24, depositPaidCents: 15000,
    });
    expect(at.freeCancellation).toBe(true);
    expect(at.refundableCents).toBe(15000);
    expect(at.forfeitCents).toBe(0);
    const after = evaluateCancellation({
      now: new Date(deadline.getTime() + 1), startsAt,
      freeCancelHours: 24, depositPaidCents: 15000,
    });
    expect(after.freeCancellation).toBe(false);
    expect(after.forfeitCents).toBe(15000);
    expect(after.refundableCents).toBe(0);
  });

  it('modify AT the deadline forfeits nothing; 1ms after, a move forfeits', () => {
    const base = {
      originalStartsAt: startsAt,
      newStartsAt: new Date(startsAt.getTime() + 3_600_000),
      originalPartySize: 6, newPartySize: 6,
      freeCancelHours: 24, depositPaidCents: 15000,
    };
    expect(evaluateModifyCancellation({ ...base, now: deadline }))
      .toMatchObject({ insideFreeCancelWindow: false, forfeitCents: 0, creditCents: 15000 });
    expect(evaluateModifyCancellation({ ...base, now: new Date(deadline.getTime() + 1) }))
      .toMatchObject({ insideFreeCancelWindow: true, forfeitCents: 15000, creditCents: 0 });
  });

  it('freeCancelHours are elapsed hours across DST, not wall-clock hours', () => {
    // Sun 2026-03-08 17:00 EDT = 21:00Z. 24 elapsed hours earlier is
    // Sat 16:00 EST (21:00Z), not Sat 17:00 EST.
    const springStart = zonedTimeToUtc('2026-03-08', '17:00').utc;
    const ev = evaluateCancellation({
      now: new Date('2026-03-07T21:00:00.000Z'), startsAt: springStart,
      freeCancelHours: 24, depositPaidCents: 100,
    });
    expect(ev.freeCancelDeadline.toISOString()).toBe('2026-03-07T21:00:00.000Z');
    expect(localTimeOf(ev.freeCancelDeadline, TZ)).toBe('16:00');
    expect(ev.freeCancellation).toBe(true);
    // Fall: Sun 2026-11-01 17:00 EST = 22:00Z; deadline Sat 18:00 EDT.
    const fallStart = zonedTimeToUtc('2026-11-01', '17:00').utc;
    const ev2 = evaluateCancellation({
      now: new Date('2026-10-31T22:00:00.001Z'), startsAt: fallStart,
      freeCancelHours: 24, depositPaidCents: 100,
    });
    expect(localTimeOf(ev2.freeCancelDeadline, TZ)).toBe('18:00');
    expect(ev2.freeCancellation).toBe(false);
  });

  it('deposit hold expiry: AT holdExpiresAt is expired', () => {
    const holdExpiresAt = new Date('2026-12-19T12:15:00.000Z');
    const row = { status: 'PENDING', holdExpiresAt, createdAt: new Date('2026-12-19T12:00:00.000Z') };
    expect(isHoldExpired(row, new Date(holdExpiresAt.getTime() - 1), 15)).toBe(false);
    expect(isHoldExpired(row, holdExpiresAt, 15)).toBe(true);
  });
});

// ------------------------------------------------------------ promo
describe('promo validity window boundaries', () => {
  const promo: PromoRow = {
    code: 'NYE', type: 'PERCENT', percentOff: 10, amountOffCents: null,
    minSubtotalCents: 0, maxDiscountCents: null,
    startsAt: new Date('2026-12-31T05:00:00.000Z'), // Dec 31 00:00 EST
    endsAt: new Date('2027-01-01T04:59:59.000Z'), // Dec 31 23:59:59 EST
    usageLimit: null, usedCount: 0, isActive: true, deletedAt: null,
  };
  const at = (iso: string) => evaluatePromo(promo, { subtotalCents: 10000 }, new Date(iso));

  it('both endpoint instants are valid; 1ms outside is not', () => {
    expect(at('2026-12-31T04:59:59.999Z')).toMatchObject({ valid: false, reason: 'NOT_STARTED' });
    expect(at('2026-12-31T05:00:00.000Z').valid).toBe(true);
    expect(at('2027-01-01T04:59:59.000Z').valid).toBe(true);
    expect(at('2027-01-01T04:59:59.001Z')).toMatchObject({ valid: false, reason: 'EXPIRED' });
  });

  it('DEFECT (round5-T3): promo messages name the New York date, not the UTC date', () => {
    const expired = at('2027-01-02T00:00:00.000Z');
    if (!expired.valid) expect(expired.message).toContain('2026-12-31');
    const notStarted = at('2026-12-01T00:00:00.000Z');
    if (!notStarted.valid) expect(notStarted.message).toContain('2026-12-31');
  });
});

// --------------------------------------------------------- gift cards
describe('gift-card expiry / scheduled-delivery boundaries', () => {
  const now = new Date('2026-12-31T05:00:00.000Z'); // Dec 31 00:00 EST
  const card = {
    status: 'ACTIVE', balanceCents: 5000, codeHash: 'hash',
    scheduledAt: null as Date | null, expiresAt: null as Date | null,
  };

  it('spendable 1ms before expiry, not AT expiry', () => {
    expect(isGiftCardSpendable({ ...card, expiresAt: new Date(now.getTime() + 1) }, now)).toBe(true);
    expect(isGiftCardSpendable({ ...card, expiresAt: now }, now)).toBe(false);
  });

  it('scheduled card becomes spendable AT scheduledAt, not 1ms before', () => {
    expect(isGiftCardSpendable({ ...card, scheduledAt: now }, now)).toBe(true);
    expect(isGiftCardSpendable({ ...card, scheduledAt: new Date(now.getTime() + 1) }, now)).toBe(false);
  });

  it('DEFECT (round5-T14): expiryMonths are calendar months in NY wall time, not 30.44-day approximations', () => {
    // Month-end clamp: Jan 31 + 1 month = Feb 28 (2026) / Feb 29 (2028).
    expect(giftCardExpiryDate(new Date('2026-01-31T17:00:00.000Z'), 1).toISOString())
      .toBe('2026-02-28T17:00:00.000Z'); // Feb 28 12:00 EST
    expect(giftCardExpiryDate(new Date('2028-01-31T17:00:00.000Z'), 1).toISOString())
      .toBe('2028-02-29T17:00:00.000Z');
    // Leap-day issue + 12 months clamps to Feb 28.
    expect(giftCardExpiryDate(new Date('2028-02-29T17:00:00.000Z'), 12).toISOString())
      .toBe('2029-02-28T17:00:00.000Z');
    // Wall time preserved across DST: Mar 7 12:00 EST + 1 month is
    // Apr 7 12:00 EDT (16:00Z), not Apr 7 13:00 EDT / a 30.44d offset.
    expect(giftCardExpiryDate(new Date('2026-03-07T17:00:00.000Z'), 1).toISOString())
      .toBe('2026-04-07T16:00:00.000Z');
    // Expiry landing in the spring-forward gap shifts forward past it
    // (guest-favourable), never back into an earlier expiry.
    expect(giftCardExpiryDate(new Date('2026-02-08T07:30:00.000Z'), 1).toISOString())
      .toBe('2026-03-08T07:30:00.000Z'); // Mar 8 03:30 EDT (02:30 never occurs)
    // The expiry clock starts at delivery: callers pass scheduledAt as
    // the base for scheduled cards, so a card delivered in 11 months
    // still gets its full validity window.
    expect(giftCardExpiryDate(new Date('2027-12-25T05:00:00.000Z'), 12).toISOString())
      .toBe('2028-12-25T05:00:00.000Z');
  });
});

// ------------------------------------------------------------- loyalty
describe('loyalty birthday-reward year boundaries (no points-expiry policy exists)', () => {
  function loyaltyFakes(birthday: Date, prior: Rec | null) {
    const account = {
      id: 'la1', userId: 'u1', pointsBalance: 100,
      lifetimePoints: 100, tier: 'MEMBER',
    };
    const create = jest.fn(async () => ({}));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: 'la1' }]),
      loyaltyAccount: {
        findUniqueOrThrow: jest.fn(async () => account),
        update: jest.fn(async () => account),
      },
      loyaltyTransaction: {
        // Emulate the Prisma predicate the service actually sends.
        findFirst: jest.fn(async ({ where }: { where: Rec }) => {
          if (!prior) return null;
          const createdAt = where.createdAt as { gte?: Date } | undefined;
          if (createdAt?.gte && (prior.createdAt as Date) < createdAt.gte) return null;
          if (typeof where.reason === 'string' && prior.reason !== where.reason) return null;
          return prior;
        }),
        create,
      },
    };
    const prisma: Rec = {
      siteSetting: { findUnique: jest.fn(async () => null) },
      // Round 37C: month/day filtered raw query; emulate its
      // predicate from the bound values (month, day, feb29, cursor).
      // Round 42C: also emulate the round-41C catch-up pairs inside
      // the Prisma.join fragment (bound after the first cursor), and
      // return birthMonth/birthDay like the real SELECT, so this
      // fake cannot pass for the wrong reason if catch-up regresses
      // (previously it ignored the catch-up dates entirely).
      $queryRaw: jest.fn(async (...args: unknown[]) => {
        const [, month, day, includeFeb29, cursorId, pastSql] = args as [
          unknown, number, number, boolean, string,
          { values: number[] } | undefined,
        ];
        if (cursorId) return [];
        const birthMonth = birthday.getUTCMonth() + 1;
        const birthDay = birthday.getUTCDate();
        const pastPairs: Array<[number, number]> = [];
        const values = pastSql?.values ?? [];
        for (let i = 0; i < values.length; i += 2) {
          pastPairs.push([values[i]!, values[i + 1]!]);
        }
        const matches =
          (birthMonth === month && birthDay === day)
          || (includeFeb29 && birthMonth === 2 && birthDay === 29)
          || pastPairs.some(
            ([pm, pd]) => birthMonth === pm && birthDay === pd,
          );
        return matches
          ? [{ id: 'prof-1', userId: 'u1', birthMonth, birthDay }]
          : [];
      }),
      loyaltyAccount: { findUnique: jest.fn(async () => account) },
      // Round 55C: page already-rewarded pre-check fake.
      loyaltyTransaction: {
        findMany: jest.fn(async ({ where }: { where: Rec }) => {
          if (!prior) return [];
          const reasons = (where.reason as Rec).in as string[];
          return reasons.includes(prior.reason as string)
            ? [{ reason: prior.reason, account: { userId: 'u1' } }]
            : [];
        }),
      },
      $transaction: txOf(tx),
    };
    return { create, service: new LoyaltyService(prisma as never) };
  }

  it('DEFECT (round5-T4): Dec-31 evening grant (Jan-1 UTC) must not block next year', async () => {
    // 2026 reward granted Dec 31 20:00 EST = 2027-01-01T01:00Z. A
    // dedupe window of "createdAt >= Jan 1 UTC of the NY year" then
    // matches that row all through 2027 and the 2027 reward is lost.
    const { service } = loyaltyFakes(new Date('1990-12-31T00:00:00.000Z'), {
      createdAt: new Date('2027-01-01T01:00:00.000Z'),
      reason: 'Birthday reward 2026',
    });
    const out = await service.grantBirthdayRewards(new Date('2027-12-31T17:00:00.000Z'));
    expect(out.granted).toBe(1);
  });

  it('same-year reward is still granted only once', async () => {
    const { service, create } = loyaltyFakes(new Date('1990-12-31T00:00:00.000Z'), {
      createdAt: new Date('2027-12-31T06:00:00.000Z'),
      reason: 'Birthday reward 2027',
    });
    const out = await service.grantBirthdayRewards(new Date('2027-12-31T17:00:00.000Z'));
    expect(out.granted).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });

  it('DEFECT (round5-T5): Feb-29 members get a reward in non-leap years (Mar 1)', async () => {
    const { service } = loyaltyFakes(new Date('2000-02-29T00:00:00.000Z'), null);
    const out = await service.grantBirthdayRewards(new Date('2027-03-01T17:00:00.000Z'));
    expect(out.granted).toBe(1);
  });

  it('Feb-29 members are rewarded on Feb 29 in leap years; Mar 1 grants only as 41C catch-up', async () => {
    const leap = loyaltyFakes(new Date('2000-02-29T00:00:00.000Z'), null);
    expect((await leap.service.grantBirthdayRewards(new Date('2028-02-29T17:00:00.000Z'))).granted).toBe(1);
    // Round 42C correction: this used to expect 0 on Mar 1 of a leap
    // year, but that passed only because the fake ignored the
    // round-41C catch-up window. Real semantics: a Mar-1 run covers
    // Feb 29 as a catch-up date, so a member missed on the day is
    // granted (deduped per year if already rewarded on Feb 29).
    // Full catch-up coverage: birthday-catchup-round41c.spec.ts.
    const mar1 = loyaltyFakes(new Date('2000-02-29T00:00:00.000Z'), null);
    expect((await mar1.service.grantBirthdayRewards(new Date('2028-03-01T17:00:00.000Z'))).granted).toBe(1);
    // Bounded: Mar 8 is 8 days after Feb 29 — outside the window.
    const mar8 = loyaltyFakes(new Date('2000-02-29T00:00:00.000Z'), null);
    expect((await mar8.service.grantBirthdayRewards(new Date('2028-03-08T17:00:00.000Z'))).granted).toBe(0);
  });
});

// --------------------------------------------------- order kitchen cutoff
describe('order kitchen cutoff', () => {
  // Weekly: Fri 17:00-02:00 (kitchen to 01:30), Sat 11:00-22:00
  // (kitchen to 21:30), Mon closed, other days 17:00-23:00 / 22:00.
  function weekly(): OpeningHourRow[] {
    return Array.from({ length: 7 }, (_, dayOfWeek) => {
      if (dayOfWeek === 1) {
        return { dayOfWeek, isClosed: true, venueOpen: null, venueClose: null, kitchenOpen: null, kitchenClose: null };
      }
      if (dayOfWeek === 5) {
        return { dayOfWeek, isClosed: false, venueOpen: '17:00', venueClose: '02:00', kitchenOpen: '17:00', kitchenClose: '01:30' };
      }
      if (dayOfWeek === 6) {
        return { dayOfWeek, isClosed: false, venueOpen: '11:00', venueClose: '22:00', kitchenOpen: '11:00', kitchenClose: '21:30' };
      }
      return { dayOfWeek, isClosed: false, venueOpen: '17:00', venueClose: '23:00', kitchenOpen: '17:00', kitchenClose: '22:00' };
    });
  }

  function kitchenFakes(specials: Rec[] = []) {
    const rows = weekly();
    const tx: Rec = {
      openingHour: {
        findMany: jest.fn(async () => rows),
        findUnique: jest.fn(async ({ where }: { where: Rec }) => {
          const dow = (where.locationId_dayOfWeek as Rec).dayOfWeek as number;
          return rows.find((r) => r.dayOfWeek === dow) ?? null;
        }),
      },
      specialDate: {
        findMany: jest.fn(async () => specials),
        findFirst: jest.fn(async ({ where }: { where: Rec }) => {
          const date = (where.date as Date).toISOString().slice(0, 10);
          return specials.find(
            (s) => (s.date as Date).toISOString().slice(0, 10) === date,
          ) ?? null;
        }),
      },
    };
    const service = new OrdersService(
      {} as never, {} as never,
      { get: jest.fn(() => 'test-secret') } as never,
      { enqueue: jest.fn(async () => undefined) } as never,
    );
    const ctx = { location: { id: 'loc1', slug: 'flagship', name: 'E&O', timezone: TZ } };
    const check = (iso: string) =>
      (service as unknown as Rec & {
        assertKitchenOpenAt: (t: Rec, c: Rec, w: Date) => Promise<void>;
      }).assertKitchenOpenAt(tx, ctx as Rec, new Date(iso));
    return { check };
  }

  it('DEFECT (round5-T6): order AT kitchen close (and 30s after) is refused', async () => {
    const { check } = kitchenFakes();
    // Tue 2026-01-06 kitchen 17:00-22:00 EST.
    await expect(check('2026-01-07T02:59:59.000Z')).resolves.toBeUndefined(); // 21:59:59
    await expect(check('2026-01-07T03:00:00.000Z')).rejects.toThrow(/kitchen/i); // 22:00:00
    await expect(check('2026-01-07T03:00:30.000Z')).rejects.toThrow(/kitchen/i); // 22:00:30
    await expect(check('2026-01-06T22:00:00.000Z')).resolves.toBeUndefined(); // 17:00 open
    await expect(check('2026-01-06T21:59:59.000Z')).rejects.toThrow(/kitchen/i); // 16:59:59
  });

  it('DEFECT (round5-T7): past-midnight order follows yesterday kitchen hours', async () => {
    const { check } = kitchenFakes();
    // Sat 2026-01-10 01:00 EST: Friday kitchen spills to 01:30, even
    // though Saturday kitchen does not open until 11:00.
    await expect(check('2026-01-10T06:00:00.000Z')).resolves.toBeUndefined();
    await expect(check('2026-01-10T06:29:59.000Z')).resolves.toBeUndefined(); // 01:29:59
    await expect(check('2026-01-10T06:30:00.000Z')).rejects.toThrow(/kitchen/i); // 01:30 close
  });

  it('DEFECT (round5-T8): special date reopens closed weekday for orders; early kitchen close caps', async () => {
    const reopen = kitchenFakes([{
      locationId: 'loc1', date: new Date('2026-01-05T00:00:00.000Z'), // Monday
      label: 'Holiday Monday', isClosed: false,
      venueOpen: '12:00', venueClose: '20:00', kitchenClose: '19:00', note: null,
    }]);
    await expect(reopen.check('2026-01-05T18:00:00.000Z')).resolves.toBeUndefined(); // Mon 13:00
    await expect(reopen.check('2026-01-06T00:00:00.000Z')).rejects.toThrow(/kitchen/i); // Mon 19:00 close
  });

  it('DEFECT (round5-T9): ASAP order while kitchen is closed is refused, not just scheduled', async () => {
    jest.useFakeTimers({ now: new Date('2026-01-06T20:00:00.000Z') }); // Tue 15:00 EST
    try {
      const rows = weekly();
      const orderCreate = jest.fn(async ({ data }: { data: Rec }) => ({
        ...data, id: 'ord1', items: [], placedAt: new Date(),
        refundStatus: null, loyaltyPointsEarned: 0, pickupCode: null,
        createdAt: new Date(), updatedAt: new Date(),
      }));
      const tx: Rec = {
        $executeRaw: jest.fn(async () => 1),
        $queryRaw: jest.fn(async () => [{ next: 1000 }]),
        location: {
          findFirst: jest.fn(async () => ({
            id: 'loc1', slug: 'flagship', name: 'E&O', timezone: TZ, settings: null,
          })),
        },
        taxConfiguration: { findFirst: jest.fn(async () => null) },
        siteSetting: { findUnique: jest.fn(async () => null) },
        menuItem: {
          findMany: jest.fn(async () => [{
            id: 'item1', name: 'Soup', status: 'LIVE', deletedAt: null,
            dineInOnly: false, orderableFor: ['PICKUP'], priceCents: 1000,
            prepMinutes: 10, availableDays: [], availableFrom: null,
            availableTo: null, variants: [], modifierGroups: [],
            itemModifierGroups: [], availabilitySchedules: [],
            category: { isActive: true, deletedAt: null, menuSection: null },
            menuSection: null,
          }]),
        },
        openingHour: { findMany: jest.fn(async () => rows) },
        specialDate: { findMany: jest.fn(async () => []) },
        order: { create: orderCreate },
      };
      const prisma: Rec = { ...tx, $transaction: txOf(tx) };
      const service = new OrdersService(
        prisma as never, {} as never,
        { get: jest.fn(() => 'test-secret') } as never,
        { enqueue: jest.fn(async () => undefined) } as never,
      );
      await expect(service.create({
        type: 'PICKUP', paymentMethod: 'PAY_AT_PICKUP',
        guestName: 'Jane', guestPhone: '+12125550123',
        items: [{ menuItemId: 'item1', quantity: 1 }],
      } as never)).rejects.toThrow(/kitchen/i);
      expect(orderCreate).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

// --------------------------------------------------------- waitlist hold
describe('waitlist hold expiry boundary', () => {
  const policyRows = [{
    locationId: 'loc1', isActive: true, waitlistHoldMinutes: 10,
    waitlistExtensionMinutes: 5, defaultDurationMinutes: 105,
    updatedAt: new Date(),
  }];
  function waitlistFakes(entry: Rec) {
    const tx: Rec = {
      $queryRaw: jest.fn(async () => [{ id: entry.id }]),
      waitlistEntry: {
        findUnique: jest.fn(async () => entry),
        findUniqueOrThrow: jest.fn(async () => ({ ...entry, status: 'CLAIMED' })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      reservationPolicy: { findMany: jest.fn(async () => policyRows) },
    };
    const prisma: Rec = {
      $transaction: txOf(tx),
      waitlistEntry: {
        count: jest.fn(async () => 0),
        findMany: jest.fn(async () => []),
      },
      location: { findUnique: jest.fn(async () => ({ walkInWaitMinutes: 25 })) },
      outboxEvent: { findFirst: jest.fn(async () => null) },
    };
    return { prisma, service: new WaitlistService(prisma as never) };
  }
  const base: Rec = {
    id: 'w1', locationId: 'loc1', areaId: null, area: null, partySize: 2,
    guestName: 'Jane', guestPhone: '+12125550123', preferredWindow: 'ASAP',
    occasion: null, allergyNote: null, smsConsent: true,
    joinedAt: new Date('2026-01-06T23:00:00.000Z'),
    notifiedAt: new Date('2026-01-06T23:50:00.000Z'),
    claimedAt: null, seatedAt: null, status: 'NOTIFIED',
    holdExpiresAt: new Date('2026-01-07T00:00:00.000Z'),
  };

  it('DEFECT (round5-T10): claim AT holdExpiresAt is expired (extend/sweep already say so)', async () => {
    jest.useFakeTimers({ now: new Date('2026-01-07T00:00:00.000Z') });
    try {
      const { service } = waitlistFakes({ ...base });
      await expect(service.claim('w1', '+12125550123')).rejects.toThrow(/expired/i);
    } finally {
      jest.useRealTimers();
    }
  });

  it('claim 1ms before holdExpiresAt still works', async () => {
    jest.useFakeTimers({ now: new Date('2026-01-06T23:59:59.999Z') });
    try {
      const { service } = waitlistFakes({ ...base });
      await expect(service.claim('w1', '+12125550123')).resolves.toMatchObject({
        status: 'CLAIMED',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('DEFECT (round5-T10b): expiry sweep includes holds expiring exactly now', async () => {
    const { prisma, service } = waitlistFakes({ ...base });
    const now = new Date('2026-01-07T00:00:00.000Z');
    await service.expireStale(now);
    const where = ((prisma.waitlistEntry as Rec).findMany as jest.Mock)
      .mock.calls[0]![0].where as Rec;
    const holdArm = (where.OR as Rec[])[0]!;
    expect(holdArm.holdExpiresAt).toEqual({ lte: now });
  });
});

// ---------------------------------------------------------- event hold
describe('event hold expiry boundary', () => {
  it('bookedWhere: hold expiring exactly now no longer holds seats', () => {
    const now = new Date('2026-01-07T00:00:00.000Z');
    const where = bookedWhere('evt1', undefined, now) as Rec;
    const pending = (where.OR as Rec[])[1]!;
    expect((pending.OR as Rec[])[0]).toEqual({ holdExpiresAt: { gt: now } });
  });

  it('DEFECT (round5-T11): payment landing after hold expiry must not confirm (seats may be resold)', async () => {
    const updateMany = jest.fn(async (_args: { where: Rec }) => ({ count: 0 }));
    const prisma: Rec = {
      // Round 49B: handler derives linkage/eligibility from the
      // payment row, not the payload ids.
      payment: {
        findUnique: jest.fn(async () => ({
          id: 'p1', purpose: 'EVENT_TICKET', status: 'PAID',
          eventBookingId: 'b1', enquiryId: null,
        })),
      },
      eventBooking: {
        updateMany,
        findUnique: jest.fn(async () => ({
          id: 'b1', status: 'PENDING_PAYMENT', paymentStatus: 'PAID',
        })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const service = new NotificationsService(
      prisma as never,
      { send: jest.fn(async () => ({ stubbed: true })) } as never,
      { send: jest.fn(async () => ({ stubbed: true })) } as never,
    );
    await service.handlePaymentSucceeded({ paymentId: 'p1', eventBookingId: 'b1' });
    const where = updateMany.mock.calls[0]![0].where as Rec;
    // CAS must repeat the live-hold predicate, not just the status.
    expect(JSON.stringify(where)).toContain('holdExpiresAt');
    expect(JSON.stringify(where)).toContain('"gt"');
  });

  it('DEFECT (round5-T12): hold deadline never extends past the event start', async () => {
    const startsAt = new Date(Date.now() + 5 * 60_000);
    const create = jest.fn(async ({ data }: { data: Rec }) => ({
      id: 'b1', code: data.code, ...data,
    }));
    const tx: Rec = {
      $queryRaw: jest.fn(async () => []),
      event: {
        findFirst: jest.fn(async () => ({
          id: 'evt1', title: 'Tasting', status: 'PUBLISHED', startsAt,
          capacity: 10, isFree: false,
          tiers: [{ id: 't1', priceCents: 5000, capacity: null, isActive: true, sortOrder: 0 }],
        })),
      },
      eventBooking: {
        aggregate: jest.fn(async () => ({ _sum: { quantity: 0 } })),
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
        paymentId: 'p1', clientSecret: 's', providerRef: 'r', stub: true,
      })),
    };
    const service = new EventsService(prisma as never, payments as never);
    const out = await service.book('evt1', {
      guestName: 'Jane', guestEmail: 'jane@example.com',
      guestPhone: '+12125550123', quantity: 2,
    });
    expect(new Date(out.holdExpiresAt!).getTime()).toBeLessThanOrEqual(startsAt.getTime());
  });
});

// ------------------------------------------------- notification rendering
describe('notification date/time rendering (UTC storage, NY display)', () => {
  it('DEFECT (round5-T13): reservation confirmation renders NY date/time, not UTC', async () => {
    const bodies: string[] = [];
    const prisma: Rec = {
      notificationTemplate: { findUnique: jest.fn(async () => null) },
      consentRecord: { findFirst: jest.fn(async () => null) },
      siteSetting: { findUnique: jest.fn(async () => null) },
      // Round 55B: recipient/code derive from the aggregate row.
      reservation: {
        findUnique: jest.fn(async () => ({
          guestName: 'Jane', guestEmail: 'jane@example.com',
          guestPhone: '+12125550123', userId: null, partySize: 2,
          code: 'EO-RES-1000-ABCD',
          date: new Date('2026-01-06T00:00:00.000Z'), time: '19:00',
          cancelReason: null,
        })),
      },
      notificationLog: {
        create: jest.fn(async ({ data }: { data: Rec }) => {
          bodies.push(String(data.body));
          return { id: 'n1', status: data.status };
        }),
      },
    };
    const service = new NotificationsService(
      prisma as never,
      { send: jest.fn(async () => ({ stubbed: true })) } as never,
      { send: jest.fn(async () => ({ stubbed: true })) } as never,
    );
    // Tue 2026-01-06 19:00 EST = 2026-01-07T00:00Z.
    await service.handleOutboxEvent('reservation.confirmed', 'Reservation', 'r1', {
      guestName: 'Jane', guestEmail: 'jane@example.com',
      guestPhone: '+12125550123', partySize: 2, code: 'EO-RES-1000-ABCD',
      startsAt: '2026-01-07T00:00:00.000Z',
    });
    expect(bodies.join('\n')).toContain('2026-01-06');
    expect(bodies.join('\n')).toContain('19:00');
    expect(bodies.join('\n')).not.toContain('2026-01-07');
  });
});
