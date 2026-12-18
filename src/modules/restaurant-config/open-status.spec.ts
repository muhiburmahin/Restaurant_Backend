import { computeOpenStatus, type OpeningHourRow, type SpecialDateRow } from './open-status';

const TZ = 'America/New_York';

/** Every day 17:00-23:00 venue, kitchen 17:00-22:00; Monday closed. */
function weeklyHours(): OpeningHourRow[] {
  return Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    isClosed: dayOfWeek === 1,
    venueOpen: dayOfWeek === 1 ? null : '17:00',
    venueClose: dayOfWeek === 1 ? null : '23:00',
    kitchenOpen: dayOfWeek === 1 ? null : '17:00',
    kitchenClose: dayOfWeek === 1 ? null : '22:00',
  }));
}

function statusAt(iso: string, specials: SpecialDateRow[] = [], hours = weeklyHours()) {
  return computeOpenStatus({ now: new Date(iso), timezone: TZ, hours, specialDates: specials });
}

describe('computeOpenStatus', () => {
  it('is open during venue + kitchen hours (Tue 18:00 EST = 23:00 UTC)', () => {
    const s = statusAt('2026-01-06T23:00:00Z'); // Tuesday
    expect(s.localTime).toBe('18:00');
    expect(s.dayOfWeek).toBe(2);
    expect(s.status).toBe('OPEN');
    expect(s.isOpen).toBe(true);
    expect(s.kitchenOpen).toBe(true);
  });

  it('reports kitchen closed while venue stays open (Tue 22:30 EST)', () => {
    const s = statusAt('2026-01-07T03:30:00Z');
    expect(s.localTime).toBe('22:30');
    expect(s.status).toBe('KITCHEN_CLOSED');
    expect(s.isOpen).toBe(true);
    expect(s.kitchenOpen).toBe(false);
  });

  it('is closed before opening and on the closed weekday (Monday)', () => {
    expect(statusAt('2026-01-06T20:00:00Z').status).toBe('CLOSED'); // Tue 15:00 EST
    const monday = statusAt('2026-01-05T23:00:00Z'); // Mon 18:00 EST
    expect(monday.dayOfWeek).toBe(1);
    expect(monday.status).toBe('CLOSED');
    expect(monday.message).toBe('Closed today');
  });

  it('opening instant is inclusive, closing instant exclusive', () => {
    expect(statusAt('2026-01-06T22:00:00Z').status).toBe('OPEN'); // 17:00 EST
    expect(statusAt('2026-01-07T04:00:00Z').status).toBe('CLOSED'); // 23:00 EST
  });

  describe('DST spring forward (2026-03-08, clocks jump 02:00 -> 03:00 EDT)', () => {
    it('17:00 local opening maps to 21:00 UTC after the jump, not 22:00', () => {
      // Saturday 2026-03-07 21:00Z = 16:00 EST -> still closed.
      expect(statusAt('2026-03-07T21:00:00Z').status).toBe('CLOSED');
      // Sunday 2026-03-08 21:00Z = 17:00 EDT -> open.
      const sunday = statusAt('2026-03-08T21:00:00Z');
      expect(sunday.localDate).toBe('2026-03-08');
      expect(sunday.localTime).toBe('17:00');
      expect(sunday.status).toBe('OPEN');
    });

    it('the skipped 02:00 hour never appears as local time', () => {
      // 06:30Z = 01:30 EST; 07:30Z = 03:30 EDT.
      expect(statusAt('2026-03-08T06:30:00Z').localTime).toBe('01:30');
      expect(statusAt('2026-03-08T07:30:00Z').localTime).toBe('03:30');
    });
  });

  describe('DST fall back (2026-11-01, clocks repeat 01:00 EST)', () => {
    it('17:00 local opening maps to 22:00 UTC after the fallback', () => {
      // Saturday 2026-10-31 21:00Z = 17:00 EDT -> open.
      expect(statusAt('2026-10-31T21:00:00Z').status).toBe('OPEN');
      // Sunday 2026-11-01 21:00Z = 16:00 EST -> closed; 22:00Z = 17:00 EST -> open.
      const sunday = statusAt('2026-11-01T21:00:00Z');
      expect(sunday.localDate).toBe('2026-11-01');
      expect(sunday.localTime).toBe('16:00');
      expect(sunday.status).toBe('CLOSED');
      expect(statusAt('2026-11-01T22:00:00Z').status).toBe('OPEN');
    });

    it('both copies of the repeated 01:00 hour read as 01:xx local', () => {
      expect(statusAt('2026-11-01T05:30:00Z').localTime).toBe('01:30'); // EDT copy
      expect(statusAt('2026-11-01T06:30:00Z').localTime).toBe('01:30'); // EST copy
    });
  });

  it('special date closure overrides weekly hours', () => {
    const specials: SpecialDateRow[] = [
      {
        date: new Date('2026-12-25T00:00:00.000Z'),
        label: 'Christmas Day',
        isClosed: true,
        venueOpen: null,
        venueClose: null,
        kitchenClose: null,
        note: null,
      },
    ];
    // Friday 2026-12-25 18:00 EST = 23:00Z.
    const s = statusAt('2026-12-25T23:00:00Z', specials);
    expect(s.status).toBe('CLOSED');
    expect(s.today.isSpecialDate).toBe(true);
    expect(s.message).toContain('Christmas Day');
  });

  it('special date with shorter hours overrides venue + kitchen close', () => {
    const specials: SpecialDateRow[] = [
      {
        date: new Date('2026-12-24T00:00:00.000Z'),
        label: 'Christmas Eve',
        isClosed: false,
        venueOpen: '12:00',
        venueClose: '20:00',
        kitchenClose: '19:00',
        note: null,
      },
    ];
    // Thu 2026-12-24 13:00 EST = 18:00Z -> open (weekly would be closed until 17:00).
    expect(statusAt('2026-12-24T18:00:00Z', specials).status).toBe('OPEN');
    // 19:30 EST = 00:30Z next day -> venue open, kitchen closed.
    expect(statusAt('2026-12-25T00:30:00Z', specials).status).toBe('KITCHEN_CLOSED');
    // 20:30 EST -> closed.
    expect(statusAt('2026-12-25T01:30:00Z', specials).status).toBe('CLOSED');
  });

  it('overnight window (17:00-02:00) spills into the next local date', () => {
    const hours = weeklyHours().map((h) =>
      h.dayOfWeek === 5
        ? { ...h, venueClose: '02:00', kitchenClose: '23:00' }
        : h,
    );
    // Saturday 2026-01-10 01:00 EST = 06:00Z: Friday night spill.
    const spill = statusAt('2026-01-10T06:00:00Z', [], hours);
    expect(spill.dayOfWeek).toBe(6);
    expect(spill.isOpen).toBe(true);
    expect(spill.kitchenOpen).toBe(false);
    expect(spill.status).toBe('KITCHEN_CLOSED');
    // Saturday 03:00 EST: spill over, Saturday not yet open.
    expect(statusAt('2026-01-10T08:00:00Z', [], hours).status).toBe('CLOSED');
  });
});
