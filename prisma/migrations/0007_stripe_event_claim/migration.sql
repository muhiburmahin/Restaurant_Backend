-- 0007_stripe_event_claim: atomic webhook-processing claim.
-- Round-6 live HTTP concurrency proof: 10 parallel deliveries of the
-- same Stripe event all ran processEvent and all reported
-- outcome="applied-success" (side effects were saved by the payment
-- status CAS, but the exactly-once claim itself was not atomic).
-- processingStartedAt is claimed with a single conditional UPDATE;
-- exactly one delivery wins, concurrent duplicates acknowledge as
-- duplicates, a failed attempt clears the claim for Stripe's retry,
-- and a claim older than the stale window may be reclaimed after a
-- crash mid-processing.

-- AlterTable
ALTER TABLE "StripeEvent" ADD COLUMN "processingStartedAt" TIMESTAMP(3);
