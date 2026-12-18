import {
  classifyStripeEvent,
  decidePaymentEvent,
  paymentIdFromMetadata,
  paymentIntentIdFromEventObject,
} from './webhook-logic';

describe('stripe webhook classification', () => {
  it('classifies the event types we act on and ignores the rest', () => {
    expect(classifyStripeEvent('payment_intent.succeeded')).toBe('SUCCEEDED');
    expect(classifyStripeEvent('payment_intent.payment_failed')).toBe('FAILED');
    expect(classifyStripeEvent('payment_intent.canceled')).toBe('CANCELLED');
    expect(classifyStripeEvent('charge.refunded')).toBe('REFUNDED');
    expect(classifyStripeEvent('customer.created')).toBe('IGNORED');
  });
});

describe('webhook dedupe / out-of-order decisions', () => {
  it('redelivery of a processed event id is always a no-op', () => {
    expect(decidePaymentEvent('PENDING', 'payment_intent.succeeded', true)).toBe(
      'IGNORE_DUPLICATE',
    );
    expect(decidePaymentEvent('PAID', 'charge.refunded', true)).toBe('IGNORE_DUPLICATE');
  });

  it('success applies from PENDING, UNPAID and FAILED (card retry)', () => {
    expect(decidePaymentEvent('PENDING', 'payment_intent.succeeded', false)).toBe('APPLY_SUCCESS');
    expect(decidePaymentEvent('FAILED', 'payment_intent.succeeded', false)).toBe('APPLY_SUCCESS');
  });

  it('a second success for a captured payment does not re-apply', () => {
    expect(decidePaymentEvent('PAID', 'payment_intent.succeeded', false)).toBe('IGNORE_DUPLICATE');
    expect(decidePaymentEvent('DEPOSIT_HELD', 'payment_intent.succeeded', false)).toBe(
      'IGNORE_DUPLICATE',
    );
  });

  it('failure after success is out-of-order and ignored (money already captured)', () => {
    expect(decidePaymentEvent('PAID', 'payment_intent.payment_failed', false)).toBe(
      'IGNORE_OUT_OF_ORDER',
    );
    expect(decidePaymentEvent('DEPOSIT_HELD', 'payment_intent.canceled', false)).toBe(
      'IGNORE_OUT_OF_ORDER',
    );
  });

  it('failure applies from PENDING and duplicates after FAILED', () => {
    expect(decidePaymentEvent('PENDING', 'payment_intent.payment_failed', false)).toBe(
      'APPLY_FAILURE',
    );
    expect(decidePaymentEvent('FAILED', 'payment_intent.payment_failed', false)).toBe(
      'IGNORE_DUPLICATE',
    );
  });

  it('refund sync only after capture; before capture it is deferred, not discarded', () => {
    expect(decidePaymentEvent('PAID', 'charge.refunded', false)).toBe('APPLY_REFUND_SYNC');
    // round2-C5: IGNORE_OUT_OF_ORDER here marked the StripeEvent
    // processed, so an out-of-order refund/chargeback was never
    // reprocessed. Deferring leaves it unprocessed for redelivery
    // once the success event has applied.
    expect(decidePaymentEvent('PENDING', 'charge.refunded', false)).toBe(
      'DEFER_REFUND_UNTIL_CAPTURED',
    );
    expect(decidePaymentEvent('FAILED', 'charge.dispute.created', false)).toBe(
      'DEFER_REFUND_UNTIL_CAPTURED',
    );
  });

  it('unknown event types are acknowledged, never applied', () => {
    expect(decidePaymentEvent('PENDING', 'invoice.paid', false)).toBe('IGNORE_UNKNOWN');
  });
});

describe('event object reference extraction', () => {
  it('finds the PaymentIntent id from intent and charge objects', () => {
    expect(paymentIntentIdFromEventObject({ id: 'pi_123' })).toBe('pi_123');
    expect(
      paymentIntentIdFromEventObject({ id: 'ch_123', payment_intent: 'pi_456' }),
    ).toBe('pi_456');
    expect(paymentIntentIdFromEventObject({ id: 'cus_123' })).toBeNull();
  });

  it('finds our payment id in metadata', () => {
    expect(paymentIdFromMetadata({ metadata: { paymentId: 'pay_1' } })).toBe('pay_1');
    expect(paymentIdFromMetadata({ metadata: {} })).toBeNull();
    expect(paymentIdFromMetadata({})).toBeNull();
  });
});
