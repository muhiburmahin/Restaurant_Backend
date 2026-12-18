/** Round 17C adversarial: table combinations, slot duration, party bounds. */
import { assignBestFit, generateSlots, type TableCandidate } from './reservation-engine';
import {
  availabilitySchema, createReservationSchema, modifyReservationSchema,
} from './reservations.validation';

const table = (id: string, seats: number): TableCandidate => ({
  id, label: id.toUpperCase(), seats, minSeats: 1, maxSeats: seats,
  isCombinable: true, areaId: 'a1', areaSlug: 'dining-room', areaSortOrder: 1,
});

describe('combination integrity', () => {
  it('a combination listing the same table twice does not double its capacity', () => {
    const a = assignBestFit({
      partySize: 8,
      tables: [table('t1', 4)],
      combinations: [{
        id: 'c1', name: 'T1+T1', areaId: 'a1', minParty: 5, maxParty: 8,
        memberTableIds: ['t1', 't1'],
      }],
      busyTableIds: new Set(),
    });
    expect(a).toBeNull();
  });
});

describe('slot duration sanitization', () => {
  const window = (durationMinutes: number) => [{
    name: 'Dinner', startTime: '17:00', lastSeatingTime: '17:00',
    slotIntervalMinutes: 15, durationMinutes, maxCoversPerSlot: null,
  }];

  it('negative duration never yields endsAt before startsAt', () => {
    const [slot] = generateSlots('2026-12-19', window(-30));
    expect(slot!.endsAt.getTime()).toBeGreaterThan(slot!.startsAt.getTime());
    expect(slot!.durationMinutes).toBeGreaterThanOrEqual(15);
  });

  it('absurd duration is clamped to the policy ceiling (600)', () => {
    const [slot] = generateSlots('2026-12-19', window(100_000));
    expect(slot!.durationMinutes).toBeLessThanOrEqual(600);
  });
});

describe('party-size schema bounds align with create (policy decides, not schema)', () => {
  it('availability and modify accept party sizes create accepts (up to 200)', () => {
    expect(availabilitySchema.safeParse({ date: '2027-01-01', partySize: 60 }).success).toBe(true);
    expect(modifyReservationSchema.safeParse({ phone: '+12125550123', partySize: 60 }).success).toBe(true);
  });

  it('whitespace-only guest name is rejected at create', () => {
    const r = createReservationSchema.safeParse({
      date: '2027-01-01', time: '19:00', partySize: 2,
      guestName: '   ', guestPhone: '+12125550123',
    });
    expect(r.success).toBe(false);
  });
});
