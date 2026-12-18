import {
  DEFAULT_POLICY,
  computeServiceWindows,
  evaluateModifyCancellation,
  formatReservationCode,
  generateSlots,
  isHoldExpired,
  pickLocationPolicy,
  resolveSlot,
  sanitizePolicyJson,
  type ServicePeriodInput,
} from './reservation-engine';

const policy = {
  slotIntervalMinutes: DEFAULT_POLICY.slotIntervalMinutes,
  defaultDurationMinutes: DEFAULT_POLICY.defaultDurationMinutes,
};
const dinner: ServicePeriodInput = {
  name: 'Dinner', startTime: '17:00', endTime: '23:00',
  lastSeatingTime: '22:30', slotIntervalMinutes: 15,
  defaultDurationMinutes: 105, maxCoversPerSlot: null,
};
const opening = {
  isClosed: false, venueOpen: '17:00', venueClose: '23:00',
  kitchenOpen: '17:00', kitchenClose: '22:00',
};

describe('computeServiceWindows (special hours / closed / caps)', () => {
  it('special-date hours clip service periods', () => {
    const { windows } = computeServiceWindows({
      special: { isClosed: false, label: 'Early close', venueOpen: '12:00', venueClose: '20:00', kitchenClose: '19:00' },
      opening, periods: [dinner], policy,
    });
    expect(windows).toHaveLength(1);
    expect(windows[0]!.startTime).toBe('17:00');
    expect(windows[0]!.lastSeatingTime).toBe('19:00');
  });

  it('special kitchenClose alone caps last seating', () => {
    const { windows } = computeServiceWindows({
      special: { isClosed: false, label: 'Kitchen early', venueOpen: null, venueClose: null, kitchenClose: '20:00' },
      opening, periods: [dinner], policy,
    });
    expect(windows[0]!.lastSeatingTime).toBe('20:00');
  });

  it('closed weekday is closed even with service periods', () => {
    const { windows, closedReason } = computeServiceWindows({
      special: null,
      opening: { ...opening, isClosed: true, venueOpen: null, venueClose: null, kitchenOpen: null, kitchenClose: null },
      periods: [dinner], policy,
    });
    expect(windows).toEqual([]);
    expect(closedReason).toContain('Closed');
  });

  it('special closed date overrides periods', () => {
    const { windows } = computeServiceWindows({
      special: { isClosed: true, label: 'Christmas', venueOpen: null, venueClose: null, kitchenClose: null },
      opening, periods: [dinner], policy,
    });
    expect(windows).toEqual([]);
  });

  it('non-closed special date reopens a closed weekday, clipped', () => {
    const { windows } = computeServiceWindows({
      special: { isClosed: false, label: 'Holiday lunch', venueOpen: '12:00', venueClose: '20:00', kitchenClose: '19:00' },
      opening: { ...opening, isClosed: true },
      periods: [dinner], policy,
    });
    expect(windows[0]!.lastSeatingTime).toBe('19:00');
  });

  it('venueClose caps last seating even when kitchenClose is later', () => {
    const { windows } = computeServiceWindows({
      special: null,
      opening: { ...opening, venueClose: '22:00', kitchenClose: '23:00' },
      periods: [dinner], policy,
    });
    expect(windows[0]!.lastSeatingTime).toBe('22:00');
  });

  it('default last seating is period end minus buffer', () => {
    const { windows } = computeServiceWindows({
      special: null,
      opening: { ...opening, kitchenClose: '23:00' },
      periods: [{ ...dinner, lastSeatingTime: null }],
      policy,
    });
    expect(windows[0]!.lastSeatingTime).toBe('22:30');
  });

  it('no periods: kitchenClose is last seating; venue-only gets buffer', () => {
    expect(
      computeServiceWindows({ special: null, opening, periods: [], policy })
        .windows[0]!.lastSeatingTime,
    ).toBe('22:00');
    expect(
      computeServiceWindows({
        special: null,
        opening: { ...opening, kitchenClose: null },
        periods: [], policy,
      }).windows[0]!.lastSeatingTime,
    ).toBe('22:30');
  });

  it('midnight venueClose with morning opening does not close the day (seeded Saturday)', () => {
    const lunch: ServicePeriodInput = {
      name: 'Lunch', startTime: '11:00', endTime: '15:00',
      lastSeatingTime: '14:30', slotIntervalMinutes: 15,
      defaultDurationMinutes: 90, maxCoversPerSlot: null,
    };
    const { windows, closedReason } = computeServiceWindows({
      special: null,
      opening: {
        isClosed: false, venueOpen: '11:00', venueClose: '00:00',
        kitchenOpen: '11:00', kitchenClose: '23:00',
      },
      periods: [lunch, dinner], policy,
    });
    expect(closedReason).toBeNull();
    expect(windows.map((w) => [w.startTime, w.lastSeatingTime])).toEqual([
      ['11:00', '14:30'],
      ['17:00', '22:30'],
    ]);
  });

  it('overnight period keeps past-midnight last seating, capped by kitchen', () => {
    const { windows } = computeServiceWindows({
      special: null,
      opening: { isClosed: false, venueOpen: '17:00', venueClose: '02:00', kitchenOpen: '17:00', kitchenClose: '01:00' },
      periods: [{ ...dinner, endTime: '02:00', lastSeatingTime: '00:30' }],
      policy,
    });
    expect(windows[0]!.startTime).toBe('17:00');
    expect(windows[0]!.lastSeatingTime).toBe('00:30');
    const slots = generateSlots('2026-12-19', windows);
    const last = slots[slots.length - 1]!;
    expect(last.time).toBe('00:30');
    // 00:30 EST on 2026-12-20 = 05:30 UTC.
    expect(last.startsAt.toISOString()).toBe('2026-12-20T05:30:00.000Z');
  });
});

describe('overnight slot resolution (advertised = bookable)', () => {
  const windows = [
    {
      name: 'Dinner', startTime: '17:00', lastSeatingTime: '00:30',
      slotIntervalMinutes: 30, durationMinutes: 105, maxCoversPerSlot: null,
    },
  ];
  it('date D + 00:30 resolves to D service date, instant on D+1', () => {
    const resolved = resolveSlot({
      date: '2026-12-19', time: '00:30',
      windowsByServiceDate: new Map([
        ['2026-12-19', windows],
        ['2026-12-18', windows],
      ]),
      timeZone: 'America/New_York',
    });
    expect(resolved?.serviceDate).toBe('2026-12-19');
    expect(resolved?.slot.startsAt.toISOString()).toBe('2026-12-20T05:30:00.000Z');
  });

  it('early-morning spill is bookable under yesterday when today has no such slot', () => {
    const resolved = resolveSlot({
      date: '2026-12-20', time: '00:30',
      windowsByServiceDate: new Map([
        ['2026-12-20', []],
        ['2026-12-19', windows],
      ]),
      timeZone: 'America/New_York',
    });
    expect(resolved?.serviceDate).toBe('2026-12-19');
    expect(resolved?.slot.startsAt.toISOString()).toBe('2026-12-20T05:30:00.000Z');
  });
});

describe('policy selection + JSON clamping', () => {
  it('location policy wins over global regardless of row order', () => {
    const rows = [
      { locationId: null, id: 'global' },
      { locationId: 'loc-1', id: 'local' },
    ];
    expect(pickLocationPolicy(rows, 'loc-1')?.id).toBe('local');
    expect(pickLocationPolicy([...rows].reverse(), 'loc-1')?.id).toBe('local');
    expect(pickLocationPolicy(rows, 'loc-2')?.id).toBe('global');
  });

  it('sanitizePolicyJson clamps numbers and drops junk', () => {
    const out = sanitizePolicyJson({
      bookingWindowDays: 99999,
      minAdvanceMinutes: -5,
      depositPerGuestCents: 'lots',
      freeCancelHours: 48,
      depositAreas: ['chefs-counter', 42],
      evil: true,
    });
    expect(out.bookingWindowDays).toBe(365);
    expect(out.minAdvanceMinutes).toBe(0);
    expect(out.depositPerGuestCents).toBe(DEFAULT_POLICY.depositPerGuestCents);
    expect(out.freeCancelHours).toBe(48);
    expect(out.depositAreas).toEqual(['chefs-counter']);
    expect(out.evil).toBeUndefined();
  });
});

describe('cancellation evaluation on modify', () => {
  const originalStartsAt = new Date('2026-12-20T00:30:00.000Z');
  const inside = new Date(originalStartsAt.getTime() - 2 * 3_600_000);
  const outside = new Date(originalStartsAt.getTime() - 48 * 3_600_000);
  const base = {
    originalStartsAt, freeCancelHours: 24, depositPaidCents: 15000,
    originalPartySize: 6, newPartySize: 6,
  };

  it('moving inside the window forfeits the whole deposit', () => {
    const ev = evaluateModifyCancellation({
      ...base, now: inside,
      newStartsAt: new Date(originalStartsAt.getTime() + 86_400_000),
    });
    expect(ev.forfeitCents).toBe(15000);
    expect(ev.creditCents).toBe(0);
  });

  it('moving outside the window forfeits nothing', () => {
    const ev = evaluateModifyCancellation({
      ...base, now: outside,
      newStartsAt: new Date(originalStartsAt.getTime() + 86_400_000),
    });
    expect(ev.forfeitCents).toBe(0);
    expect(ev.creditCents).toBe(15000);
  });

  it('reducing party inside the window forfeits proportionally', () => {
    const ev = evaluateModifyCancellation({
      ...base, now: inside, newStartsAt: originalStartsAt, newPartySize: 4,
    });
    expect(ev.forfeitCents).toBe(5000);
    expect(ev.creditCents).toBe(10000);
  });

  it('note-only / same seating inside the window forfeits nothing', () => {
    const ev = evaluateModifyCancellation({
      ...base, now: inside, newStartsAt: originalStartsAt,
    });
    expect(ev.forfeitCents).toBe(0);
  });
});

describe('hold expiry + codes', () => {
  it('expiry keys to holdExpiresAt, not createdAt', () => {
    const createdAt = new Date('2026-12-19T12:00:00Z');
    const now = new Date('2026-12-19T12:20:00Z');
    // Created 20m ago but hold extended by a modify: not expired.
    expect(isHoldExpired(
      { status: 'PENDING', createdAt, holdExpiresAt: new Date('2026-12-19T12:30:00Z') },
      now, 15,
    )).toBe(false);
    expect(isHoldExpired(
      { status: 'PENDING', createdAt, holdExpiresAt: new Date('2026-12-19T12:15:00Z') },
      now, 15,
    )).toBe(true);
    expect(isHoldExpired(
      { status: 'CONFIRMED', createdAt, holdExpiresAt: new Date('2026-12-19T12:15:00Z') },
      now, 15,
    )).toBe(false);
  });

  it('code carries random suffix and overflow is guarded', () => {
    expect(formatReservationCode(1042, 'k7qx')).toBe('EO-RES-1042-K7QX');
    expect(formatReservationCode(1000, 'AB23')).toBe('EO-RES-1000-AB23');
    expect(() => formatReservationCode(10_000_000, 'AB23')).toThrow(/overflow/);
    expect(() => formatReservationCode(0, 'AB23')).toThrow(/overflow/);
  });
});
