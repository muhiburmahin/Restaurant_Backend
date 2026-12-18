import {
  DEFAULT_POLICY,
  assignBestFit,
  depositForParty,
  evaluateCancellation,
  generateSlots,
  localTimeOf,
  zonedTimeToUtc,
  type CombinationCandidate,
  type TableCandidate,
} from './reservation-engine';
import { RESERVATION_TRANSITIONS, canTransition } from '../../common/utils/state-machine.util';

describe('DST-safe wall-clock conversion (America/New_York)', () => {
  it('spring forward 2026-03-08: 02:30 does not exist', () => {
    const conv = zonedTimeToUtc('2026-03-08', '02:30');
    expect(conv.exists).toBe(false);
  });

  it('spring forward: 01:30 EST and 03:30 EDT are one hour apart in UTC', () => {
    const before = zonedTimeToUtc('2026-03-08', '01:30');
    const after = zonedTimeToUtc('2026-03-08', '03:30');
    expect(before.exists).toBe(true);
    expect(after.exists).toBe(true);
    expect(before.utc.toISOString()).toBe('2026-03-08T06:30:00.000Z');
    expect(after.utc.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('fall back 2026-11-01: 01:30 is ambiguous and resolves to first (EDT) occurrence', () => {
    const conv = zonedTimeToUtc('2026-11-01', '01:30');
    expect(conv.exists).toBe(true);
    expect(conv.ambiguous).toBe(true);
    expect(conv.utc.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(localTimeOf(conv.utc)).toBe('01:30');
  });

  it('fall back: 00:30 EDT to 02:30 EST spans three UTC hours', () => {
    const a = zonedTimeToUtc('2026-11-01', '00:30');
    const b = zonedTimeToUtc('2026-11-01', '02:30');
    expect(b.utc.getTime() - a.utc.getTime()).toBe(3 * 3_600_000);
  });

  it('ordinary winter/summer evenings convert with EST/EDT offsets', () => {
    expect(zonedTimeToUtc('2026-01-15', '19:30').utc.toISOString()).toBe(
      '2026-01-16T00:30:00.000Z',
    );
    expect(zonedTimeToUtc('2026-07-15', '19:30').utc.toISOString()).toBe(
      '2026-07-15T23:30:00.000Z',
    );
  });
});

describe('slot generation', () => {
  const dinner = [
    {
      name: 'Dinner', startTime: '17:00', lastSeatingTime: '22:30',
      slotIntervalMinutes: 15, durationMinutes: 105, maxCoversPerSlot: null,
    },
  ];

  it('generates 15-minute seatings 17:00–22:30 inclusive', () => {
    const slots = generateSlots('2026-12-19', dinner);
    expect(slots).toHaveLength(23);
    expect(slots[0]!.time).toBe('17:00');
    expect(slots[slots.length - 1]!.time).toBe('22:30');
    expect(slots[0]!.endsAt.getTime() - slots[0]!.startsAt.getTime()).toBe(105 * 60_000);
  });

  it('skips DST-gap times instead of duplicating the shifted slot', () => {
    const slots = generateSlots('2026-03-08', [
      {
        name: 'Late', startTime: '00:00', lastSeatingTime: '04:00',
        slotIntervalMinutes: 30, durationMinutes: 60, maxCoversPerSlot: null,
      },
    ]);
    const times = slots.map((s) => s.time);
    expect(times).not.toContain('02:00');
    expect(times).not.toContain('02:30');
    expect(new Set(slots.map((s) => s.startsAt.getTime())).size).toBe(slots.length);
  });

  it('fall-back day keeps one slot per wall time, UTC-ordered', () => {
    const slots = generateSlots('2026-11-01', [
      {
        name: 'Late', startTime: '00:00', lastSeatingTime: '03:00',
        slotIntervalMinutes: 60, durationMinutes: 60, maxCoversPerSlot: null,
      },
    ]);
    expect(slots.map((s) => s.time)).toEqual(['00:00', '01:00', '02:00', '03:00']);
    const starts = slots.map((s) => s.startsAt.getTime());
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
  });
});

describe('deposit rule', () => {
  it('no deposit for a party of 2 in the dining room', () => {
    expect(depositForParty(2, 'dining-room', false, DEFAULT_POLICY)).toBe(0);
  });
  it('$25/guest for parties of 6+', () => {
    expect(depositForParty(6, 'dining-room', false, DEFAULT_POLICY)).toBe(15000);
    expect(depositForParty(8, 'patio', false, DEFAULT_POLICY)).toBe(20000);
  });
  it("Chef's Counter always requires the deposit, even for 2", () => {
    expect(depositForParty(2, 'chefs-counter', true, DEFAULT_POLICY)).toBe(5000);
    expect(depositForParty(2, 'chefs-counter', false, DEFAULT_POLICY)).toBe(5000);
  });
  it('party of 5 in the bar pays no deposit', () => {
    expect(depositForParty(5, 'bar', false, DEFAULT_POLICY)).toBe(0);
  });
});

describe('cancellation policy', () => {
  const startsAt = new Date('2026-12-20T00:30:00.000Z');
  it('free cancellation at exactly 24h before, full refund', () => {
    const ev = evaluateCancellation({
      now: new Date(startsAt.getTime() - 24 * 3_600_000),
      startsAt, freeCancelHours: 24, depositPaidCents: 15000,
    });
    expect(ev.freeCancellation).toBe(true);
    expect(ev.refundableCents).toBe(15000);
    expect(ev.forfeitCents).toBe(0);
  });
  it('inside 24h the deposit is forfeited', () => {
    const ev = evaluateCancellation({
      now: new Date(startsAt.getTime() - 23 * 3_600_000),
      startsAt, freeCancelHours: 24, depositPaidCents: 15000,
    });
    expect(ev.freeCancellation).toBe(false);
    expect(ev.forfeitCents).toBe(15000);
    expect(ev.refundableCents).toBe(0);
  });
});

const table = (
  id: string, label: string, seats: number, areaSlug = 'dining-room', areaSortOrder = 1,
): TableCandidate => ({
  id, label, seats, minSeats: 1, maxSeats: seats, isCombinable: true,
  areaId: `area-${areaSlug}`, areaSlug, areaSortOrder,
});

describe('best-fit table assignment', () => {
  const tables = [
    table('t1', 'T1', 2), table('t2', 'T2', 2), table('t3', 'T3', 4),
    table('t4', 'T4', 4), table('t5', 'T5', 6), table('t6', 'T6', 8),
    table('c1', 'C1', 8, 'chefs-counter', 4),
  ];
  const combos: CombinationCandidate[] = [
    { id: 'combo-1', name: 'T3 + T4', areaId: 'area-dining-room', minParty: 7, maxParty: 8, memberTableIds: ['t3', 't4'] },
  ];

  it('party of 2 gets a 2-top, not the 8-top', () => {
    const a = assignBestFit({ partySize: 2, tables, combinations: combos, busyTableIds: new Set() });
    expect(a?.tableIds).toEqual(['t1']);
    expect(a?.waste).toBe(0);
  });

  it('party of 5 gets the 6-top', () => {
    const a = assignBestFit({ partySize: 5, tables, combinations: combos, busyTableIds: new Set() });
    expect(a?.tableIds).toEqual(['t5']);
  });

  it('busy tables are skipped; next best fit wins', () => {
    const a = assignBestFit({
      partySize: 2, tables, combinations: combos,
      busyTableIds: new Set(['t1', 't2']),
    });
    expect(a?.capacity).toBe(4);
  });

  it('uses a combination when no single table fits and it is free', () => {
    const a = assignBestFit({
      partySize: 8, tables, combinations: combos,
      busyTableIds: new Set(['t6', 'c1']),
    });
    expect(a?.combinationId).toBe('combo-1');
    expect(a?.tableIds.sort()).toEqual(['t3', 't4']);
  });

  it('combination is blocked when any member is busy', () => {
    const a = assignBestFit({
      partySize: 8, tables, combinations: combos,
      busyTableIds: new Set(['t6', 'c1', 't4']),
    });
    expect(a).toBeNull();
  });

  it("area restriction keeps a Chef's Counter booking at the counter", () => {
    const a = assignBestFit({
      partySize: 2, tables, combinations: combos,
      busyTableIds: new Set(), areaSlug: 'chefs-counter',
    });
    expect(a?.tableIds).toEqual(['c1']);
  });

  it('returns null when the room cannot seat the party (waitlist, not overbook)', () => {
    const a = assignBestFit({
      partySize: 8, tables, combinations: combos,
      busyTableIds: new Set(tables.map((t) => t.id)),
    });
    expect(a).toBeNull();
  });
});

describe('reservation state machine', () => {
  it('allows the happy path and rejects illegal jumps', () => {
    expect(canTransition(RESERVATION_TRANSITIONS, 'PENDING', 'CONFIRMED')).toBe(true);
    expect(canTransition(RESERVATION_TRANSITIONS, 'CONFIRMED', 'SEATED')).toBe(true);
    expect(canTransition(RESERVATION_TRANSITIONS, 'SEATED', 'COMPLETED')).toBe(true);
    expect(canTransition(RESERVATION_TRANSITIONS, 'CONFIRMED', 'NO_SHOW')).toBe(true);
    expect(canTransition(RESERVATION_TRANSITIONS, 'COMPLETED', 'SEATED')).toBe(false);
    expect(canTransition(RESERVATION_TRANSITIONS, 'CANCELLED', 'CONFIRMED')).toBe(false);
    expect(canTransition(RESERVATION_TRANSITIONS, 'SEATED', 'CANCELLED')).toBe(false);
  });
});
