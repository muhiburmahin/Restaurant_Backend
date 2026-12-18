import { csvSafeCell, toCsvRow } from '../../common/utils/security.util';
import { buildCsv, buildPdf } from '../exports/exports.service';
import { computeEstimate } from '../enquiries/enquiries.service';
import { seatsLeft } from '../events/events.service';
import { applyAdjustment, applyRedemption } from '../gift-cards/gift-cards.service';
import {
  pointsForSpend, redeemValueCents, tierForLifetime,
} from '../loyalty/loyalty.service';
import { aggregateRating, assertModerationReason } from '../reviews/reviews.service';
import { resolveRange, zonedMidnightUtc } from './date-range';
import { calculateRoi } from './roi';

describe('gift card ledger maths', () => {
  it('partial redemption keeps the remainder', () => {
    expect(applyRedemption(10000, 2500)).toEqual({
      balanceAfterCents: 7500, status: 'PARTIALLY_REDEEMED',
    });
  });
  it('multiple redemptions drain to exactly zero', () => {
    let balance = 10000;
    for (const amount of [3333, 3333, 3334]) {
      balance = applyRedemption(balance, amount).balanceAfterCents;
    }
    expect(balance).toBe(0);
    expect(applyRedemption(500, 500).status).toBe('FULLY_REDEEMED');
  });
  it('never goes negative', () => {
    expect(() => applyRedemption(1000, 1001)).toThrow(/cannot redeem/);
    expect(() => applyRedemption(1000, 0)).toThrow(/positive/);
    expect(() => applyAdjustment(1000, -1001)).toThrow(/below zero/);
    expect(applyAdjustment(1000, -1000)).toBe(0);
    expect(applyAdjustment(1000, 500)).toBe(1500);
  });
});

describe('loyalty earn/redeem', () => {
  it('earns 1 pt per whole $1', () => {
    expect(pointsForSpend(4599)).toBe(45);
    expect(pointsForSpend(99)).toBe(0);
    expect(pointsForSpend(10000)).toBe(100);
  });
  it('500 pts = $25, blocks only', () => {
    expect(redeemValueCents(500)).toBe(2500);
    expect(redeemValueCents(1000)).toBe(5000);
    expect(() => redeemValueCents(499)).toThrow(/blocks of 500/);
    expect(() => redeemValueCents(0)).toThrow(/positive/);
  });
  it('tiers follow lifetime points', () => {
    expect(tierForLifetime(100)).toBe('MEMBER');
    expect(tierForLifetime(1000)).toBe('REGULAR');
    expect(tierForLifetime(5000)).toBe('VIP');
  });
});

describe('enquiry estimator', () => {
  it('private dining: per-person × guests + add-ons + room fee, minimum shortfall, deposit', () => {
    const estimate = computeEstimate({
      guests: 20,
      perPersonCents: 6500,
      roomFeeCents: 20000,
      minimumSpendCents: 200000,
      depositPercent: 25,
      addOns: [
        { slug: 'bar', name: 'Bar package', priceCents: 2500, isPerPerson: true },
        { slug: 'cake', name: 'Cake', priceCents: 8000, isPerPerson: false },
      ],
    });
    // 6500*20=130000; add-ons 2500*20+8000=58000; room 20000 → 208000
    expect(estimate.foodAndBeverageCents).toBe(130000);
    expect(estimate.addOnsTotalCents).toBe(58000);
    expect(estimate.subtotalCents).toBe(208000);
    expect(estimate.minimumSpendShortfallCents).toBe(0);
    expect(estimate.estimatedTotalCents).toBe(208000);
    expect(estimate.depositCents).toBe(52000);
  });
  it('minimum spend lifts the total and reports the shortfall honestly', () => {
    const estimate = computeEstimate({
      guests: 10, perPersonCents: 5000, roomFeeCents: 0,
      minimumSpendCents: 100000, depositPercent: 25, addOns: [],
    });
    expect(estimate.subtotalCents).toBe(50000);
    expect(estimate.minimumSpendShortfallCents).toBe(50000);
    expect(estimate.estimatedTotalCents).toBe(100000);
    expect(estimate.depositCents).toBe(25000);
  });
  it('catering service fee applies to food + add-ons', () => {
    const estimate = computeEstimate({
      guests: 50, perPersonCents: 4000, serviceFeePercent: 18,
      depositPercent: 25, addOns: [],
    });
    expect(estimate.serviceFeeCents).toBe(36000);
    expect(estimate.estimatedTotalCents).toBe(236000);
  });
});

describe('events seats-left', () => {
  it('is honest and never negative', () => {
    expect(seatsLeft(40, 37)).toBe(3);
    expect(seatsLeft(40, 40)).toBe(0);
    expect(seatsLeft(40, 45)).toBe(0);
  });
});

describe('reviews aggregate + moderation ethics', () => {
  it('canonical distribution averages 4.7', () => {
    expect(aggregateRating({ 5: 102, 4: 18, 3: 5, 2: 2, 1: 1 })).toEqual({
      total: 128, average: 4.7,
    });
    expect(aggregateRating({})).toEqual({ total: 0, average: 0 });
  });
  it('low rating is never a moderation reason', () => {
    expect(assertModerationReason('SPAM')).toBe('SPAM');
    expect(assertModerationReason('private data')).toBe('PRIVATE_DATA');
    expect(() => assertModerationReason('low rating')).toThrow(/never a reason/);
    expect(() => assertModerationReason(undefined)).toThrow(/required/);
  });
});

describe('ROI formula', () => {
  it('reconciles the design sample: $2,310.00 − $267.96 = $2,042.04/mo', () => {
    // Shifted GMV $9,240: 308 orders × $40 × 75% shift.
    const roi = calculateRoi({
      marketplaceOrdersPerMonth: 308,
      avgOrderValueCents: 4000,
      commissionPercent: 25,
      cardFeePercent: 2.9,
      shiftPercent: 75,
    });
    expect(roi.shiftedGmvCents).toBe(924000);
    expect(roi.commissionAvoidedCents).toBe(231000);
    expect(roi.cardFeesCents).toBe(26796);
    expect(roi.netMonthlySavingCents).toBe(204204);
    expect(roi.netAnnualSavingCents).toBe(2450448);
    expect(roi.state).toBe('positive');
    expect(roi.paybackMonths).toBeNull(); // no invented website price
  });
  it('payback only when a cost is supplied', () => {
    const roi = calculateRoi({
      marketplaceOrdersPerMonth: 308, avgOrderValueCents: 4000,
      commissionPercent: 25, cardFeePercent: 2.9, shiftPercent: 75,
      websiteCostCents: 612612,
    });
    expect(roi.paybackMonths).toBe(3);
  });
  it('honest negative state when card fee exceeds commission', () => {
    const roi = calculateRoi({
      marketplaceOrdersPerMonth: 100, avgOrderValueCents: 3000,
      commissionPercent: 2, cardFeePercent: 2.9, shiftPercent: 50,
      websiteCostCents: 100000,
    });
    expect(roi.state).toBe('negative');
    expect(roi.netMonthlySavingCents).toBeLessThan(0);
    expect(roi.message).toMatch(/cost more than it saves/);
    expect(roi.paybackMonths).toBeNull();
  });
  it('honest zero state', () => {
    const roi = calculateRoi({
      marketplaceOrdersPerMonth: 0, avgOrderValueCents: 3000,
      commissionPercent: 25, cardFeePercent: 2.9, shiftPercent: 50,
    });
    expect(roi.state).toBe('zero');
    expect(roi.netMonthlySavingCents).toBe(0);
    expect(roi.sensitivity).toHaveLength(5);
  });
});

describe('report date-range boundaries (America/New_York, DST)', () => {
  it('spring-forward day is 23 hours', () => {
    const from = zonedMidnightUtc('2026-03-08');
    const to = zonedMidnightUtc('2026-03-09');
    expect((to.getTime() - from.getTime()) / 3600000).toBe(23);
    expect(from.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(to.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });
  it('fall-back day is 25 hours', () => {
    const from = zonedMidnightUtc('2026-11-01');
    const to = zonedMidnightUtc('2026-11-02');
    expect((to.getTime() - from.getTime()) / 3600000).toBe(25);
    expect(from.toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(to.toISOString()).toBe('2026-11-02T05:00:00.000Z');
  });
  it('today preset uses New York midnight, not UTC', () => {
    const range = resolveRange({
      preset: 'today',
      now: new Date('2026-12-17T15:00:00Z'), // 10:00 EST
    });
    expect(range.localFrom).toBe('2026-12-17');
    expect(range.from.toISOString()).toBe('2026-12-17T05:00:00.000Z');
    expect(range.to.toISOString()).toBe('2026-12-18T05:00:00.000Z');
  });
  it('custom range is inclusive of the end date; previous period matches length', () => {
    const range = resolveRange({ preset: 'custom', from: '2026-12-01', to: '2026-12-07' });
    expect(range.localFrom).toBe('2026-12-01');
    expect(range.localToExclusive).toBe('2026-12-08');
    expect(range.previous.to).toEqual(range.from);
    expect(range.to.getTime() - range.from.getTime())
      .toBe(range.previous.to.getTime() - range.previous.from.getTime());
  });
  it('rejects inverted custom ranges', () => {
    expect(() => resolveRange({ preset: 'custom', from: '2026-12-07', to: '2026-12-01' }))
      .toThrow(/on or before/);
  });
});

describe('CSV export injection safety', () => {
  it('neutralizes formula cells', () => {
    expect(csvSafeCell('=2+5')).toBe("'=2+5");
    expect(csvSafeCell('+cmd')).toBe("'+cmd");
    expect(csvSafeCell('-2+3')).toBe("'-2+3");
    expect(csvSafeCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(toCsvRow(['a,b', 'say "hi"'])).toBe('"a,b","say \\"hi\\""'.replace(/\\"/g, '""'));
  });
  it('buildCsv neutralizes guest-controlled fields', () => {
    const csv = buildCsv(['name', 'note'], [['=HYPERLINK("x")', 'ok'], ['Ann', '@evil']]);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'@evil");
    // Round 20A: CSV downloads start with a UTF-8 BOM (Excel-on-Windows
    // unicode detection), then the header row — no longer header-first.
    expect(csv.startsWith('\uFEFFname,note\r\n')).toBe(true);
  });
  it('buildPdf produces a valid PDF header/trailer', () => {
    const pdf = buildPdf('Test (export)', ['a', 'b'], [['1', '2']]);
    expect(pdf.subarray(0, 8).toString()).toBe('%PDF-1.4');
    expect(pdf.toString()).toContain('%%EOF');
    expect(pdf.toString()).toContain('Test \\(export\\)');
  });
});
