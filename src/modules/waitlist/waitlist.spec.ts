import { quotedWait } from './waitlist.service';
import { WAITLIST_TRANSITIONS, canTransition } from '../../common/utils/state-machine.util';

describe('waitlist quoted wait', () => {
  it('front of queue quotes around the live walk-in wait', () => {
    expect(quotedWait(1, 25)).toEqual({ minMinutes: 20, maxMinutes: 30 });
  });

  it('position 4 with a 25-minute base quotes 35–45 (design canon)', () => {
    expect(quotedWait(4, 25)).toEqual({ minMinutes: 35, maxMinutes: 45 });
  });

  it('never quotes a fake-exact or zero wait', () => {
    const q = quotedWait(1, 0);
    expect(q.minMinutes).toBeGreaterThanOrEqual(5);
    expect(q.maxMinutes).toBeGreaterThan(q.minMinutes);
  });
});

describe('waitlist state machine', () => {
  it('notify -> claim -> seat, expiry from notified, no resurrection', () => {
    expect(canTransition(WAITLIST_TRANSITIONS, 'WAITING', 'NOTIFIED')).toBe(true);
    expect(canTransition(WAITLIST_TRANSITIONS, 'NOTIFIED', 'CLAIMED')).toBe(true);
    expect(canTransition(WAITLIST_TRANSITIONS, 'CLAIMED', 'SEATED')).toBe(true);
    expect(canTransition(WAITLIST_TRANSITIONS, 'NOTIFIED', 'EXPIRED')).toBe(true);
    expect(canTransition(WAITLIST_TRANSITIONS, 'EXPIRED', 'WAITING')).toBe(false);
    expect(canTransition(WAITLIST_TRANSITIONS, 'SEATED', 'LEFT')).toBe(false);
  });
});
