-- 0002_audit_hardening: fixes from the Dec 18 deep audit.
-- SMS consent must be opt-in, never fabricated by default.
ALTER TABLE "CustomerProfile" ALTER COLUMN "consentSms" SET DEFAULT false;

-- Deposit-hold deadline on reservations (was incorrectly keyed to createdAt).
ALTER TABLE "Reservation" ADD COLUMN "holdExpiresAt" TIMESTAMP(3);

-- Enquiry guest selections must be stored, not dropped.
ALTER TABLE "Enquiry" ADD COLUMN "setMenuId" TEXT;
ALTER TABLE "Enquiry" ADD COLUMN "cateringPackageId" TEXT;
ALTER TABLE "Enquiry" ADD COLUMN "addOnSlugs" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- One loyalty earn/redeem ledger row per (account, order, type).
CREATE UNIQUE INDEX "LoyaltyTransaction_accountId_orderId_type_key"
  ON "LoyaltyTransaction"("accountId", "orderId", "type");

-- Money/integrity checks.
ALTER TABLE "GiftCard" ADD CONSTRAINT "GiftCard_balance_lte_initial"
  CHECK ("balanceCents" >= 0 AND "balanceCents" <= "initialAmountCents");
ALTER TABLE "EventTier" ADD CONSTRAINT "EventTier_price_capacity_nonneg"
  CHECK ("priceCents" >= 0 AND ("capacity" IS NULL OR "capacity" >= 0));
ALTER TABLE "Event" ADD CONSTRAINT "Event_ends_after_starts"
  CHECK ("endsAt" IS NULL OR "endsAt" > "startsAt");

-- Indexes for audited query paths.
CREATE INDEX "Order_placedAt_idx" ON "Order"("placedAt");
CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");
CREATE INDEX "Refund_status_createdAt_idx" ON "Refund"("status", "createdAt");
CREATE INDEX "GiftCardTransaction_type_createdAt_idx" ON "GiftCardTransaction"("type", "createdAt");
CREATE INDEX "ConsentRecord_phone_type_idx" ON "ConsentRecord"("phone", "type");
CREATE INDEX "NotificationLog_toAddress_idx" ON "NotificationLog"("toAddress");
CREATE INDEX "EventBooking_tierId_idx" ON "EventBooking"("tierId");
