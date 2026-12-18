-- 0005_perf_indexes: round-3 performance pass. Indexes matched to actual
-- query patterns in dashboard/reports/menu/public-content/exports (and
-- Payment FK lookups from orders/reservations/events/payments):
--   * Payment FKs (orderId/reservationId/giftCardId/eventBookingId/
--     enquiryId) had no indexes at all — every webhook/order-detail
--     payment lookup was a seq scan. purpose+createdAt serves the
--     dashboard deposits groupBy.
--   * Enquiry status+createdAt (overdue-SLA count, status export) and
--     createdAt (dashboard count, unfiltered export order).
--   * CustomerProfile lifetimeSpendCents (top-spenders sort) and
--     visitCount (repeat-guest count/segment).
--   * User role+deletedAt+createdAt (customer reports/export/list).
--   * GiftCard/Review createdAt (unfiltered export order), ExportJob
--     expiresAt (purge), ContactMessage topic+createdAt (inbox filter).
--   * Public CMS: ContentBlock pageKey+isPublished+sortOrder,
--     Gallery/Faq isPublished+deletedAt+sortOrder, Team/Timeline/
--     Supplier/Press isPublished(+isPlaceholder)+sortOrder.
--   * Prefix replacements (old index is a strict prefix of the new):
--     MenuItem status -> status+sortOrder+name (public menu order),
--     ModifierOption groupId -> groupId+sortOrder,
--     NewsletterSubscriber unsubscribedAt -> unsubscribedAt+createdAt
--     (export order).
-- Note: indexes created by 0002 (Order.placedAt, Payment.createdAt,
-- Refund status+createdAt, GiftCardTransaction type+createdAt,
-- ConsentRecord phone+type, NotificationLog.toAddress,
-- EventBooking.tierId) were missing from schema.prisma; they are now
-- declared there (schema-only sync, no SQL needed) so a future
-- `migrate dev` will not try to drop them.
-- Generated with `prisma migrate diff --from-migrations --to-schema-datamodel`.

-- DropIndex
DROP INDEX "MenuItem_status_idx";

-- DropIndex
DROP INDEX "ModifierOption_groupId_idx";

-- DropIndex
DROP INDEX "NewsletterSubscriber_unsubscribedAt_idx";

-- CreateIndex
CREATE INDEX "ContactMessage_topic_createdAt_idx" ON "ContactMessage"("topic", "createdAt");

-- CreateIndex
CREATE INDEX "ContentBlock_pageKey_isPublished_sortOrder_idx" ON "ContentBlock"("pageKey", "isPublished", "sortOrder");

-- CreateIndex
CREATE INDEX "CustomerProfile_lifetimeSpendCents_idx" ON "CustomerProfile"("lifetimeSpendCents");

-- CreateIndex
CREATE INDEX "CustomerProfile_visitCount_idx" ON "CustomerProfile"("visitCount");

-- CreateIndex
CREATE INDEX "Enquiry_status_createdAt_idx" ON "Enquiry"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Enquiry_createdAt_idx" ON "Enquiry"("createdAt");

-- CreateIndex
CREATE INDEX "ExportJob_expiresAt_idx" ON "ExportJob"("expiresAt");

-- CreateIndex
CREATE INDEX "Faq_isPublished_deletedAt_sortOrder_idx" ON "Faq"("isPublished", "deletedAt", "sortOrder");

-- CreateIndex
CREATE INDEX "GalleryItem_isPublished_deletedAt_sortOrder_idx" ON "GalleryItem"("isPublished", "deletedAt", "sortOrder");

-- CreateIndex
CREATE INDEX "GiftCard_createdAt_idx" ON "GiftCard"("createdAt");

-- CreateIndex
CREATE INDEX "MenuItem_status_sortOrder_name_idx" ON "MenuItem"("status", "sortOrder", "name");

-- CreateIndex
CREATE INDEX "ModifierOption_groupId_sortOrder_idx" ON "ModifierOption"("groupId", "sortOrder");

-- CreateIndex
CREATE INDEX "NewsletterSubscriber_unsubscribedAt_createdAt_idx" ON "NewsletterSubscriber"("unsubscribedAt", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_purpose_createdAt_idx" ON "Payment"("purpose", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_orderId_idx" ON "Payment"("orderId");

-- CreateIndex
CREATE INDEX "Payment_reservationId_idx" ON "Payment"("reservationId");

-- CreateIndex
CREATE INDEX "Payment_giftCardId_idx" ON "Payment"("giftCardId");

-- CreateIndex
CREATE INDEX "Payment_eventBookingId_idx" ON "Payment"("eventBookingId");

-- CreateIndex
CREATE INDEX "Payment_enquiryId_idx" ON "Payment"("enquiryId");

-- CreateIndex
CREATE INDEX "PressItem_isPublished_isPlaceholder_sortOrder_idx" ON "PressItem"("isPublished", "isPlaceholder", "sortOrder");

-- CreateIndex
CREATE INDEX "Review_createdAt_idx" ON "Review"("createdAt");

-- CreateIndex
CREATE INDEX "Supplier_isPublished_sortOrder_idx" ON "Supplier"("isPublished", "sortOrder");

-- CreateIndex
CREATE INDEX "TeamMember_isPublished_sortOrder_idx" ON "TeamMember"("isPublished", "sortOrder");

-- CreateIndex
CREATE INDEX "TimelineItem_isPublished_sortOrder_idx" ON "TimelineItem"("isPublished", "sortOrder");

-- CreateIndex
CREATE INDEX "User_role_deletedAt_createdAt_idx" ON "User"("role", "deletedAt", "createdAt");

