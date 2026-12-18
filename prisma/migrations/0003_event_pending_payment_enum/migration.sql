-- 0003: PENDING_PAYMENT becomes a real EventBookingStatus value.
-- Split from 0004 because PostgreSQL forbids USING a new enum value in
-- the transaction that added it, and `prisma migrate deploy` wraps each
-- migration in a transaction. This migration only adds the value; the
-- column + backfill live in 0004, which runs after this commits.
ALTER TYPE "EventBookingStatus" ADD VALUE 'PENDING_PAYMENT';
