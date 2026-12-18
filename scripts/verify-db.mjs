#!/usr/bin/env node
/**
 * Real-PostgreSQL verification for a migrated + seeded test database.
 *
 * Usage (from this package's root folder, after `prisma migrate deploy`
 * and `prisma db seed` have been run against the SAME database).
 * Point it at a FRESH migrated+seeded TEST database: the seed-count
 * checks are exact (32 menu items, 19 tables, 128 reviews, demo loyalty
 * 717), so a lived-in database with admin-added rows will fail them —
 * that is the check working, not data loss.
 *
 *   TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/ember_test \
 *     node scripts/verify-db.mjs
 *
 * Windows PowerShell:
 *   $env:TEST_DATABASE_URL="postgresql://user:pass@localhost:5432/ember_test"
 *   node scripts/verify-db.mjs
 *
 * What it proves:
 *   1. Seed counts (users / menu items / tables / reviews / demo loyalty 717).
 *   2. The GiST exclusion constraint `ReservationTable_no_overlapping_blocking`
 *      (migration 0001_init) rejects overlapping BLOCKING assignments for the
 *      same table even when two transactions race, while adjacent
 *      (non-overlapping, [) range) and non-blocking rows succeed.
 *   3. All rows it creates are deleted again (cleanup in `finally`).
 *
 * Safety: refuses a non-localhost database unless ALLOW_REMOTE_TEST_DB=1,
 * so it cannot be pointed at production by accident. It only ever deletes
 * the reservation rows it created itself (unique EO-RES-VERIFY-* codes).
 *
 * Exit code 0 = every assertion passed. Any failure exits 1 with the
 * exact assertion / database error. Nothing is silently skipped.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { assertPrismaClientFresh } from './prisma-client-freshness.mjs';

assertPrismaClientFresh();

const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  console.error(
    'FAIL: set TEST_DATABASE_URL (or DATABASE_URL) to a migrated+seeded test database.',
  );
  process.exit(1);
}
let host;
try {
  host = new URL(url).hostname;
} catch {
  console.error(
    'FAIL: TEST_DATABASE_URL/DATABASE_URL is not a valid URL. ' +
      'Expected e.g. postgresql://user:password@localhost:5432/ember_oak',
  );
  process.exit(1);
}
const isLocal = ['localhost', '127.0.0.1', '::1'].includes(host);
if (!isLocal && process.env.ALLOW_REMOTE_TEST_DB !== '1') {
  console.error(
    `FAIL: refusing non-localhost host "${host}". ` +
      'Set ALLOW_REMOTE_TEST_DB=1 only for a disposable Neon/CI test branch.',
  );
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url } } });
const failures = [];
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
}

const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
const createdReservationIds = [];
let codeAttemptHash = null;

async function makeReservation(table, startsAt) {
  const reservation = await prisma.reservation.create({
    data: {
      code: `EO-RES-VERIFY-${suffix}-${createdReservationIds.length + 1}`,
      areaId: table.areaId,
      tableId: table.id,
      guestName: 'DB Verification (delete me)',
      guestPhone: '+10000000000',
      partySize: 2,
      date: startsAt,
      time: '19:00',
      startsAt,
      endsAt: new Date(startsAt.getTime() + 105 * 60_000),
      status: 'CONFIRMED',
    },
  });
  createdReservationIds.push(reservation.id);
  return reservation;
}

/** Insert one ReservationTable row inside a transaction that then sleeps,
 *  so two racing transactions genuinely overlap in time. */
function insertBlockingInTx(reservationId, tableId, startAt, endAt, blocking, holdMs) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "ReservationTable"
          ("id", "reservationId", "tableId", "startAt", "endAt",
           "blocking", "status", "createdAt", "updatedAt")
        VALUES
          (${randomUUID()}, ${reservationId}, ${tableId}, ${startAt}, ${endAt},
           ${blocking}, 'ACTIVE'::"ReservationTableStatus", now(), now())`;
      if (holdMs > 0) {
        // ::text — Prisma cannot deserialize pg_sleep's void return,
        // which previously aborted BOTH racing transactions.
        await tx.$queryRaw`SELECT pg_sleep(${holdMs / 1000})::text AS slept`;
      }
    },
    { timeout: 20_000, maxWait: 20_000 },
  );
}

async function main() {
  const versionRows = await prisma.$queryRaw`SELECT version() AS version`;
  console.log(`PostgreSQL: ${versionRows[0].version}`);

  // ---------------------------------------------------------- seed counts
  const [users, menuItems, tables, reviews, owner, demo] = await Promise.all([
    prisma.user.count(),
    prisma.menuItem.count(),
    prisma.restaurantTable.count(),
    prisma.review.count(),
    prisma.user.findUnique({
      where: { email: process.env.SEED_OWNER_EMAIL || 'owner@emberandoak.com' },
      select: { id: true, role: true },
    }),
    prisma.user.findUnique({
      where: { email: process.env.SEED_DEMO_CUSTOMER_EMAIL || 'demo@emberandoak.com' },
      select: { id: true, loyaltyAccount: { select: { pointsBalance: true } } },
    }),
  ]);
  console.log(
    JSON.stringify({ users, menuItems, tables, reviews }, null, 2),
  );
  check('seeded users >= 6 (owner, demo, manager, host, kitchen, staff)', users >= 6, `users=${users}`);
  check('owner user exists with role OWNER', owner?.role === 'OWNER');
  check('demo user exists', Boolean(demo));
  check('menu items = 32 (seed canon)', menuItems === 32, `menuItems=${menuItems}`);
  check('restaurant tables = 19 (8 dining + 4 bar + 6 patio + 1 chef counter)', tables === 19, `tables=${tables}`);
  check('reviews = 128 (seed canon)', reviews === 128, `reviews=${reviews}`);
  check(
    'demo loyalty pointsBalance = 717',
    demo?.loyaltyAccount?.pointsBalance === 717,
    `pointsBalance=${demo?.loyaltyAccount?.pointsBalance}`,
  );

  const constraint = await prisma.$queryRaw`
    SELECT conname FROM pg_constraint
    WHERE conname = 'ReservationTable_no_overlapping_blocking'`;
  check('exclusion constraint exists', constraint.length === 1);

  // ------------------------------------------- concurrency / overlap proof
  const table = await prisma.restaurantTable.findFirst({ orderBy: { label: 'asc' } });
  if (!table) throw new Error('No RestaurantTable rows — was the seed run?');

  // Far-future window unique to this run, so seed data cannot interfere.
  const base = new Date(Date.UTC(2035, 0, 1, 19, 0, 0) + (Date.now() % 86_400_000));
  const start = base;
  const end = new Date(base.getTime() + 105 * 60_000);
  const overlapStart = new Date(base.getTime() + 30 * 60_000);
  const overlapEnd = new Date(base.getTime() + 135 * 60_000);

  const r1 = await makeReservation(table, start);
  const r2 = await makeReservation(table, overlapStart);
  const r3 = await makeReservation(table, end); // adjacent: starts at r1 end
  const r4 = await makeReservation(table, start); // non-blocking overlap

  const raced = await Promise.allSettled([
    insertBlockingInTx(r1.id, table.id, start, end, true, 600),
    insertBlockingInTx(r2.id, table.id, overlapStart, overlapEnd, true, 600),
  ]);
  const fulfilled = raced.filter((r) => r.status === 'fulfilled');
  const rejected = raced.filter((r) => r.status === 'rejected');
  check(
    'racing overlapping blocking inserts: exactly one commits',
    fulfilled.length === 1 && rejected.length === 1,
    `fulfilled=${fulfilled.length} rejected=${rejected.length}`,
  );
  for (const [i, r] of raced.entries()) {
    if (r.status === 'rejected') {
      const message = String(r.reason?.message ?? r.reason);
      console.log(`  racing tx ${i} rejected: ${message.replace(/\s+/g, ' ').slice(0, 400)}`);
    }
  }
  if (rejected.length === 1) {
    const message = String(rejected[0].reason?.message ?? rejected[0].reason);
    // GiST speculative insertion can also surface as a deadlock
    // (40P01) depending on lock ordering; either way exactly one
    // transaction committed, which is the invariant that matters.
    check(
      'rejection is exclusion constraint (23P01) or deadlock (40P01)',
      message.includes('ReservationTable_no_overlapping_blocking') ||
        message.includes('23P01') ||
        message.includes('40P01') ||
        /exclusion|deadlock/i.test(message),
    );
  }

  // Adjacent [start,end) + [end, ...) must NOT conflict with the winner.
  // If r2 (19:30-21:15) won the race, r3 at 20:45 would overlap r2, so
  // place the adjacent row after whichever window actually committed.
  const winnerEnd = raced[0].status === 'fulfilled' ? end : overlapEnd;
  await insertBlockingInTx(
    r3.id, table.id, winnerEnd, new Date(winnerEnd.getTime() + 60 * 60_000), true, 0,
  );
  check('adjacent non-overlapping blocking insert succeeds', true);

  // A released / non-blocking row may overlap freely.
  await insertBlockingInTx(r4.id, table.id, start, end, false, 0);
  check('non-blocking overlapping insert succeeds', true);

  // --------------------------------- code-attempt limiter atomicity
  const { createHash } = await import('node:crypto');
  const codeHash = createHash('sha256').update(`VERIFY-${suffix}`).digest('hex');
  codeAttemptHash = codeHash;
  const now = new Date();
  const resetAt = new Date(now.getTime() + 10 * 60_000);
  await Promise.all(
    Array.from({ length: 20 }, () =>
      prisma.$executeRaw`
        INSERT INTO "CodeVerificationAttempt"
          ("id", "codeHash", "count", "resetAt", "createdAt", "updatedAt")
        VALUES (${randomUUID()}, ${codeHash}, 1, ${resetAt}, ${now}, ${now})
        ON CONFLICT ("codeHash") DO UPDATE SET
          "count" = CASE
            WHEN "CodeVerificationAttempt"."resetAt" <= ${now} THEN 1
            ELSE "CodeVerificationAttempt"."count" + 1
          END,
          "resetAt" = CASE
            WHEN "CodeVerificationAttempt"."resetAt" <= ${now} THEN ${resetAt}
            ELSE "CodeVerificationAttempt"."resetAt"
          END,
          "updatedAt" = ${now}`,
    ),
  );
  const attempt = await prisma.codeVerificationAttempt.findUnique({
    where: { codeHash },
    select: { count: true },
  });
  check(
    'code-attempt limiter: 20 concurrent failures count exactly 20',
    attempt?.count === 20,
    `count=${attempt?.count}`,
  );
  await prisma.codeVerificationAttempt.deleteMany({ where: { codeHash } });
}

main()
  .catch((err) => {
    console.error('FAIL: verification threw:', err);
    failures.push('uncaught error');
  })
  .finally(async () => {
    // Cleanup: ReservationTable rows cascade-delete with their Reservation.
    if (codeAttemptHash) {
      await prisma.codeVerificationAttempt
        .deleteMany({ where: { codeHash: codeAttemptHash } })
        .catch(() => undefined);
    }
    if (createdReservationIds.length > 0) {
      const deleted = await prisma.reservation.deleteMany({
        where: { id: { in: createdReservationIds } },
      });
      console.log(`cleanup: deleted ${deleted.count} verification reservation(s)`);
    }
    await prisma.$disconnect();
    if (failures.length > 0) {
      console.error(`RESULT: FAIL (${failures.length}): ${failures.join('; ')}`);
      process.exit(1);
    }
    console.log('RESULT: PASS — seed counts + exclusion-constraint concurrency verified.');
  });
