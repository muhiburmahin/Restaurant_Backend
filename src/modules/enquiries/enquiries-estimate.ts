import type { EnquiryStatus } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { validationError } from '../audit-logs/shared.util';

export interface EnquiriesConfig {
  depositPercent: number;
  cateringServiceFeePercent: number;
  slaHours: number;
  [key: string]: unknown;
}
export const ENQUIRIES_DEFAULTS: EnquiriesConfig = {
  depositPercent: 25,
  cateringServiceFeePercent: 18,
  slaHours: 4,
};

/**
 * Round-10: the stored config was trusted verbatim — a corrupted /
 * hand-edited row (depositPercent 9999, negative service fee/SLA)
 * flowed straight into guest quotes. Sanitize per field with
 * fallback, like every other module's JSON config.
 */
export function sanitizeEnquiriesConfig(
  raw: Record<string, unknown>,
  defaults: EnquiriesConfig = ENQUIRIES_DEFAULTS,
): EnquiriesConfig {
  const intIn = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
      ? v
      : fallback;
  return {
    ...defaults,
    depositPercent: intIn(raw.depositPercent, defaults.depositPercent, 0, 100),
    cateringServiceFeePercent: intIn(
      raw.cateringServiceFeePercent, defaults.cateringServiceFeePercent, 0, 100,
    ),
    slaHours: intIn(raw.slaHours, defaults.slaHours, 1, 720),
  };
}

export interface EstimateInput {
  guests: number;
  perPersonCents: number;
  roomFeeCents?: number;
  minimumSpendCents?: number;
  serviceFeePercent?: number;
  depositPercent: number;
  addOns: Array<{ slug: string; name: string; priceCents: number; isPerPerson: boolean }>;
}
export interface Estimate {
  guests: number;
  perPersonCents: number;
  foodAndBeverageCents: number;
  addOns: Array<{ slug: string; name: string; totalCents: number }>;
  addOnsTotalCents: number;
  roomFeeCents: number;
  serviceFeePercent: number;
  serviceFeeCents: number;
  subtotalCents: number;
  minimumSpendCents: number;
  minimumSpendShortfallCents: number;
  estimatedTotalCents: number;
  depositPercent: number;
  depositCents: number;
  formula: string;
}

/**
 * The one estimator maths, shared by the public estimator and the admin
 * quote builder (design rule). Pure + unit-tested.
 */
export function computeEstimate(input: EstimateInput): Estimate {
  if (!Number.isInteger(input.guests) || input.guests < 1) {
    throw validationError('guests must be at least 1.', 'guests');
  }
  // Round-10: sanitize every money/percent input at this single
  // maths entry point — negative room fees/add-ons, >100% percents
  // (deposit larger than the quote) and fractional cents previously
  // produced impossible quotes. Duplicate add-on slugs charge once.
  const cents = (v: number | undefined) =>
    Number.isFinite(v) ? Math.max(0, Math.trunc(v as number)) : 0;
  const percent = (v: number | undefined) =>
    Math.min(100, Math.max(0, Number.isFinite(v) ? Math.trunc(v as number) : 0));
  const perPersonCents = cents(input.perPersonCents);
  const foodAndBeverageCents = perPersonCents * input.guests;
  const seenSlugs = new Set<string>();
  const addOns = input.addOns
    .filter((a) => {
      if (seenSlugs.has(a.slug)) return false;
      seenSlugs.add(a.slug);
      return true;
    })
    .map((a) => ({
      slug: a.slug,
      name: a.name,
      totalCents: cents(a.priceCents) * (a.isPerPerson ? input.guests : 1),
    }));
  const addOnsTotalCents = addOns.reduce((sum, a) => sum + a.totalCents, 0);
  const roomFeeCents = cents(input.roomFeeCents);
  const serviceFeePercent = percent(input.serviceFeePercent);
  const serviceFeeCents = Math.round(
    ((foodAndBeverageCents + addOnsTotalCents) * serviceFeePercent) / 100,
  );
  const subtotalCents =
    foodAndBeverageCents + addOnsTotalCents + roomFeeCents + serviceFeeCents;
  const minimumSpendCents = cents(input.minimumSpendCents);
  const minimumSpendShortfallCents = Math.max(0, minimumSpendCents - subtotalCents);
  const estimatedTotalCents = Math.max(subtotalCents, minimumSpendCents);
  // Round-18C: quoteTotalCents/depositDueCents are Int columns; a
  // 10,000-guest estimate at catalogue prices overflowed them and the
  // create/quote died as a Prisma 500 instead of a field error.
  if (!Number.isSafeInteger(estimatedTotalCents) || estimatedTotalCents > 2_147_483_647) {
    throw validationError(
      'This estimate is too large to quote online; reduce guests or per-person price, or contact us for a bespoke quote.',
      'guests',
    );
  }
  const depositPercent = percent(input.depositPercent);
  const depositCents = Math.min(
    estimatedTotalCents,
    Math.round((estimatedTotalCents * depositPercent) / 100),
  );
  return {
    guests: input.guests,
    perPersonCents,
    foodAndBeverageCents,
    addOns,
    addOnsTotalCents,
    roomFeeCents,
    serviceFeePercent,
    serviceFeeCents,
    subtotalCents,
    minimumSpendCents,
    minimumSpendShortfallCents,
    estimatedTotalCents,
    depositPercent,
    depositCents,
    formula:
      `per-person × guests + add-ons + room fee + ${serviceFeePercent}% service fee` +
      (minimumSpendCents ? ', subject to the minimum spend' : '') +
      `; deposit ${depositPercent}% of the estimated total. Final quote after enquiry.`,
  };
}

export const TRANSITIONS: Record<EnquiryStatus, EnquiryStatus[]> = {
  NEW: ['CONTACTED', 'QUOTED', 'LOST', 'SPAM', 'ARCHIVED'],
  CONTACTED: ['QUOTED', 'BOOKED', 'LOST', 'SPAM', 'ARCHIVED'],
  QUOTED: ['BOOKED', 'CONTACTED', 'LOST', 'ARCHIVED'],
  BOOKED: ['ARCHIVED'],
  LOST: ['CONTACTED', 'ARCHIVED'],
  SPAM: ['ARCHIVED'],
  ARCHIVED: [],
};
export function assertEnquiryTransition(from: EnquiryStatus, to: EnquiryStatus): void {
  if (from === to) return;
  if (!TRANSITIONS[from].includes(to)) {
    throw AppError.conflict(
      `Enquiry cannot move from ${from} to ${to}. Allowed: ${TRANSITIONS[from].join(', ') || 'none'}.`,
    );
  }
}
