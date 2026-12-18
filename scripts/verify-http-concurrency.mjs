#!/usr/bin/env node
/**
 * Round-6 live HTTP concurrency / integration proof (real PostgreSQL).
 *
 * Boots NOTHING itself: start the built API against a migrated+seeded
 * TEST database first (stub Stripe mode, i.e. no STRIPE_* keys, so the
 * unsigned-webhook demo path is exercised), then run this script.
 * Stale-artifact warning (round 45C audit): this script cannot verify
 * that the already-running server was built from the current src/ —
 * a server started from an old dist/ would be verified instead of the
 * current code. Always `npm run build` immediately before starting
 * the API for this proof. (The Prisma client used for the read-only
 * DB checks IS guarded: see prisma-client-freshness.mjs.)
 * All actions go over real HTTP in parallel; Prisma is used read-only
 * afterwards to verify the invariants in the database itself.
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:54329/ember_r6 \
 *   SEED_OWNER_PASSWORD=... SEED_DEMO_CUSTOMER_PASSWORD=... \
 *   BASE_URL=http://127.0.0.1:4106 \
 *     node scripts/verify-http-concurrency.mjs
 *
 * Windows PowerShell: set the same variables with $env:NAME = '...'
 *
 * What it proves (each check prints PASS/FAIL with exact counts):
 *   1. Parallel same-slot reservation creates: exactly the area's table
 *      capacity succeeds, the rest conflict, no table double-booked.
 *   2. Parallel gift-card redemption exceeding the balance: applied
 *      total never exceeds the balance, balance never negative.
 *   3. Parallel loyalty redemption: exactly the affordable number of
 *      redemption blocks succeeds, points never negative.
 *   4. Duplicate webhook delivery (same event id, parallel + replay):
 *      payment/order side effects applied exactly once.
 *   5. Idempotency-Key replay storm on order create: exactly one order
 *      row; replays return it, different body with same key is 409.
 *   6. Parallel event booking for the last seats: exactly capacity
 *      confirmed, the rest sold-out, never oversold.
 *
 * Safety: refuses non-localhost BASE_URL / DATABASE_URL unless
 * ALLOW_REMOTE_TEST_DB=1. It creates real rows (reservations, orders,
 * a gift card, an event) and adjusts the demo loyalty balance to a
 * known value — run it only against a disposable test database.
 * Exit code 0 = every assertion passed.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { assertPrismaClientFresh } from './prisma-client-freshness.mjs';

assertPrismaClientFresh();

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');
const DB_URL = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;
const OWNER_EMAIL = process.env.SEED_OWNER_EMAIL || 'owner@emberandoak.com';
const DEMO_EMAIL = process.env.SEED_DEMO_CUSTOMER_EMAIL || 'demo@emberandoak.com';

for (const [name, value] of [
  ['DATABASE_URL', DB_URL],
  ['SEED_OWNER_PASSWORD', process.env.SEED_OWNER_PASSWORD],
  ['SEED_DEMO_CUSTOMER_PASSWORD', process.env.SEED_DEMO_CUSTOMER_PASSWORD],
]) {
  if (!value) {
    console.error(`FAIL: set ${name} (see script header).`);
    process.exit(1);
  }
}
const isLocal = (u) => {
  try { return ['localhost', '127.0.0.1', '::1'].includes(new URL(u).hostname); }
  catch { return false; }
};
if ((!isLocal(BASE) || !isLocal(DB_URL)) && process.env.ALLOW_REMOTE_TEST_DB !== '1') {
  console.error('FAIL: refusing non-localhost BASE_URL/DATABASE_URL (set ALLOW_REMOTE_TEST_DB=1 only for a disposable test DB).');
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
const failures = [];
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
}
const tally = (rs) => rs.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});

async function http(method, path, { body, token, headers } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json, data: json?.data, code: json?.code };
}
/** Fire all thunks in the same tick so requests genuinely race. */
const parallel = (thunks) => Promise.all(thunks.map((t) => t()));

async function login(email, password) {
  const r = await http('POST', '/api/v1/auth/login', { body: { email, password } });
  if (r.status !== 200) throw new Error(`login ${email} -> ${r.status} ${JSON.stringify(r.json)}`);
  return { token: r.data.tokens.accessToken, user: r.data.user };
}

/** Local (America/New_York) date string offset by n days from today. */
function localDatePlus(n) {
  const now = new Date(Date.now() + n * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
}

async function main() {
  const version = await prisma.$queryRaw`SELECT version() AS version`;
  console.log(`PostgreSQL: ${version[0].version}`);
  console.log(`API: ${BASE}  runId=${runId}`);
  const health = await http('GET', '/health/ready');
  check('health/ready', health.status === 200 && health.data?.database === 'up', `status=${health.status}`);

  const owner = await login(OWNER_EMAIL, process.env.SEED_OWNER_PASSWORD);
  const demo = await login(DEMO_EMAIL, process.env.SEED_DEMO_CUSTOMER_PASSWORD);

  // Most expensive live menu item: order totals comfortably exceed the
  // gift-card balance / loyalty block value used below.
  const item = await prisma.menuItem.findFirst({
    where: { status: 'LIVE', deletedAt: null },
    orderBy: { priceCents: 'desc' },
    include: {
      variants: { orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }] },
      itemModifierGroups: {
        include: { modifierGroup: { include: { options: { orderBy: { sortOrder: 'asc' } } } } },
      },
    },
  });
  if (!item) throw new Error('No LIVE menu item — was the seed run?');
  // Items with variants require an explicit variantId, and required
  // modifier groups require minSelect choices, on the order line.
  const modifierOptionIds = item.itemModifierGroups.flatMap(({ modifierGroup: g }) =>
    g.options.slice(0, Math.max(g.isRequired ? 1 : 0, g.minSelect)).map((o) => o.id));
  const orderLine = {
    menuItemId: item.id, quantity: 2,
    ...(item.variants.length ? { variantId: item.variants[0].id } : {}),
    ...(modifierOptionIds.length ? { modifierOptionIds } : {}),
  };

  // ------------------------------------------------ 1. reservations
  // Bar area, party of 2: capacity = number of active bar tables that
  // seat 2 (seed: 2,2,2,4 -> 4). Find a clean 19:00 slot (availability
  // API + no pre-existing blocking rows overlapping it).
  const bar = await prisma.diningArea.findFirst({ where: { slug: 'bar' } });
  if (!bar) throw new Error('No bar dining area — was the seed run?');
  const capacity = await prisma.restaurantTable.count({
    where: { areaId: bar.id, isActive: true, seats: { gte: 2 } },
  });
  let slot = null;
  for (let d = 2; d <= 27 && !slot; d++) {
    const date = localDatePlus(d);
    const av = await http('POST', '/api/v1/public/reservations/availability', {
      body: { date, partySize: 2, areaSlug: 'bar' },
    });
    const s = av.data?.slots?.find((x) => x.time === '19:00' && x.available);
    if (!s) continue;
    const startsAt = new Date(s.startsAt);
    const endsAt = new Date(startsAt.getTime() + (s.durationMinutes || 105) * 60_000);
    const preExisting = await prisma.reservationTable.count({
      where: {
        blocking: true,
        table: { areaId: bar.id },
        startAt: { lt: endsAt },
        endAt: { gt: startsAt },
      },
    });
    if (preExisting === 0) slot = { date, time: s.time, startsAt, endsAt };
  }
  if (!slot) throw new Error('No clean bar 19:00 slot in the next 27 days');
  const RES_N = 12;
  const resResults = await parallel(Array.from({ length: RES_N }, (_, i) => () =>
    http('POST', '/api/v1/public/reservations', {
      body: {
        date: slot.date, time: slot.time, partySize: 2, areaSlug: 'bar',
        guestName: `R6 Race ${runId} ${i}`,
        guestPhone: `+1212555${String(1000 + i)}`,
        guestEmail: `r6-res-${runId}-${i}@example.com`,
      },
    })));
  const resOk = resResults.filter((r) => r.status === 201);
  const resConflict = resResults.filter((r) => r.status === 409 || r.status === 400);
  check(
    `reservations: exactly capacity (${capacity}) of ${RES_N} parallel same-slot creates succeed`,
    resOk.length === capacity && resConflict.length === RES_N - capacity,
    `slot=${slot.date} ${slot.time} bar party=2 statuses=${JSON.stringify(tally(resResults))} codes=${JSON.stringify(resResults.filter(r=>r.status!==201).map(r=>r.code))}`,
  );
  const blocking = await prisma.reservationTable.findMany({
    where: {
      blocking: true, table: { areaId: bar.id },
      startAt: { lt: slot.endsAt }, endAt: { gt: slot.startsAt },
      reservation: { guestEmail: { startsWith: `r6-res-${runId}-` } },
    },
    select: { tableId: true, reservationId: true },
  });
  check(
    'reservations: DB blocking rows = capacity, each on a distinct table (no double-book)',
    blocking.length === capacity &&
      new Set(blocking.map((b) => b.tableId)).size === capacity &&
      new Set(blocking.map((b) => b.reservationId)).size === capacity,
    `blocking=${blocking.length} distinctTables=${new Set(blocking.map((b) => b.tableId)).size}`,
  );

  // Scheduled order time: same dinner slot (kitchen open), <= 7 days out
  // for orders — rescan availability within 6 days if the slot is far.
  let scheduledFor = slot.startsAt;
  if (scheduledFor.getTime() > Date.now() + 6 * 86_400_000) {
    for (let d = 1; d <= 6; d++) {
      const av = await http('POST', '/api/v1/public/reservations/availability', {
        body: { date: localDatePlus(d), partySize: 2 },
      });
      const s = av.data?.slots?.find((x) => x.time === '19:00' && x.available);
      if (s) { scheduledFor = new Date(s.startsAt); break; }
    }
  }
  const orderBody = (extra) => ({
    type: 'PICKUP',
    items: [orderLine],
    guestName: `R6 ${runId}`,
    guestPhone: '+12125550123',
    paymentMethod: 'PAY_AT_PICKUP',
    scheduledFor: scheduledFor.toISOString(),
    ...extra,
  });

  // ------------------------------------------------ 2. gift card
  const GC_AMOUNT = 2000;
  const issued = await http('POST', '/api/v1/admin/gift-cards/issue', {
    token: owner.token,
    body: { amountCents: GC_AMOUNT, reason: `r6 concurrency ${runId}`, recipientName: 'R6 Race' },
  });
  if (issued.status !== 201) throw new Error(`gift issue -> ${issued.status} ${JSON.stringify(issued.json)}`);
  const gcCode = issued.data.redemptionCode;
  const GC_N = 6;
  const gcResults = await parallel(Array.from({ length: GC_N }, (_, i) => () =>
    http('POST', '/api/v1/public/orders', {
      body: orderBody({ giftCardCode: gcCode, guestEmail: `r6-gc-${runId}-${i}@example.com` }),
    })));
  const gcOk = gcResults.filter((r) => r.status === 201);
  const gcCard = await prisma.giftCard.findUnique({ where: { id: issued.data.id } });
  const gcApplied = await prisma.order.aggregate({
    where: { giftCardId: issued.data.id }, _sum: { giftCardAppliedCents: true }, _count: true,
  });
  const gcRedemptions = await prisma.giftCardRedemption.count({ where: { giftCardId: issued.data.id } });
  check(
    `gift card: ${GC_N} parallel redemptions of ${GC_AMOUNT}c against ${GC_AMOUNT}c balance — exactly 1 succeeds`,
    gcOk.length === 1,
    `statuses=${JSON.stringify(tally(gcResults))} codes=${JSON.stringify(gcResults.filter(r=>r.status!==201).map(r=>r.code))}`,
  );
  check(
    'gift card: balance ends at 0 (never negative), applied total = balance, 1 redemption row',
    gcCard.balanceCents === 0 &&
      gcApplied._sum.giftCardAppliedCents === GC_AMOUNT &&
      gcRedemptions === 1,
    `balance=${gcCard.balanceCents} status=${gcCard.status} applied=${gcApplied._sum.giftCardAppliedCents} orders=${gcApplied._count} redemptions=${gcRedemptions}`,
  );

  // ------------------------------------------------ 3. loyalty
  const rules = (await http('GET', '/api/v1/public/loyalty/rules')).data;
  const block = rules.redeemPoints;
  const mineBefore = (await http('GET', '/api/v1/account/loyalty', { token: demo.token })).data;
  const balanceBefore = mineBefore.pointsBalance ?? mineBefore.account?.pointsBalance;
  const target = block * 2; // exactly two redemption blocks affordable
  if (balanceBefore !== target) {
    const adj = await http('POST', `/api/v1/admin/loyalty/members/${demo.user.id}/adjust`, {
      token: owner.token,
      body: { deltaPoints: target - balanceBefore, reason: `r6 concurrency setup ${runId}` },
    });
    if (adj.status !== 201 && adj.status !== 200) {
      throw new Error(`loyalty adjust -> ${adj.status} ${JSON.stringify(adj.json)}`);
    }
  }
  const LOY_N = 6;
  const loyResults = await parallel(Array.from({ length: LOY_N }, (_, i) => () =>
    http('POST', '/api/v1/public/orders', {
      token: demo.token,
      body: orderBody({
        userId: demo.user.id, pointsToRedeem: block,
        guestName: 'Demo Guest', guestPhone: demo.user.phone || '+12125550199',
        guestEmail: `r6-loy-${runId}-${i}@example.com`,
      }),
    })));
  const loyOk = loyResults.filter((r) => r.status === 201);
  const loyAccount = await prisma.loyaltyAccount.findUnique({ where: { userId: demo.user.id } });
  const loyRedeemTx = await prisma.loyaltyTransaction.count({
    where: { accountId: loyAccount.id, type: 'REDEEM', reason: { contains: 'Redeemed on order' },
      createdAt: { gte: new Date(Date.now() - 10 * 60_000) } },
  });
  check(
    `loyalty: ${LOY_N} parallel redeems of ${block} pts against ${target} pts — exactly 2 succeed`,
    loyOk.length === 2,
    `statuses=${JSON.stringify(tally(loyResults))} codes=${JSON.stringify(loyResults.filter(r=>r.status!==201).map(r=>r.code))}`,
  );
  check(
    'loyalty: points balance ends at 0 (never negative)',
    loyAccount.pointsBalance === 0,
    `balance=${loyAccount.pointsBalance} redeemTx(last10m)=${loyRedeemTx}`,
  );

  // ------------------------------------------------ 4. duplicate webhook
  const cardOrder = await http('POST', '/api/v1/public/orders', {
    body: orderBody({ paymentMethod: 'CARD', guestEmail: `r6-wh-${runId}@example.com` }),
  });
  if (cardOrder.status !== 201 || !cardOrder.data.payment?.paymentId) {
    throw new Error(`card order -> ${cardOrder.status} ${JSON.stringify(cardOrder.json)}`);
  }
  const paymentId = cardOrder.data.payment.paymentId;
  const paymentBefore = await prisma.payment.findUnique({ where: { id: paymentId } });
  const eventId = `evt_r6_${runId}`;
  const webhookBody = {
    id: eventId,
    type: 'payment_intent.succeeded',
    data: { object: {
      id: paymentBefore.providerRef || `pi_r6_${runId}`,
      status: 'succeeded',
      amount_received: paymentBefore.amountCents,
      currency: paymentBefore.currency,
      metadata: { paymentId },
    } },
  };
  const WH_N = 10;
  const whResults = await parallel(Array.from({ length: WH_N }, () => () =>
    http('POST', '/api/v1/payments/stripe/webhook', { body: webhookBody })));
  const whReplay = await http('POST', '/api/v1/payments/stripe/webhook', { body: webhookBody });
  const whOk = whResults.filter((r) => r.status === 200);
  const applied = whResults.filter((r) => r.data?.outcome === 'applied-success');
  const stripeEvents = await prisma.stripeEvent.count({ where: { stripeEventId: eventId } });
  const paymentAfter = await prisma.payment.findUnique({ where: { id: paymentId } });
  const orderAfter = await prisma.order.findUnique({ where: { id: cardOrder.data.id } });
  const paidOutbox = await prisma.outboxEvent.count({
    where: { aggregateId: cardOrder.data.id, eventType: 'order.paid' },
  });
  check(
    `webhook: ${WH_N} parallel duplicate deliveries + 1 replay all acknowledged, applied exactly once`,
    whOk.length === WH_N && whReplay.status === 200 && applied.length === 1 &&
      whResults.filter((r) => r.data?.duplicate).length === WH_N - 1,
    `statuses=${JSON.stringify(tally(whResults))} appliedSuccess=${applied.length} duplicates=${whResults.filter(r=>r.data?.duplicate).length} replayDuplicate=${whReplay.data?.duplicate}`,
  );
  check(
    'webhook: one StripeEvent row, payment PAID, order PAID, exactly one order.paid outbox event',
    stripeEvents === 1 && paymentAfter.status === 'PAID' &&
      orderAfter.paymentStatus === 'PAID' && paidOutbox === 1,
    `stripeEvents=${stripeEvents} payment=${paymentAfter.status} orderPayment=${orderAfter.paymentStatus} orderPaidOutbox=${paidOutbox}`,
  );

  // ------------------------------------------------ 5. idempotency storm
  const idemKey = randomUUID();
  const idemBody = orderBody({ guestEmail: `r6-idem-${runId}@example.com` });
  const ID_N = 10;
  const idResults = await parallel(Array.from({ length: ID_N }, () => () =>
    http('POST', '/api/v1/public/orders', {
      body: idemBody, headers: { 'idempotency-key': idemKey },
    })));
  const idOk = idResults.filter((r) => r.status === 201);
  const idCodes = new Set(idOk.map((r) => r.data?.code));
  const idOrders = await prisma.order.count({ where: { guestEmail: idemBody.guestEmail } });
  const replay = await http('POST', '/api/v1/public/orders', {
    body: idemBody, headers: { 'idempotency-key': idemKey },
  });
  const diffBody = await http('POST', '/api/v1/public/orders', {
    body: { ...idemBody, guestName: 'R6 Different Body' },
    headers: { 'idempotency-key': idemKey },
  });
  const idOrdersAfter = await prisma.order.count({ where: { guestEmail: idemBody.guestEmail } });
  check(
    `idempotency: ${ID_N} parallel same-key order creates produce exactly 1 order`,
    idOrders === 1 && idOk.length >= 1 && idCodes.size === 1,
    `statuses=${JSON.stringify(tally(idResults))} successCodes=${JSON.stringify([...idCodes])} dbOrders=${idOrders}`,
  );
  check(
    'idempotency: sequential replay returns original order; same key + different body is 409',
    replay.status === 201 && replay.data?.code === [...idCodes][0] &&
      diffBody.status === 409 && diffBody.code === 'IDEMPOTENCY_CONFLICT' &&
      idOrdersAfter === 1,
    `replay=${replay.status}/${replay.data?.code} diffBody=${diffBody.status}/${diffBody.code} dbOrdersAfter=${idOrdersAfter}`,
  );

  // ------------------------------------------------ 6. event last seats
  const EV_CAPACITY = 3;
  const ev = await http('POST', '/api/v1/admin/events', {
    token: owner.token,
    body: {
      slug: `r6-race-${runId}`, title: `R6 Race Event ${runId}`,
      category: 'FREE', status: 'PUBLISHED', isFree: true,
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 3 * 86_400_000 + 2 * 3_600_000).toISOString(),
      capacity: EV_CAPACITY,
    },
  });
  if (ev.status !== 201) throw new Error(`event create -> ${ev.status} ${JSON.stringify(ev.json)}`);
  const EV_N = 12;
  const evResults = await parallel(Array.from({ length: EV_N }, (_, i) => () =>
    http('POST', `/api/v1/public/events/${ev.data.id}/bookings`, {
      body: {
        guestName: `R6 Event ${runId} ${i}`,
        guestEmail: `r6-ev-${runId}-${i}@example.com`,
        guestPhone: `+1212555${String(2000 + i)}`,
        quantity: 1, joinWaitlist: false,
      },
    })));
  const evOk = evResults.filter((r) => r.status === 201 && r.data?.status === 'CONFIRMED');
  const bookedAgg = await prisma.eventBooking.aggregate({
    where: { eventId: ev.data.id, status: { in: ['CONFIRMED', 'ATTENDED', 'PENDING_PAYMENT'] } },
    _sum: { quantity: true }, _count: true,
  });
  check(
    `event: ${EV_N} parallel bookings for ${EV_CAPACITY} seats — exactly ${EV_CAPACITY} confirmed`,
    evOk.length === EV_CAPACITY,
    `statuses=${JSON.stringify(tally(evResults))} codes=${JSON.stringify(evResults.filter(r=>r.status!==201).map(r=>r.code))}`,
  );
  check(
    'event: DB booked quantity = capacity (never oversold)',
    bookedAgg._sum.quantity === EV_CAPACITY && bookedAgg._count === EV_CAPACITY,
    `bookedQty=${bookedAgg._sum.quantity} bookings=${bookedAgg._count}`,
  );
}

main()
  .catch((err) => {
    console.error('FAIL: verification threw:', err);
    failures.push('uncaught error');
  })
  .finally(async () => {
    await prisma.$disconnect();
    if (failures.length > 0) {
      console.error(`RESULT: FAIL (${failures.length}): ${failures.join('; ')}`);
      process.exit(1);
    }
    console.log('RESULT: PASS — live HTTP concurrency invariants verified on real PostgreSQL.');
  });
