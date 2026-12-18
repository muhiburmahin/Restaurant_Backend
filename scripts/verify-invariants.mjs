#!/usr/bin/env node
/**
 * Round-6 data-integrity invariants audit (READ-ONLY).
 *
 * Usage (from this package's root folder):
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:54329/ember_test \
 *     node scripts/verify-invariants.mjs [--json]
 *
 * Windows PowerShell:
 *   $env:TEST_DATABASE_URL="postgresql://user:password@localhost:5432/ember_test"
 *   node scripts/verify-invariants.mjs
 *
 * Checks (each prints PASS/FAIL/WARN with scanned-row counts and up to
 * 5 offending ids; exit 1 if any FAIL):
 *   1. GiftCard.balanceCents == SUM(GiftCardTransaction.amountCents),
 *      0 <= balance <= initialAmountCents, status/balance agreement.
 *   2. LoyaltyAccount.pointsBalance == SUM(LoyaltyTransaction.points),
 *      lifetimePoints == SUM(positive points) (every writer adds a
 *      positive ledger row and lifetime together; redeem/expire/admin-
 *      negative never touch lifetime).
 *   3. Order maths: subtotal == SUM(OrderItem.lineTotalCents),
 *      lineTotal == unitPrice*quantity,
 *      tax == half-up((subtotal-discount) * taxRateMilliPercent/100000),
 *      total == subtotal - discount + tax + deliveryFee + tip
 *               - giftCardApplied - pointsValue
 *      (totalCents is the amount still to pay; gift/points are payment
 *      methods — see src/modules/orders/pricing.ts), plus gift/points
 *      ledger rows matching the applied amounts (restored on cancel).
 *   4. Payment sums vs order paid state: captured (PAID /
 *      PARTIALLY_REFUNDED / REFUNDED) minus SUCCEEDED refunds == net.
 *      PAID => net == totalCents, except total 0 and pay-at-pickup
 *      collected at the counter (COLLECTED, no Payment row by design).
 *      PARTIALLY_REFUNDED / REFUNDED / unpaid states likewise; a
 *      flagged duplicate/paid-after-cancel awaiting auto-refund is a
 *      WARN (known transient), unflagged overpayment is a FAIL.
 *      Per-payment: SUCCEEDED refunds <= amount, status agrees.
 *   5. Reservation tables: no two blocking assignments overlap on one
 *      table ([startAt,endAt)); blocking rows only for PENDING /
 *      CONFIRMED / SEATED reservations and only with status ACTIVE;
 *      an active reservation naming a table has a blocking row for it.
 *   6. Event booked seats (CONFIRMED + ATTENDED + unexpired
 *      PENDING_PAYMENT holds, mirroring bookedWhere) <= capacity,
 *      per event and per tier; booking total == subtotal + tax.
 *   7. PromoCode.usedCount == non-cancelled orders carrying the promo
 *      (cancel decrements; free-delivery-on-pickup is never stored),
 *      and usedCount <= usageLimit when a limit is set.
 *   8. No negative money: every integer *Cents column except the two
 *      signed ones (GiftCardTransaction.amountCents ledger delta,
 *      priceDeltaCents modifier delta), plus points/count columns.
 *   9. Audit rows for sampled admin mutations — the mutations that
 *      leave actor evidence in the DB: Refund.requestedById =>
 *      payment.refund audit; ReservationStatusHistory.changedById =>
 *      Reservation audit by that actor; LoyaltyTransaction
 *      ADMIN_ADJUST with no orderId (admin adjust; order-cancel
 *      restores carry orderId) => loyalty.adjust audit. Audit
 *      snapshots must not contain unredacted secret keys.
 *
 * Safety: refuses a non-localhost database unless ALLOW_REMOTE_TEST_DB=1
 * (same guard as verify-db.mjs). It never writes.
 */
import { PrismaClient } from '@prisma/client';
import { assertPrismaClientFresh } from './prisma-client-freshness.mjs';

assertPrismaClientFresh();

const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  console.error(
    'FAIL: set TEST_DATABASE_URL (or DATABASE_URL) to the database to audit.',
  );
  process.exit(1);
}
let host;
try {
  host = new URL(url).hostname;
} catch {
  console.error('FAIL: TEST_DATABASE_URL/DATABASE_URL is not a valid URL.');
  process.exit(1);
}
if (
  !['localhost', '127.0.0.1', '::1'].includes(host) &&
  process.env.ALLOW_REMOTE_TEST_DB !== '1'
) {
  console.error(
    `FAIL: refusing non-localhost host "${host}". ` +
      'Set ALLOW_REMOTE_TEST_DB=1 only for a disposable test branch.',
  );
  process.exit(1);
}
const asJson = process.argv.includes('--json');
const prisma = new PrismaClient({ datasources: { db: { url } } });

const results = [];
function record(name, scanned, violations, warnings = []) {
  const status = violations.length ? 'FAIL' : warnings.length ? 'WARN' : 'PASS';
  results.push({ name, status, scanned, violations, warnings });
  if (!asJson) {
    console.log(
      `${status}  ${name} — scanned=${scanned} violations=${violations.length}` +
        (warnings.length ? ` warnings=${warnings.length}` : ''),
    );
    for (const v of violations.slice(0, 5)) console.log(`      FAIL ${v}`);
    if (violations.length > 5)
      console.log(`      … and ${violations.length - 5} more`);
    for (const w of warnings.slice(0, 5)) console.log(`      WARN ${w}`);
  }
}
const rows = (sql) => prisma.$queryRawUnsafe(sql);
const fmt = (r) =>
  Object.entries(r)
    .map(([k, v]) => `${k}=${v instanceof Date ? v.toISOString() : v}`)
    .join(' ');

async function check(name, scannedSql, violationSql, warningSql) {
  const [scannedRows, violations, warnings] = await Promise.all([
    rows(scannedSql),
    rows(violationSql),
    warningSql ? rows(warningSql) : Promise.resolve([]),
  ]);
  record(
    name,
    Number(scannedRows[0]?.n ?? 0),
    violations.map(fmt),
    warnings.map(fmt),
  );
}

async function main() {
  const version = await rows(`SELECT version() AS version`);
  if (!asJson) console.log(`PostgreSQL: ${version[0].version}`);

  // ---------------------------------------------------------- 1 gift cards
  await check(
    'gift balance == ledger sum (0<=balance<=initial, status agrees)',
    `SELECT count(*)::int AS n FROM "GiftCard"`,
    `SELECT g.id, g.code, g."balanceCents", g."initialAmountCents", g.status,
            COALESCE(t.ledger,0) AS ledger
       FROM "GiftCard" g
       LEFT JOIN (SELECT "giftCardId", SUM("amountCents") AS ledger
                    FROM "GiftCardTransaction" GROUP BY 1) t
         ON t."giftCardId" = g.id
      WHERE g."balanceCents" <> COALESCE(t.ledger,0)
         OR g."balanceCents" < 0
         OR g."balanceCents" > g."initialAmountCents"
         OR (g.status = 'FULLY_REDEEMED' AND g."balanceCents" <> 0)
         OR (g."balanceCents" = 0 AND g.status IN ('ACTIVE','PARTIALLY_REDEEMED'))`,
  );

  // ---------------------------------------------------------- 2 loyalty
  await check(
    'loyalty balance == ledger sum, lifetime == positive ledger sum',
    `SELECT count(*)::int AS n FROM "LoyaltyAccount"`,
    `SELECT a.id, a."userId", a."pointsBalance", a."lifetimePoints",
            COALESCE(t.ledger,0) AS ledger, COALESCE(t.positive,0) AS positive
       FROM "LoyaltyAccount" a
       LEFT JOIN (SELECT "accountId", SUM(points) AS ledger,
                         SUM(points) FILTER (WHERE points > 0) AS positive
                    FROM "LoyaltyTransaction" GROUP BY 1) t
         ON t."accountId" = a.id
      WHERE a."pointsBalance" <> COALESCE(t.ledger,0)
         OR a."lifetimePoints" <> COALESCE(t.positive,0)
         OR a."pointsBalance" < 0 OR a."lifetimePoints" < a."pointsBalance"`,
  );

  // ---------------------------------------------------------- 3 order maths
  await check(
    'order total == items - discount + tax + delivery + tip - gift - points',
    `SELECT count(*)::int AS n FROM "Order"`,
    `SELECT o.id, o.code, o."subtotalCents", COALESCE(i.items,0) AS items,
            o."discountCents", o."taxCents", o."deliveryFeeCents", o."tipCents",
            o."giftCardAppliedCents", o."pointsValueCents", o."totalCents"
       FROM "Order" o
       LEFT JOIN (SELECT "orderId", SUM("lineTotalCents") AS items
                    FROM "OrderItem" GROUP BY 1) i ON i."orderId" = o.id
      WHERE o."subtotalCents" <> COALESCE(i.items,0)
         OR o."taxCents" <> floor(((o."subtotalCents"-o."discountCents")
              * o."taxRateMilliPercent" + 50000) / 100000)
         OR o."totalCents" <> o."subtotalCents" - o."discountCents" + o."taxCents"
              + o."deliveryFeeCents" + o."tipCents"
              - o."giftCardAppliedCents" - o."pointsValueCents"
         OR o."commissionableBaseCents" <> o."subtotalCents" - o."discountCents"
         OR o."discountCents" > o."subtotalCents"`,
  );
  await check(
    'order item lineTotal == unitPrice * quantity',
    `SELECT count(*)::int AS n FROM "OrderItem"`,
    `SELECT id, "orderId", "unitPriceCents", quantity, "lineTotalCents"
       FROM "OrderItem"
      WHERE "lineTotalCents" <> "unitPriceCents" * quantity OR quantity <= 0`,
  );
  await check(
    'order gift/points applied == ledger rows (restored when cancelled)',
    `SELECT count(*)::int AS n FROM "Order"
      WHERE "giftCardAppliedCents" > 0 OR "pointsRedeemed" > 0
         OR "loyaltyPointsEarned" > 0`,
    `SELECT o.id, o.code, o.status, o."giftCardAppliedCents",
            COALESCE(g.net,0) AS gift_ledger_net, o."pointsRedeemed",
            COALESCE(l.redeemed,0) AS points_redeemed_ledger,
            COALESCE(l.restored,0) AS points_restored_ledger,
            o."loyaltyPointsEarned", COALESCE(l.earned,0) AS points_earned_ledger
       FROM "Order" o
       LEFT JOIN (SELECT "orderId", SUM("amountCents") AS net
                    FROM "GiftCardTransaction"
                   WHERE "orderId" IS NOT NULL GROUP BY 1) g
         ON g."orderId" = o.id
       LEFT JOIN (SELECT "orderId",
                    -COALESCE(SUM(points) FILTER (WHERE type='REDEEM'),0) AS redeemed,
                    COALESCE(SUM(points) FILTER (WHERE type='ADMIN_ADJUST'),0) AS restored,
                    COALESCE(SUM(points) FILTER (WHERE type='EARN_ORDER'),0) AS earned
                    FROM "LoyaltyTransaction"
                   WHERE "orderId" IS NOT NULL GROUP BY 1) l
         ON l."orderId" = o.id
      WHERE (o."giftCardAppliedCents" > 0 AND o."giftCardId" IS NULL)
         -- live order: gift ledger net is exactly the debit
         OR (o.status <> 'CANCELLED' AND COALESCE(g.net,0) <> -o."giftCardAppliedCents")
         -- cancelled: restored up to the debit (clamped at card face value)
         OR (o.status = 'CANCELLED'
             AND (COALESCE(g.net,0) < -o."giftCardAppliedCents" OR COALESCE(g.net,0) > 0))
         OR COALESCE(l.redeemed,0) <> o."pointsRedeemed"
         OR (o.status = 'CANCELLED' AND o."pointsRedeemed" > 0
             AND COALESCE(l.restored,0) <> o."pointsRedeemed")
         OR COALESCE(l.earned,0) <> o."loyaltyPointsEarned"`,
  );

  // ---------------------------------------------------------- 4 payments
  const orderNet = `
    SELECT o.id, o.code, o.status, o."paymentStatus", o."totalCents",
           o."refundStatus", COALESCE(p.captured,0) AS captured,
           COALESCE(p.refunded,0) AS refunded,
           COALESCE(p.captured,0) - COALESCE(p.refunded,0) AS net
      FROM "Order" o
      LEFT JOIN (
        SELECT pay."orderId",
               SUM(pay."amountCents") FILTER
                 (WHERE pay.status IN ('PAID','PARTIALLY_REFUNDED','REFUNDED')) AS captured,
               (SELECT COALESCE(SUM(r."amountCents"),0) FROM "Refund" r
                 WHERE r.status = 'SUCCEEDED'
                   AND r."paymentId" IN (SELECT id FROM "Payment"
                                          WHERE "orderId" = pay."orderId")) AS refunded
          FROM "Payment" pay
         WHERE pay.purpose = 'ORDER' AND pay."orderId" IS NOT NULL
         GROUP BY pay."orderId") p ON p."orderId" = o.id`;
  await check(
    'payment sums vs order paid state',
    `SELECT count(*)::int AS n FROM "Order"`,
    `SELECT * FROM (${orderNet}) s
      WHERE (s."paymentStatus" = 'PAID' AND s."totalCents" > 0
             AND s.net <> s."totalCents"
             -- pay-at-pickup collected at counter: PAID, no Payment row
             AND NOT (s.status = 'COLLECTED' AND s.captured = 0)
             -- flagged duplicate / paid-after-cancel: auto-refund pending
             AND NOT (s.net > s."totalCents"
                      AND s."refundStatus" LIKE 'REFUND_REQUIRED%'))
         OR (s."paymentStatus" = 'PAID' AND s."totalCents" = 0 AND s.net <> 0
             AND NOT (s.net > 0 AND s."refundStatus" LIKE 'REFUND_REQUIRED%'))
         OR (s."paymentStatus" = 'PARTIALLY_REFUNDED'
             AND NOT (s.captured = s."totalCents" AND s.refunded > 0
                      AND s.refunded < s.captured))
         OR (s."paymentStatus" = 'REFUNDED'
             AND NOT (s.captured > 0 AND s.refunded >= s.captured))
         OR (s."paymentStatus" IN ('UNPAID','PENDING','FAILED','PAY_AT_PICKUP')
             AND s.net <> 0
             AND NOT (s.status = 'CANCELLED'
                      AND s."refundStatus" LIKE 'REFUND_REQUIRED%'))`,
    `SELECT * FROM (${orderNet}) s
      WHERE s.net > s."totalCents"
        AND s."refundStatus" LIKE 'REFUND_REQUIRED%'`,
  );
  await check(
    'per-payment refund sums and status agreement',
    `SELECT count(*)::int AS n FROM "Payment"`,
    `SELECT p.id, p.purpose, p.status, p."amountCents",
            COALESCE(r.succeeded,0) AS refunded_succeeded,
            COALESCE(r.pending,0) AS refunded_pending
       FROM "Payment" p
       LEFT JOIN (SELECT "paymentId",
                    SUM("amountCents") FILTER (WHERE status='SUCCEEDED') AS succeeded,
                    SUM("amountCents") FILTER (WHERE status='PENDING') AS pending
                    FROM "Refund" GROUP BY 1) r ON r."paymentId" = p.id
      WHERE COALESCE(r.succeeded,0) + COALESCE(r.pending,0) > p."amountCents"
         OR (p.status = 'REFUNDED' AND COALESCE(r.succeeded,0) < p."amountCents")
         OR (p.status = 'PARTIALLY_REFUNDED'
             AND NOT (COALESCE(r.succeeded,0) > 0
                      AND COALESCE(r.succeeded,0) < p."amountCents"))
         OR (p.status IN ('PAID','DEPOSIT_HELD') AND COALESCE(r.succeeded,0) > 0)
         OR (p.status IN ('UNPAID','PENDING','FAILED')
             AND COALESCE(r.succeeded,0) > 0)`,
  );

  // ---------------------------------------------------------- 5 reservations
  await check(
    'no overlapping blocking table assignments',
    `SELECT count(*)::int AS n FROM "ReservationTable" WHERE blocking`,
    `SELECT a."tableId", a."reservationId" AS reservation_a,
            b."reservationId" AS reservation_b, a."startAt", a."endAt",
            b."startAt" AS start_b, b."endAt" AS end_b
       FROM "ReservationTable" a
       JOIN "ReservationTable" b
         ON b."tableId" = a."tableId" AND b.id > a.id
        AND a.blocking AND b.blocking
        AND a."startAt" < b."endAt" AND b."startAt" < a."endAt"`,
  );
  await check(
    'blocking rows match reservation status; active reservations hold their table',
    `SELECT count(*)::int AS n FROM "Reservation"`,
    `SELECT r.id, r.code, r.status, r."tableId", rt.id AS assignment_id,
            rt.blocking, rt.status AS assignment_status
       FROM "Reservation" r
       LEFT JOIN "ReservationTable" rt ON rt."reservationId" = r.id
      WHERE (rt.blocking AND r.status IN ('COMPLETED','CANCELLED','NO_SHOW'))
         OR (rt.blocking AND rt.status <> 'ACTIVE')
         OR (r.status IN ('PENDING','CONFIRMED','SEATED') AND r."tableId" IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM "ReservationTable" x
                              WHERE x."reservationId" = r.id AND x.blocking
                                AND x."tableId" = r."tableId"))`,
  );

  // ---------------------------------------------------------- 6 events
  const booked = `
    status IN ('CONFIRMED','ATTENDED')
    OR (status = 'PENDING_PAYMENT'
        AND ("holdExpiresAt" IS NULL OR "holdExpiresAt" > now()))`;
  await check(
    'event booked seats <= capacity (event and tier)',
    `SELECT count(*)::int AS n FROM "Event"`,
    `SELECT e.id, e.slug, e.capacity, COALESCE(b.booked,0) AS booked
       FROM "Event" e
       LEFT JOIN (SELECT "eventId", SUM(quantity) AS booked
                    FROM "EventBooking" WHERE ${booked} GROUP BY 1) b
         ON b."eventId" = e.id
      WHERE COALESCE(b.booked,0) > e.capacity
     UNION ALL
     SELECT t.id, t.name, t.capacity, COALESCE(b.booked,0)
       FROM "EventTier" t
       LEFT JOIN (SELECT "tierId", SUM(quantity) AS booked
                    FROM "EventBooking" WHERE ${booked} GROUP BY 1) b
         ON b."tierId" = t.id
      WHERE t.capacity IS NOT NULL AND COALESCE(b.booked,0) > t.capacity`,
    `SELECT id, code, status, "holdExpiresAt" FROM "EventBooking"
      WHERE status = 'PENDING_PAYMENT' AND "holdExpiresAt" <= now()`,
  );
  await check(
    'event booking total == subtotal + tax',
    `SELECT count(*)::int AS n FROM "EventBooking"`,
    `SELECT id, code, quantity, "subtotalCents", "taxCents", "totalCents"
       FROM "EventBooking"
      WHERE "totalCents" <> "subtotalCents" + "taxCents" OR quantity <= 0`,
  );

  // ---------------------------------------------------------- 7 promos
  await check(
    'promo usedCount == live orders carrying it, within usageLimit',
    `SELECT count(*)::int AS n FROM "PromoCode"`,
    `SELECT p.id, p.code, p."usedCount", p."usageLimit",
            COALESCE(o.live_orders,0) AS live_orders
       FROM "PromoCode" p
       LEFT JOIN (SELECT "promoCodeId", count(*) AS live_orders
                    FROM "Order"
                   WHERE "promoCodeId" IS NOT NULL AND status <> 'CANCELLED'
                   GROUP BY 1) o ON o."promoCodeId" = p.id
      WHERE p."usedCount" <> COALESCE(o.live_orders,0)
         OR (p."usageLimit" IS NOT NULL AND p."usedCount" > p."usageLimit")
         OR p."usedCount" < 0`,
  );

  // ---------------------------------------------------------- 8 negative money
  const moneyColumns = await rows(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type = 'integer'
        AND column_name LIKE '%Cents'
        AND column_name NOT IN ('priceDeltaCents')
        AND NOT (table_name = 'GiftCardTransaction' AND column_name = 'amountCents')
      ORDER BY 1, 2`,
  );
  const ident = (s) => {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(s)) throw new Error(`unsafe identifier ${s}`);
    return `"${s}"`;
  };
  const negativeUnion = moneyColumns
    .map(
      (c) =>
        `SELECT '${c.table_name}.${c.column_name}' AS col, count(*)::int AS bad
           FROM ${ident(c.table_name)} WHERE ${ident(c.column_name)} < 0`,
    )
    .join('\nUNION ALL\n');
  const [negMoney, negCounts] = await Promise.all([
    rows(`SELECT * FROM (${negativeUnion}) s WHERE bad > 0`),
    rows(
      `SELECT 'LoyaltyAccount.pointsBalance' AS col, count(*)::int AS bad
         FROM "LoyaltyAccount" WHERE "pointsBalance" < 0 OR "lifetimePoints" < 0
       UNION ALL SELECT 'LoyaltyTransaction.balanceAfter', count(*)::int
         FROM "LoyaltyTransaction" WHERE "balanceAfter" < 0
       UNION ALL SELECT 'Order.points', count(*)::int FROM "Order"
         WHERE "pointsRedeemed" < 0 OR "loyaltyPointsEarned" < 0
       UNION ALL SELECT 'Event.capacity', count(*)::int FROM "Event"
         WHERE capacity <= 0
       UNION ALL SELECT 'Reservation.partySize/deposit', count(*)::int
         FROM "Reservation" WHERE "partySize" <= 0 OR "depositRequiredCents" < 0`,
    ),
  ]);
  record(
    'no negative money / points / counts',
    moneyColumns.length + 5,
    [...negMoney, ...negCounts].filter((r) => Number(r.bad) > 0).map(fmt),
  );

  // ---------------------------------------------------------- 9 audit sample
  await check(
    'audit rows for sampled admin mutations (refund / reservation / loyalty adjust)',
    `SELECT (SELECT count(*) FROM "Refund" WHERE "requestedById" IS NOT NULL)
          + (SELECT count(*) FROM "ReservationStatusHistory"
              WHERE "changedById" IS NOT NULL)
          + (SELECT count(*) FROM "LoyaltyTransaction"
              WHERE type = 'ADMIN_ADJUST' AND "orderId" IS NULL) AS n`,
    `SELECT 'refund' AS sample, r.id, r."paymentId", r."requestedById" AS actor
       FROM "Refund" r
      WHERE r."requestedById" IS NOT NULL AND r.status = 'SUCCEEDED'
        AND NOT EXISTS (SELECT 1 FROM "AuditLog" a
                         WHERE a."entityType" = 'Payment'
                           AND a."entityId" = r."paymentId"
                           AND a.action = 'payment.refund'
                           AND a."actorId" = r."requestedById")
     UNION ALL
     SELECT 'reservation', h.id, h."reservationId", h."changedById"
       FROM "ReservationStatusHistory" h
      WHERE h."changedById" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "AuditLog" a
                         WHERE a."entityType" = 'Reservation'
                           AND a."entityId" = h."reservationId"
                           AND a."actorId" = h."changedById")
     UNION ALL
     SELECT 'loyalty-adjust', t.id, t."accountId", NULL
       FROM "LoyaltyTransaction" t
      WHERE t.type = 'ADMIN_ADJUST' AND t."orderId" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "AuditLog" a
                         WHERE a."entityType" = 'LoyaltyAccount'
                           AND a."entityId" = t."accountId"
                           AND a.action = 'loyalty.adjust')`,
  );
  await check(
    'audit snapshots carry no unredacted secret keys',
    `SELECT count(*)::int AS n FROM "AuditLog"`,
    `SELECT id, action, "entityType", "entityId" FROM "AuditLog"
      WHERE (before::text ~* '"(password|passwd|secret|token|api[-_]?key|authorization|cookie|pinHash|codeHash|clientSecret)"\\s*:\\s*"(?!\\[redacted\\])')
         OR (after::text  ~* '"(password|passwd|secret|token|api[-_]?key|authorization|cookie|pinHash|codeHash|clientSecret)"\\s*:\\s*"(?!\\[redacted\\])')`,
  );
}

main()
  .catch((err) => {
    console.error('FAIL: invariant audit threw:', err);
    results.push({ name: 'uncaught error', status: 'FAIL', scanned: 0, violations: [String(err)], warnings: [] });
  })
  .finally(async () => {
    await prisma.$disconnect();
    const failed = results.filter((r) => r.status === 'FAIL');
    const warned = results.filter((r) => r.status === 'WARN');
    if (asJson) {
      console.log(JSON.stringify({ results }, null, 2));
    } else {
      console.log(
        `RESULT: ${failed.length ? 'FAIL' : 'PASS'} — ${results.length} checks, ` +
          `${failed.length} failed, ${warned.length} with warnings.`,
      );
    }
    process.exit(failed.length ? 1 : 0);
  });
