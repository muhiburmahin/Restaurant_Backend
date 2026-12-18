import { validationError } from '../audit-logs/shared.util';

export interface RoiInput {
  marketplaceOrdersPerMonth: number;
  avgOrderValueCents: number;
  /** Sample assumption (design): 25%. Owner-editable, never a promise. */
  commissionPercent: number;
  /** Sample assumption (design): 2.9%. */
  cardFeePercent: number;
  /** % of marketplace orders shifted to direct ordering, 0-100. */
  shiftPercent: number;
  /** Optional; blank by default — no invented website price. */
  websiteCostCents?: number | null;
}

export interface RoiResult {
  inputs: RoiInput;
  shiftedOrdersPerMonth: number;
  shiftedGmvCents: number;
  commissionAvoidedCents: number;
  cardFeesCents: number;
  netMonthlySavingCents: number;
  netAnnualSavingCents: number;
  state: 'positive' | 'zero' | 'negative';
  message: string;
  paybackMonths: number | null;
  sensitivity: Array<{ shiftPercent: number; netMonthlySavingCents: number }>;
  formulas: string[];
  sampleLabel: string;
}

function netForShift(input: RoiInput, shiftPercent: number): {
  shiftedOrders: number;
  shiftedGmvCents: number;
  commissionAvoidedCents: number;
  cardFeesCents: number;
  netCents: number;
} {
  const shiftedOrders = (input.marketplaceOrdersPerMonth * shiftPercent) / 100;
  const shiftedGmvCents = Math.round(shiftedOrders * input.avgOrderValueCents);
  const commissionAvoidedCents = Math.round(
    (shiftedGmvCents * input.commissionPercent) / 100,
  );
  const cardFeesCents = Math.round((shiftedGmvCents * input.cardFeePercent) / 100);
  return {
    shiftedOrders,
    shiftedGmvCents,
    commissionAvoidedCents,
    cardFeesCents,
    netCents: commissionAvoidedCents - cardFeesCents,
  };
}

/**
 * Owner ROI calculator (design frame 28b). Formula under every result;
 * sample reconciles $2,310.00 − $267.96 = $2,042.04/mo, $24,504.48/yr
 * (shifted GMV $9,240 × 25% commission, minus 2.9% card fees).
 * Honest zero/negative states; payback only when a cost is supplied.
 */
export const ROI_BOUNDS = {
  maxOrdersPerMonth: 100_000,
  maxAvgOrderValueCents: 10_000_000, // $100k average order is not a restaurant
  maxWebsiteCostCents: 1_000_000_000,
} as const;

export function calculateRoi(input: RoiInput): RoiResult {
  if (
    !Number.isFinite(input.marketplaceOrdersPerMonth)
    || input.marketplaceOrdersPerMonth < 0
    || input.marketplaceOrdersPerMonth > ROI_BOUNDS.maxOrdersPerMonth
  ) {
    throw validationError(
      `marketplaceOrdersPerMonth must be between 0 and ${ROI_BOUNDS.maxOrdersPerMonth}.`,
      'marketplaceOrdersPerMonth',
    );
  }
  if (
    !Number.isInteger(input.avgOrderValueCents)
    || input.avgOrderValueCents < 0
    || input.avgOrderValueCents > ROI_BOUNDS.maxAvgOrderValueCents
  ) {
    throw validationError(
      `avgOrderValueCents must be a whole number of cents between 0 and ${ROI_BOUNDS.maxAvgOrderValueCents}.`,
      'avgOrderValueCents',
    );
  }
  for (const [field, value] of [
    ['commissionPercent', input.commissionPercent],
    ['cardFeePercent', input.cardFeePercent],
    ['shiftPercent', input.shiftPercent],
  ] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw validationError(`${field} must be between 0 and 100.`, field);
    }
  }
  if (
    input.websiteCostCents !== undefined
    && input.websiteCostCents !== null
    && (!Number.isInteger(input.websiteCostCents)
      || input.websiteCostCents < 0
      || input.websiteCostCents > ROI_BOUNDS.maxWebsiteCostCents)
  ) {
    throw validationError(
      `websiteCostCents must be a whole number of cents between 0 and ${ROI_BOUNDS.maxWebsiteCostCents}.`,
      'websiteCostCents',
    );
  }

  const main = netForShift(input, input.shiftPercent);
  const netMonthlySavingCents = main.netCents;
  const state: RoiResult['state'] =
    netMonthlySavingCents > 0 ? 'positive' : netMonthlySavingCents < 0 ? 'negative' : 'zero';
  const message =
    state === 'positive'
      ? 'At these assumptions, shifting orders to direct ordering saves money each month.'
      : state === 'negative'
        ? 'At these assumptions, direct ordering would cost more than it saves — the card fee exceeds the commission avoided. Try a higher shift or check the commission rate.'
        : 'At these assumptions there is no saving: shifted volume or the rate difference is zero.';
  const paybackMonths =
    input.websiteCostCents != null && input.websiteCostCents > 0 && netMonthlySavingCents > 0
      ? Math.ceil((input.websiteCostCents / netMonthlySavingCents) * 10) / 10
      : null;
  return {
    inputs: input,
    shiftedOrdersPerMonth: Math.round(main.shiftedOrders * 10) / 10,
    shiftedGmvCents: main.shiftedGmvCents,
    commissionAvoidedCents: main.commissionAvoidedCents,
    cardFeesCents: main.cardFeesCents,
    netMonthlySavingCents,
    netAnnualSavingCents: netMonthlySavingCents * 12,
    state,
    message,
    paybackMonths,
    sensitivity: [10, 25, 50, 75, 100].map((shiftPercent) => ({
      shiftPercent,
      netMonthlySavingCents: netForShift(input, shiftPercent).netCents,
    })),
    formulas: [
      'shifted orders = marketplace orders/month × shift %',
      'shifted GMV = shifted orders × average order value',
      `commission avoided = shifted GMV × ${input.commissionPercent}% (your assumption)`,
      `card fees on direct orders = shifted GMV × ${input.cardFeePercent}% (your assumption)`,
      'net monthly saving = commission avoided − card fees',
      'net annual saving = net monthly saving × 12',
      ...(input.websiteCostCents != null
        ? ['payback months = website cost ÷ net monthly saving (only shown when saving is positive)']
        : []),
    ],
    sampleLabel:
      'Sample assumptions — commission and card-fee rates are editable inputs, not guarantees. No website price is assumed.',
  };
}
