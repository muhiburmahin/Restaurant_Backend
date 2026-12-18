/**
 * Round 30C mutation survivor (events): seatsLeft off-by-one would
 * oversell one paid seat. Pin the exact boundary in the events
 * module itself (previously only asserted from reports/audit specs).
 */
import { seatsLeft } from './events-helpers';

describe('round30c seatsLeft boundary', () => {
  it('exact capacity leaves zero seats, one under leaves exactly one', () => {
    expect(seatsLeft(10, 10)).toBe(0);
    expect(seatsLeft(10, 9)).toBe(1);
    expect(seatsLeft(10, 0)).toBe(10);
    expect(seatsLeft(10, 11)).toBe(0);
    expect(seatsLeft(1, 1)).toBe(0);
  });
});
