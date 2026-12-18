-- 0004_event_pending_payment: hold column + backfill (enum value added
-- in 0003, already committed), plus the CodeVerificationAttempt table
-- for the durable per-code attempt limiter (round 2).
--
-- Backfill exactly the rows the old derivation reported as
-- PENDING_PAYMENT: CONFIRMED, paymentStatus PENDING/UNPAID/FAILED,
-- totalCents > 0, hold deadline updatedAt + 15 minutes (the derived
-- deadline; waitlist promotion refreshed updatedAt). Already-expired
-- holds are cancelled by the normal expiry sweep.
ALTER TABLE "EventBooking" ADD COLUMN "holdExpiresAt" TIMESTAMP(3);

UPDATE "EventBooking"
SET "status" = 'PENDING_PAYMENT',
    "holdExpiresAt" = "updatedAt" + INTERVAL '15 minutes'
WHERE "status" = 'CONFIRMED'
  AND "totalCents" > 0
  AND "paymentStatus" IN ('PENDING', 'UNPAID', 'FAILED');

CREATE INDEX "EventBooking_status_holdExpiresAt_idx"
  ON "EventBooking"("status", "holdExpiresAt");

CREATE TABLE "CodeVerificationAttempt" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "resetAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodeVerificationAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CodeVerificationAttempt_codeHash_key"
  ON "CodeVerificationAttempt"("codeHash");

CREATE INDEX "CodeVerificationAttempt_resetAt_idx"
  ON "CodeVerificationAttempt"("resetAt");
