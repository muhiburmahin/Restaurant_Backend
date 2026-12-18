import { computeOpenStatus, type OpeningHourRow, type SpecialDateRow } from './open-status';

const TZ = 'America/New_York';

function weeklyHours(): OpeningHourRow[] {
  return Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    isClosed: false,
    venueOpen: '17:00',
    venueClose: '23:00',
    kitchenOpen: '17:00',
    kitchenClose: '22:00',
  }));
}

describe('computeOpenStatus yesterday special-date spill', () => {
  it('past-midnight spill follows yesterday special hours and message', () => {
    // Friday 2026-12-25 special: venue 17:00-02:00, kitchen until 01:00.
    // Saturday 2026-12-26 00:30 EST = 05:30Z: still open via spill,
    // even though Saturday regular hours end 23:00 Friday-side.
    const specials: SpecialDateRow[] = [
      {
        date: new Date('2026-12-25T00:00:00.000Z'),
        label: 'Christmas night',
        isClosed: false,
        venueOpen: '17:00',
        venueClose: '02:00',
        kitchenClose: '01:00',
        note: null,
      },
    ];
    const s = computeOpenStatus({
      now: new Date('2026-12-26T05:30:00Z'),
      timezone: TZ,
      hours: weeklyHours(),
      specialDates: specials,
    });
    expect(s.localDate).toBe('2026-12-26');
    expect(s.localTime).toBe('00:30');
    expect(s.isOpen).toBe(true);
    expect(s.kitchenOpen).toBe(true);
    expect(s.message).toContain('kitchen until 01:00');
  });

  it('spill kitchen-closed message uses yesterday venueClose', () => {
    const specials: SpecialDateRow[] = [
      {
        date: new Date('2026-12-25T00:00:00.000Z'),
        label: 'Christmas night',
        isClosed: false,
        venueOpen: '17:00',
        venueClose: '02:00',
        kitchenClose: '23:30',
        note: null,
      },
    ];
    const s = computeOpenStatus({
      now: new Date('2026-12-26T06:30:00Z'), // Sat 01:30 EST
      timezone: TZ,
      hours: weeklyHours(),
      specialDates: specials,
    });
    expect(s.status).toBe('KITCHEN_CLOSED');
    expect(s.message).toContain('bar until 02:00');
  });
});
