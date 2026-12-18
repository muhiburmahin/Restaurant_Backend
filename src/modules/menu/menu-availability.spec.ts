import { evaluateMenuAvailability, type AvailabilityInput } from './menu-availability';

const base: AvailabilityInput = {
  status: 'LIVE',
  availableDays: [],
  availableFrom: null,
  availableTo: null,
  schedules: [],
};

// dayOfWeek: 0=Sun ... 5=Fri, 6=Sat. minutes since local midnight.
const at = (dayOfWeek: number, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return { dayOfWeek, minutes: (h ?? 0) * 60 + (m ?? 0) };
};

describe('evaluateMenuAvailability', () => {
  it('LIVE item with no restrictions is available', () => {
    expect(evaluateMenuAvailability(base, at(3, '12:00'))).toEqual({
      availableNow: true,
      soldOut: false,
      reason: 'AVAILABLE',
    });
  });

  it("86'd (SOLD_OUT) item is marked sold out and not available, even in-window", () => {
    const item = { ...base, status: 'SOLD_OUT' };
    expect(evaluateMenuAvailability(item, at(5, '19:00'))).toEqual({
      availableNow: false,
      soldOut: true,
      reason: 'SOLD_OUT',
    });
  });

  it('HIDDEN and ARCHIVED items are never available', () => {
    for (const status of ['HIDDEN', 'ARCHIVED']) {
      expect(evaluateMenuAvailability({ ...base, status }, at(5, '19:00')).reason).toBe('HIDDEN');
    }
  });

  it('availableDays restricts to listed weekdays (weekend brunch)', () => {
    const item = { ...base, availableDays: [0, 6] };
    expect(evaluateMenuAvailability(item, at(6, '11:00')).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, at(0, '11:00')).availableNow).toBe(true);
    const wednesday = evaluateMenuAvailability(item, at(3, '11:00'));
    expect(wednesday.availableNow).toBe(false);
    expect(wednesday.reason).toBe('OUTSIDE_SCHEDULE');
  });

  it('availableFrom/To window is start-inclusive, end-exclusive', () => {
    const item = { ...base, availableFrom: '17:00', availableTo: '22:00' };
    expect(evaluateMenuAvailability(item, at(2, '16:59')).availableNow).toBe(false);
    expect(evaluateMenuAvailability(item, at(2, '17:00')).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, at(2, '21:59')).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, at(2, '22:00')).availableNow).toBe(false);
  });

  it('overnight shorthand window spills past midnight into the next day', () => {
    // Friday late-night menu 22:00 -> 02:00.
    const item = {
      ...base,
      availableDays: [5],
      availableFrom: '22:00',
      availableTo: '02:00',
    };
    expect(evaluateMenuAvailability(item, at(5, '23:30')).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, at(6, '01:30')).availableNow).toBe(true); // spill
    expect(evaluateMenuAvailability(item, at(6, '02:00')).availableNow).toBe(false);
    expect(evaluateMenuAvailability(item, at(6, '23:30')).availableNow).toBe(false); // Sat not listed
    expect(evaluateMenuAvailability(item, at(5, '01:30')).availableNow).toBe(false); // Thu not listed
  });

  it('explicit schedules win over the shorthand fields', () => {
    const item: AvailabilityInput = {
      ...base,
      availableDays: [1], // Monday shorthand...
      schedules: [
        { dayOfWeek: 5, startTime: '17:00', endTime: '23:00', isActive: true },
      ],
    };
    // ...but the Friday schedule is authoritative.
    expect(evaluateMenuAvailability(item, at(5, '19:00')).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, at(1, '19:00')).availableNow).toBe(false);
  });

  it('inactive schedules are ignored, falling back to shorthand', () => {
    const item: AvailabilityInput = {
      ...base,
      schedules: [
        { dayOfWeek: 5, startTime: '17:00', endTime: '23:00', isActive: false },
      ],
    };
    expect(evaluateMenuAvailability(item, at(3, '12:00')).availableNow).toBe(true);
  });

  it('overnight schedule row matches evening and next-morning spill only', () => {
    const item: AvailabilityInput = {
      ...base,
      schedules: [
        { dayOfWeek: 5, startTime: '22:00', endTime: '02:00', isActive: true },
      ],
    };
    expect(evaluateMenuAvailability(item, at(5, '23:00')).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, at(6, '01:00')).availableNow).toBe(true);
    expect(evaluateMenuAvailability(item, at(5, '01:00')).availableNow).toBe(false);
    expect(evaluateMenuAvailability(item, at(6, '23:00')).availableNow).toBe(false);
  });
});
