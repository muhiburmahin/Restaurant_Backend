import {
  classifyStripeEvent,
  providerMatchesEvent,
  refundTargetTotalCents,
  scopedRefundKey,
  stubAllowed,
  verifyEventAgainstPayment,
} from './webhook-logic';

describe('payment money guards', () => {
  it('stub paths are hard-disabled in production only', () => {
    expect(stubAllowed('production')).toBe(false);
    expect(stubAllowed('development')).toBe(true);
    expect(stubAllowed('test')).toBe(true);
    expect(stubAllowed(undefined)).toBe(true);
  });

  it('stub events only touch stub payments and vice versa', () => {
    expect(providerMatchesEvent('STUB_DEMO', true)).toBe(true);
    expect(providerMatchesEvent('STRIPE', true)).toBe(false);
    expect(providerMatchesEvent('STRIPE', false)).toBe(true);
    expect(providerMatchesEvent('STUB_DEMO', false)).toBe(false);
    expect(providerMatchesEvent('CASH', false)).toBe(false);
  });

  it('chargebacks classify as refund sync', () => {
    expect(classifyStripeEvent('charge.dispute.created')).toBe('REFUNDED');
    expect(classifyStripeEvent('charge.dispute.funds_withdrawn')).toBe('REFUNDED');
  });

  it('refund idempotency keys are scoped to the payment', () => {
    expect(scopedRefundKey('pay_1', 'key-1')).toBe('pay_1:key-1');
    expect(scopedRefundKey('pay_2', 'key-1')).toBe('pay_2:key-1');
    expect(scopedRefundKey('pay_1', undefined)).toBeNull();
  });

  const payment = { amountCents: 5000, currency: 'usd' };

  it('webhook success verifies amount, currency and payment_status', () => {
    expect(
      verifyEventAgainstPayment(
        { amount_received: 5000, currency: 'usd', status: 'succeeded' },
        payment, 'SUCCEEDED',
      ).ok,
    ).toBe(true);
    expect(
      verifyEventAgainstPayment({ amount_received: 4999, currency: 'usd' }, payment, 'SUCCEEDED').ok,
    ).toBe(false);
    expect(
      verifyEventAgainstPayment({ amount_total: 5000, currency: 'eur', payment_status: 'paid' }, payment, 'SUCCEEDED').ok,
    ).toBe(false);
    expect(
      verifyEventAgainstPayment({ amount_total: 5000, currency: 'usd', payment_status: 'unpaid' }, payment, 'SUCCEEDED').ok,
    ).toBe(false);
    expect(
      verifyEventAgainstPayment({ amount: 5000, paid: false }, payment, 'SUCCEEDED').ok,
    ).toBe(false);
  });

  it('webhook refund verifies currency, status and range', () => {
    expect(verifyEventAgainstPayment({ amount_refunded: 5000, currency: 'usd' }, payment, 'REFUNDED').ok).toBe(true);
    expect(verifyEventAgainstPayment({ amount_refunded: 6000 }, payment, 'REFUNDED').ok).toBe(false);
    expect(verifyEventAgainstPayment({ amount: 1000, status: 'failed' }, payment, 'REFUNDED').ok).toBe(false);
  });

  it('refund sync target is monotonic and capped', () => {
    const base = { paymentAmountCents: 5000, alreadyRecordedCents: 2000, providerRefAlreadyRecorded: false };
    // charge.refunded cumulative below recorded: never goes backwards
    expect(refundTargetTotalCents({ ...base, eventType: 'charge.refunded', obj: { amount_refunded: 1000 } })).toBe(2000);
    expect(refundTargetTotalCents({ ...base, eventType: 'charge.refunded', obj: { amount_refunded: 3500 } })).toBe(3500);
    // refund.created is a single refund amount, but charge.refunded
    // reports the same refund in its cumulative total: adding it on
    // top of an already-recorded cumulative total double-counts
    // (round2-C6: recorded 5000 + refund.created 5000 must stay 5000,
    // not become 10000). It may only raise the total to its own
    // amount; charge.refunded then sets the true cumulative total.
    expect(refundTargetTotalCents({ ...base, eventType: 'refund.created', obj: { amount: 1000 } })).toBe(2000);
    expect(refundTargetTotalCents({ ...base, eventType: 'refund.created', obj: { amount: 3500 } })).toBe(3500);
    expect(
      refundTargetTotalCents({
        eventType: 'refund.created', obj: { amount: 5000 },
        paymentAmountCents: 10000, alreadyRecordedCents: 5000,
        providerRefAlreadyRecorded: false,
      }),
    ).toBe(5000);
    expect(
      refundTargetTotalCents({ ...base, eventType: 'refund.created', obj: { amount: 1000 }, providerRefAlreadyRecorded: true }),
    ).toBe(2000);
    // dispute amount, capped at payment amount
    expect(refundTargetTotalCents({ ...base, eventType: 'charge.dispute.created', obj: { amount: 99999 } })).toBe(5000);
  });
});
