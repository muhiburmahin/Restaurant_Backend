# Webhooks & API deprecation policy

## Stripe webhook (inbound)

There is exactly one inbound webhook endpoint:

```
POST /api/v1/payments/stripe/webhook
```

It is public by necessity (Stripe cannot log in) and authenticated
by signature instead. There are no outbound webhooks in this
package; if a future integration needs them, they must be signed,
idempotency-keyed and retried with backoff — do not add an unsigned
fire-and-forget POST.

### Setup

1. Stripe dashboard → Developers → Webhooks → add endpoint
   `https://api.<domain>/api/v1/payments/stripe/webhook`.
2. Subscribe to **all** of these event types (the handler classifies
   them; anything else is recorded and acknowledged, never applied):

   | Event | Effect |
   |---|---|
   | `payment_intent.succeeded`, `checkout.session.completed`, `charge.succeeded` | Mark the payment captured and run its side effects exactly once |
   | `payment_intent.payment_failed`, `charge.failed`, `payment_intent.canceled` | Mark failed/cancelled — unless money was already captured (out-of-order delivery is ignored) |
   | `charge.refunded` | Authoritative cumulative refund total (`amount_refunded`); only succeeded refunds count |
   | `refund.created`, `refund.updated` | Same refund reported a second time; never added on top of `charge.refunded` (may only raise the recorded total to its own amount if it arrives first) |
   | `charge.dispute.created`, `charge.dispute.funds_withdrawn` | Chargeback: clawed back like a refund |

   Both `charge.refunded` **and** `refund.*` must be subscribed —
   subscribing to only one under- or double-counts refunds.
3. Copy the endpoint's signing secret (`whsec_…`) into
   `STRIPE_WEBHOOK_SECRET` and redeploy. Test with Stripe test keys
   and a test card before switching to live keys.

### Signature verification

- Verification is Stripe's `webhooks.constructEvent` over the **raw
  request body** and the `Stripe-Signature` header. The raw body is
  never parsed/validated before verification (no body pipe on this
  route, ever — re-serialised JSON would break the HMAC).
- Missing raw body, missing signature, or a bad signature → `400`
  `VALIDATION_ERROR`, nothing applied.
- With no `STRIPE_WEBHOOK_SECRET` the endpoint is in labelled stub
  mode (unsigned demo events, stub payments only). Stub mode is
  hard-disabled in production and whenever real Stripe keys are
  configured: unsigned events are rejected there.
- Secret rotation: the API verifies against one secret at a time.
  Create the new endpoint/secret in Stripe, deploy it as
  `STRIPE_WEBHOOK_SECRET`, confirm deliveries succeed, then disable
  the old endpoint. Expect a short window where deliveries to the
  old endpoint fail and are retried by Stripe — that is safe (below).

### Idempotency & ordering

Stripe delivers at-least-once and out of order; the handler is built
for both:

- Every verified event id is persisted once (`StripeEvent`, unique
  `stripeEventId`). A redelivery of a fully processed event returns
  `200 { received: true, duplicate: true, … }` and applies nothing.
- Concurrent duplicate deliveries race for an atomic processing
  claim; exactly one processes, the rest acknowledge as duplicates.
  A claim left by a crashed process can be reclaimed after 5
  minutes.
- Success is idempotent across event ids too: a second success for
  an already-captured payment does not re-run side effects (gift
  cards, loyalty, order state).
- Failure/cancel after capture is stale and ignored; success after
  failure applies (the guest retried the card).
- A refund/chargeback that arrives **before** the success event was
  applied is not acknowledged-and-discarded: processing throws, the
  event stays unprocessed, and Stripe redelivers it after capture.
- Before applying, the event object is verified against the local
  payment (amount, currency, payment status). A mismatch is logged
  and acknowledged without applying — it is not retried into a
  different outcome. Mismatches and other serious payment problems
  are audit-logged (`payment.webhook_mismatch`,
  `payment.dispute_reinstated`,
  `payment.refund_failed_after_recorded`) and raise a staff-only
  `payment.alert` email (inbox: `notifications.config` `staffEmail`,
  else the restaurant profile email; never sent to the guest). The
  audit row and the alert are written atomically with the webhook
  outcome. A FAILED refund can be retried from admin.
- Events referencing no known payment, and unknown event types, are
  recorded and acknowledged (`200`) so Stripe stops retrying; no
  payment row is ever invented from a webhook.
- Stub events may only touch stub payments and signed events only
  real Stripe payments; a mismatch is rejected.

### Retries & failure behaviour

- Processing errors return non-2xx, which makes Stripe retry with
  its own backoff; the dedupe above makes every retry safe. The
  error is stored on the `StripeEvent` row (`processingError`) for
  diagnosis.
- Acknowledged (`200`) outcomes include `duplicate`, `ignored-*` and
  `rejected-*` results in the response `data.outcome` — check there
  and in the structured logs before assuming an event was applied.
- If Stripe stops retrying an event you still need (e.g. after a
  database restore — see
  [../deployment/backup-rollback.md](../deployment/backup-rollback.md)),
  replay it from the Stripe dashboard; replay is safe for the same
  idempotency reasons.
- The browser redirect is never proof of payment: a payment is only
  marked paid from a verified webhook or the server-side
  confirm-status retrieve.

## Deprecation policy

Current version: **`/api/v1`** (also sent as `x-api-version: v1` on
every response).

- **Additive changes are not breaking** and may ship in v1 without
  notice: new endpoints, new optional request fields, new response
  fields. Clients must ignore unknown response fields.
- **Breaking changes** (removing/renaming a field or endpoint,
  changing a type or meaning, tightening validation so previously
  valid requests fail) require a new major version (`/api/v2`)
  running alongside v1.
- **Notice:** a deprecated version or endpoint is announced at least
  **6 months** before removal (90 days minimum for a single
  endpoint/field within a version), in this document and in the
  release notes for the deploy that starts the clock.
- **Headers:** once deprecated, responses from the old
  version/endpoint additionally send `Deprecation: true` and
  `Sunset: <HTTP-date>` naming the removal date. After the sunset
  date the old route may return `410 Gone` or be removed.
- **No silent removal:** nothing is removed before its sunset date,
  and the sunset date only moves later, never earlier.
- Error `code` values are part of the contract: existing codes keep
  their meaning within a version; new codes may be added.

Nothing is currently deprecated.
