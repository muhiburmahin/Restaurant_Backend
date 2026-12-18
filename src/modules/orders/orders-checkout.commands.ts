import { HttpStatus, Logger } from '@nestjs/common';
import { randomInt } from 'crypto';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { PaymentsService } from '../payments/payments.service';
import {
  HTTP_INLINE_REFUND_BUDGET_MS,
  STRIPE_CALL_WORST_CASE_MS,
} from '../payments/payments-shared';
import { JOB_TIMEOUT_MS } from '../../common/jobs/jobs.service';
import {
  addDays,
  isPlausiblePhone,
  localDateOf,
  phonesMatch,
  randomCodeSuffix,
} from '../reservations/reservation-engine';
import { canRetryPayment, isUnpaidOrderExpired, pointsEarnedForOrder } from './pricing';
import { computeOpenStatus } from '../restaurant-config/open-status';
import { codeRef, restaurantCurrency, restaurantName } from '../../config/brand';
import type { CreateOrderDto, QuoteOrderDto } from './orders.dto';
import { OrdersLifecycleCommands } from './orders-lifecycle.commands';
import { OrdersPricingPresenter, type OrderContext } from './orders-pricing-presenter';
import { OrdersQueries } from './orders-queries';

/**
 * Round 44C — orders.expire-unpaid stage-cap alignment (same
 * accounting as rounds 43B reconcile / 43C gift-card jobs). The
 * sweep takes up to 100 candidates and cancelOrder refunds any
 * captured sibling payment synchronously: unbounded, one tick
 * could run 100 x (cancel transaction + refund loop) of Stripe
 * time, so the jobs runner abandoned the stage at its 5m cap
 * (JOB_TIMEOUT_MS, clamped to the remaining tick budget) while
 * the invocation kept running in the background.
 *
 * An order's cancellation now only STARTS inside
 * ORDER_EXPIRE_UNPAID_BUDGET_MS of the run starting (the first
 * eligible candidate always starts, so every run makes
 * progress), leaving room for that order's one in-flight refund
 * slice (STRIPE_CALL_WORST_CASE_MS) plus DB margin inside the
 * stage cap. Candidates past the budget are not touched at
 * all — no marker, no state change — so they stay exactly as
 * eligible next tick, oldest first as before; the deferred
 * count is logged and returned.
 *
 * Round 45B reassessment: orders now HAVE an outbox refund
 * backstop (order.refund_requested, enqueued in the cancel
 * transaction), and cancelOrder's inline attempt is itself
 * budget-capped (this job passes HTTP_INLINE_REFUND_BUDGET_MS
 * explicitly; the first slice always starts, the remainder
 * defers to the handler), so the 44C multi-sibling overshoot
 * residual is gone — a started order costs at most one
 * in-flight slice past the gate. The order-granularity gate is
 * kept anyway: it bounds cancel transactions / DB work per
 * tick, deferred candidates stay exactly as eligible next tick
 * oldest-first, and the arithmetic above is unchanged. Slice
 * deferral inside a started order is now safe precisely
 * because the backstop, not this sweep's candidate set, owns
 * the remainder. A stage starting late in a tick keeps the
 * usual min(JOB_TIMEOUT_MS, remaining tick) residual every
 * domain job has — bounded, with the in-flight guard absorbing
 * it.
 */
/** Selection query + one started order's cancel/refund DB writes. */
export const ORDER_EXPIRE_UNPAID_DB_MARGIN_MS = 30_000;
export const ORDER_EXPIRE_UNPAID_BUDGET_MS =
  JOB_TIMEOUT_MS - STRIPE_CALL_WORST_CASE_MS - ORDER_EXPIRE_UNPAID_DB_MARGIN_MS;

/** Quote / checkout / payment-retry / expiry commands for OrdersService. */
export class OrdersCheckoutCommands {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly outbox: OutboxService,
    private readonly logger: Logger,
    private readonly presenter: OrdersPricingPresenter,
    private readonly queries: OrdersQueries,
    private readonly lifecycle: OrdersLifecycleCommands,
  ) {}

  async quote(dto: QuoteOrderDto, authorization?: string) {
    const { ctx, lines, breakdown, promo, giftCard, loyalty, promoNotApplied } =
      await this.presenter.buildQuote(
        this.prisma,
        dto,
        await this.presenter.authUserId(authorization),
      );
    return {
      type: dto.type,
      currency: restaurantCurrency().toLowerCase(),
      items: lines.map((l) => ({
        menuItemId: l.menuItemId,
        name: l.nameSnapshot,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
        lineTotalCents: l.lineTotalCents,
        modifiers: l.modifiers,
      })),
      ...breakdown,
      promo: promo
        ? { code: promo.code, type: promo.type, discountCents: breakdown.discountCents }
        : null,
      giftCard: giftCard
        ? {
            codeLast4: giftCard.codeLast4 ?? giftCard.code.slice(-4),
            balanceCents: giftCard.balanceCents,
            appliedCents: breakdown.giftCardAppliedCents,
            remainingBalanceCents: giftCard.balanceCents - breakdown.giftCardAppliedCents,
          }
        : null,
      loyalty: loyalty
        ? {
            pointsBalance: loyalty.account.pointsBalance,
            pointsRedeemed: breakdown.pointsRedeemed,
            pointsValueCents: breakdown.pointsValueCents,
            pointsRemaining: loyalty.account.pointsBalance - breakdown.pointsRedeemed,
            redeemPoints: ctx.loyalty.redeemPoints,
            redeemValueCents: ctx.loyalty.redeemValueCents,
          }
        : null,
      pointsEarnedOnCompletion: pointsEarnedForOrder(
        breakdown.commissionableBaseCents,
        ctx.loyalty.earnPointsPerDollar,
      ),
      delivery: {
        feeCents: breakdown.deliveryFeeCents,
        minimumCents: ctx.deliveryMinimumCents,
        freeDeliveryThresholdCents: ctx.freeDeliveryThresholdCents,
        etaMinutes: dto.type === 'DELIVERY' ? ctx.deliveryEtaMinutes : null,
      },
      ...(promoNotApplied ? { promoNotApplied } : {}),
      stackingOrder: ['promo', 'tax', 'delivery+tip', 'gift-card', 'loyalty-points'],
    };
  }

  // --------------------------------------------------------------- create

  async create(dto: CreateOrderDto, authorization?: string) {
    if (!isPlausiblePhone(dto.guestPhone)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'guestPhone must contain 10 to 15 digits (country code optional).',
        HttpStatus.BAD_REQUEST,
        { field: 'guestPhone' },
      );
    }
    if (dto.type === 'DELIVERY' && !dto.deliveryAddress) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'deliveryAddress is required for delivery orders.',
        HttpStatus.BAD_REQUEST,
        { field: 'deliveryAddress' },
      );
    }
    if (dto.paymentMethod === 'PAY_AT_PICKUP' && dto.type !== 'PICKUP') {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Pay at pickup is only available for pickup orders; delivery orders are paid by card.',
        HttpStatus.BAD_REQUEST,
        { field: 'paymentMethod' },
      );
    }
    let scheduledFor: Date | null = null;
    if (dto.scheduledFor) {
      scheduledFor = new Date(dto.scheduledFor);
      if (scheduledFor.getTime() < Date.now() + 15 * 60_000) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'scheduledFor must be at least 15 minutes from now, or omit it for ASAP.',
          HttpStatus.BAD_REQUEST,
          { field: 'scheduledFor' },
        );
      }
      if (scheduledFor.getTime() > Date.now() + 7 * 24 * 3_600_000) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'scheduledFor can be at most 7 days ahead.',
          HttpStatus.BAD_REQUEST,
          { field: 'scheduledFor' },
        );
      }
    }

    const created = await this.prisma.$transaction(
      async (tx) => {
        // Re-price inside the transaction: the quote is never trusted.
        const authUserId = await this.presenter.authUserId(authorization, tx);
        const { ctx, lines, breakdown, promo, giftCard, loyalty } = await this.presenter.buildQuote(
          tx,
          dto,
          authUserId,
        );

        // Kitchen cutoff applies to ASAP orders too, not only
        // scheduled ones: an ASAP order placed while the kitchen is
        // closed would promise food nobody can cook.
        await this.assertKitchenOpenAt(tx, ctx, scheduledFor ?? new Date(), Boolean(scheduledFor));

        let userId: string | undefined;
        if (authUserId && dto.userId && dto.userId !== authUserId) {
          throw new AppError(
            ErrorCodes.UNAUTHORIZED,
            'userId does not match the signed-in account.',
            HttpStatus.UNAUTHORIZED,
            { field: 'userId' },
          );
        }
        // Points redemption attaches the authenticated owner even if
        // the client omitted userId, so cancel can restore the points.
        const claimedUserId =
          dto.userId ?? (breakdown.pointsRedeemed > 0 ? (authUserId ?? undefined) : undefined);
        if (claimedUserId) {
          const user = await tx.user.findFirst({
            where: { id: claimedUserId, deletedAt: null },
            select: { id: true, phone: true },
          });
          if (!user || !user.phone || !phonesMatch(user.phone, dto.guestPhone)) {
            throw new AppError(
              ErrorCodes.VALIDATION_ERROR,
              'userId does not match the order phone number; order as a guest or use the account phone.',
              HttpStatus.BAD_REQUEST,
              { field: 'userId' },
            );
          }
          userId = user.id;
        }
        if (breakdown.pointsRedeemed > 0 && !userId) {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            'Loyalty points can only be redeemed by the signed-in account owner.',
            HttpStatus.BAD_REQUEST,
            { field: 'pointsToRedeem' },
          );
        }

        // Promo usage: row lock, re-verify, per-identity limit for
        // limited promos, guarded increment (no oversell).
        if (promo) {
          await tx.$queryRaw`SELECT id FROM "PromoCode" WHERE id = ${promo.id} FOR UPDATE`;
          const fresh = await tx.promoCode.findUnique({ where: { id: promo.id } });
          const now = new Date();
          if (
            !fresh ||
            !fresh.isActive ||
            fresh.deletedAt ||
            (fresh.startsAt && fresh.startsAt > now) ||
            (fresh.endsAt && fresh.endsAt < now) ||
            breakdown.subtotalCents < fresh.minSubtotalCents
          ) {
            throw new AppError(
              ErrorCodes.CONFLICT,
              `Promo code "${promo.code}" is no longer valid. Remove it and try again.`,
              HttpStatus.CONFLICT,
              { field: 'promoCode' },
            );
          }
          if (fresh.usageLimit !== null) {
            // Limited promos are one-per-guest (phone or email or
            // account), checked under the promo row lock so parallel
            // checkouts with the same identity cannot both claim.
            const email = dto.guestEmail?.trim().toLowerCase();
            const prior = await tx.order.findMany({
              where: {
                promoCodeId: promo.id,
                status: { not: 'CANCELLED' },
                OR: [
                  ...(userId ? [{ userId }] : []),
                  ...(email
                    ? [{ guestEmail: { equals: email, mode: 'insensitive' as const } }]
                    : []),
                  { guestPhone: { contains: dto.guestPhone.replace(/\D/g, '').slice(-4) } },
                ],
              },
              select: { guestPhone: true, guestEmail: true, userId: true },
              take: 500,
            });
            const alreadyUsed = prior.some(
              (o) =>
                (userId && o.userId === userId) ||
                (email && o.guestEmail?.toLowerCase() === email) ||
                phonesMatch(o.guestPhone, dto.guestPhone),
            );
            if (alreadyUsed) {
              throw new AppError(
                ErrorCodes.CONFLICT,
                `Promo code "${promo.code}" has already been used with this phone number or email.`,
                HttpStatus.CONFLICT,
                { field: 'promoCode' },
              );
            }
          }
          const claimed = await tx.promoCode.updateMany({
            where: {
              id: promo.id,
              isActive: true,
              ...(fresh.usageLimit !== null ? { usedCount: { lt: fresh.usageLimit } } : {}),
            },
            data: { usedCount: { increment: 1 } },
          });
          if (claimed.count === 0) {
            throw new AppError(
              ErrorCodes.CONFLICT,
              `Promo code "${promo.code}" has just reached its usage limit. Remove it and try again.`,
              HttpStatus.CONFLICT,
              { field: 'promoCode' },
            );
          }
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('code:order'))`;
        const codeRows = await tx.$queryRaw<Array<{ next: number }>>`
          SELECT COALESCE(MAX(substring(code from ${`^${codeRef('ORD')}-([0-9]+)`})::int), 999) + 1 AS next
          FROM "Order" WHERE code LIKE ${`${codeRef('ORD')}-%`}`;
        // Human reference + random suffix (like reservations): the
        // sequential part alone must not be an enumerable secret for
        // guest lookup; phone is still required as well, and failed
        // lookups are rate-limited per code sequence + phone.
        const code = `${codeRef('ORD')}-${String(codeRows[0]?.next ?? 1000).padStart(4, '0')}-${randomCodeSuffix(() => randomInt(0, 1_000_000) / 1_000_000)}`;

        const prepMinutes = Math.max(ctx.prepMinutesDefault, ...lines.map((l) => l.prepMinutes));
        const promisedAt = scheduledFor
          ? scheduledFor
          : new Date(
              Date.now() +
                (prepMinutes + (dto.type === 'DELIVERY' ? (ctx.deliveryEtaMinutes ?? 0) : 0)) *
                  60_000,
            );
        const paymentStatus =
          breakdown.totalCents === 0
            ? 'PAID'
            : dto.paymentMethod === 'PAY_AT_PICKUP'
              ? 'PAY_AT_PICKUP'
              : 'PENDING';

        const order = await tx.order.create({
          data: {
            code,
            locationId: ctx.location.id,
            userId,
            guestName: dto.guestName.trim(),
            guestPhone: dto.guestPhone.trim(),
            guestEmail: dto.guestEmail?.trim() || null,
            type: dto.type,
            status: 'NEW',
            scheduledFor,
            promisedAt,
            prepMinutes,
            subtotalCents: breakdown.subtotalCents,
            discountCents: breakdown.discountCents,
            taxRateMilliPercent: breakdown.taxRateMilliPercent,
            taxCents: breakdown.taxCents,
            deliveryFeeCents: breakdown.deliveryFeeCents,
            tipCents: breakdown.tipCents,
            giftCardAppliedCents: breakdown.giftCardAppliedCents,
            pointsRedeemed: breakdown.pointsRedeemed,
            pointsValueCents: breakdown.pointsValueCents,
            totalCents: breakdown.totalCents,
            commissionableBaseCents: breakdown.commissionableBaseCents,
            promoCodeId: promo?.id,
            giftCardId: giftCard?.id,
            paymentStatus,
            deliveryAddress: dto.deliveryAddress
              ? (dto.deliveryAddress as unknown as Prisma.InputJsonValue)
              : undefined,
            allergyNote: dto.allergyNote,
            customerNote: dto.customerNote,
            items: {
              create: lines.map((l) => ({
                menuItemId: l.menuItemId,
                nameSnapshot: l.nameSnapshot,
                unitPriceCents: l.unitPriceCents,
                quantity: l.quantity,
                modifiers: l.modifiers as unknown as Prisma.InputJsonValue,
                note: l.note,
                lineTotalCents: l.lineTotalCents,
                // Normalised OrderItemModifier snapshot rows, written
                // in the same transaction as the order: group/option
                // names + price delta frozen at order time, so later
                // menu renames/repricing never rewrite history. Reads
                // (guest detail, account, admin) render from these
                // rows; the JSON column above is receipt legacy only.
                itemModifiers: {
                  create: l.modifiers.map((m) => ({
                    modifierOptionId: m.modifierOptionId,
                    groupNameSnapshot: m.groupName,
                    optionNameSnapshot: m.optionName,
                    priceDeltaCents: m.priceDeltaCents,
                    quantity: 1,
                  })),
                },
              })),
            },
          },
          include: { items: { include: { itemModifiers: true } } },
        });

        // Spend gift card / points now the order exists, so ledger
        // rows carry the real orderId (loyalty unique account+order+
        // type) and balanceAfter comes from the locked row, never a
        // stale quote. Any failure rolls the whole order back.
        if (giftCard && breakdown.giftCardAppliedCents > 0) {
          const locked = await tx.$queryRaw<
            Array<{
              balanceCents: number;
              status: string;
              expiresAt: Date | null;
              scheduledAt: Date | null;
              codeHash: string | null;
            }>
          >`SELECT "balanceCents", status, "expiresAt", "scheduledAt", "codeHash"
            FROM "GiftCard" WHERE id = ${giftCard.id} FOR UPDATE`;
          const row = locked[0];
          if (
            !row ||
            !row.codeHash ||
            (row.status !== 'ACTIVE' && row.status !== 'PARTIALLY_REDEEMED') ||
            (row.scheduledAt && row.scheduledAt > new Date()) ||
            (row.expiresAt && row.expiresAt <= new Date()) ||
            row.balanceCents < breakdown.giftCardAppliedCents
          ) {
            throw new AppError(
              ErrorCodes.CONFLICT,
              'That gift card changed while you were checking out. Please review your total and try again.',
              HttpStatus.CONFLICT,
              { field: 'giftCardCode' },
            );
          }
          const balanceAfter = row.balanceCents - breakdown.giftCardAppliedCents;
          await tx.giftCard.update({
            where: { id: giftCard.id },
            data: {
              balanceCents: balanceAfter,
              status: balanceAfter === 0 ? 'FULLY_REDEEMED' : 'PARTIALLY_REDEEMED',
              version: { increment: 1 },
            },
          });
          await tx.giftCardTransaction.create({
            data: {
              giftCardId: giftCard.id,
              type: 'REDEEM',
              amountCents: -breakdown.giftCardAppliedCents,
              balanceAfterCents: balanceAfter,
              orderId: order.id,
              note: `Redeemed on order ${code}`,
            },
          });
          await tx.giftCardRedemption.create({
            data: {
              giftCardId: giftCard.id,
              orderId: order.id,
              amountCents: breakdown.giftCardAppliedCents,
              balanceAfterCents: balanceAfter,
            },
          });
        }
        if (loyalty && breakdown.pointsRedeemed > 0) {
          const locked = await tx.$queryRaw<Array<{ pointsBalance: number }>>`
            SELECT "pointsBalance" FROM "LoyaltyAccount" WHERE id = ${loyalty.account.id} FOR UPDATE`;
          const balance = locked[0]?.pointsBalance ?? 0;
          if (balance < breakdown.pointsRedeemed) {
            throw new AppError(
              ErrorCodes.CONFLICT,
              'Your points balance changed while you were checking out. Please review your total and try again.',
              HttpStatus.CONFLICT,
              { field: 'pointsToRedeem' },
            );
          }
          const balanceAfter = balance - breakdown.pointsRedeemed;
          await tx.loyaltyAccount.update({
            where: { id: loyalty.account.id },
            data: { pointsBalance: balanceAfter },
          });
          await tx.loyaltyTransaction.create({
            data: {
              accountId: loyalty.account.id,
              type: 'REDEEM',
              points: -breakdown.pointsRedeemed,
              balanceAfter,
              orderId: order.id,
              reason: `Redeemed on order ${code}`,
            },
          });
        }

        // Round 51B: no code (guest credential), guest PII,
        // item notes or allergyNote (guest free text / health
        // note) in the payload. The notifications handler
        // DB-derives recipient/name/code from the Order row at
        // send time (resolveAggregate; order.placed renders
        // {name}/{code}/{total}, total from totalCents below),
        // and an anonymized row resolves to no recipient
        // instead of mailing the snapshot. items/allergyNote
        // were provably unused: no template renders them
        // (items is an array — scalar interpolation could only
        // print [object Object]) and the handler never reads
        // them; both stay on the order/item rows for staff.
        // type/paymentStatus/promisedAt/totalCents are
        // enums/numbers/schedule facts, kept as template vars.
        await this.outbox.enqueue(tx, {
          aggregateType: 'Order',
          aggregateId: order.id,
          eventType: 'order.created',
          payload: {
            orderId: order.id,
            type: order.type,
            totalCents: order.totalCents,
            paymentStatus: order.paymentStatus,
            promisedAt: promisedAt.toISOString(),
          },
        });
        return { order, ctx, breakdown };
      },
      { timeout: 20_000, maxWait: 10_000 },
    );

    let payment: Awaited<ReturnType<PaymentsService['createIntent']>> | null = null;
    let paymentError: string | null = null;
    if (dto.paymentMethod === 'CARD' && created.breakdown.totalCents > 0) {
      try {
        payment = await this.payments.createIntent({
          purpose: 'ORDER',
          amountCents: created.breakdown.totalCents,
          orderId: created.order.id,
          description: `${restaurantName()} order ${created.order.code}`,
          metadata: { orderCode: created.order.code },
        });
      } catch (err) {
        // Round 29C: paymentError rides in the success body, bypassing
        // the exception filter's 5xx masking — raw provider/config
        // messages (e.g. "Set STRIPE_SECRET_KEY...") must not reach the
        // guest. Keep the raw text in the server log only; surface a
        // client-safe AppError message or a generic retry prompt.
        paymentError =
          err instanceof AppError && err.getStatus() < 500
            ? err.message
            : 'Payment could not be started. Please try paying again.';
        await this.prisma.order
          .update({
            where: { id: created.order.id },
            data: { paymentStatus: 'FAILED' },
          })
          .catch(() => undefined);
        this.logger.error(
          `Order ${created.order.code} created but payment intent failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return {
      ...this.presenter.serialize(created.order),
      payment,
      paymentError,
    };
  }

  async assertKitchenOpenAt(
    tx: Prisma.TransactionClient,
    ctx: OrderContext,
    when: Date,
    scheduled = true,
  ): Promise<void> {
    const date = localDateOf(when, ctx.location.timezone);
    const [hours, specials] = await Promise.all([
      tx.openingHour.findMany({ where: { locationId: ctx.location.id } }),
      // Yesterday too: a past-midnight order follows yesterday's
      // kitchen hours / special date (spill), not today's.
      tx.specialDate.findMany({
        where: {
          locationId: ctx.location.id,
          date: {
            in: [new Date(`${addDays(date, -1)}T00:00:00.000Z`), new Date(`${date}T00:00:00.000Z`)],
          },
        },
      }),
    ]);
    if (hours.length === 0 && specials.length === 0) return; // no hours configured: do not block
    // Single source of truth with the public open-status strip:
    // special dates override per field (and can reopen a closed
    // weekday), kitchen window is [open, close) so an order AT the
    // kitchen-close minute is already too late, and DST is handled
    // by wall-clock conversion.
    const status = computeOpenStatus({
      now: when,
      timezone: ctx.location.timezone,
      hours,
      specialDates: specials,
    });
    if (!status.kitchenOpen) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        scheduled
          ? `The kitchen is closed at that time on ${date}; please choose a time inside kitchen hours.`
          : 'The kitchen is closed right now; please order during kitchen hours or schedule for later.',
        HttpStatus.BAD_REQUEST,
        { field: scheduled ? 'scheduledFor' : 'type' },
      );
    }
  }

  /** Retry card payment for a live, still-unpaid order only. */
  async retryPayment(code: string, phone: string) {
    const order = await this.queries.findByCodeVerified(code, phone);
    if (!canRetryPayment(order)) {
      throw AppError.conflict(
        order.paymentStatus === 'PAID'
          ? 'This order is already paid.'
          : order.paymentStatus === 'PAY_AT_PICKUP'
            ? 'This order is pay-at-pickup; no card payment is needed.'
            : order.status === 'CANCELLED'
              ? 'This order was cancelled and cannot be paid.'
              : 'This order can no longer be paid online. Please call the restaurant.',
      );
    }
    // CAS: only resurrect PENDING from a retryable state, never from
    // REFUNDED / completed / pay-at-pickup (stale-read race guard).
    const claimed = await this.prisma.order.updateMany({
      where: {
        id: order.id,
        status: { in: ['NEW', 'ACCEPTED', 'PREPARING'] },
        paymentStatus: { in: ['UNPAID', 'PENDING', 'FAILED'] },
      },
      data: { paymentStatus: 'PENDING' },
    });
    if (claimed.count === 0) {
      throw AppError.conflict('This order can no longer be paid online.');
    }
    const payment = await this.payments.createIntent({
      purpose: 'ORDER',
      amountCents: order.totalCents,
      orderId: order.id,
      description: `${restaurantName()} order ${order.code}`,
      metadata: { orderCode: order.code },
    });
    return { code: order.code, payment };
  }

  /**
   * Auto-cancel unpaid card orders past their TTL, restoring gift-card
   * balance, points and promo usage via the shared cancel path.
   * Registered as the 'orders.expire-unpaid' job; also callable
   * directly. Pay-at-pickup / paid / zero-total orders never expire.
   * Round 44C: starts are time-boxed (see
   * ORDER_EXPIRE_UNPAID_BUDGET_MS); `budgetMs` is injectable for
   * tests. Deferred candidates stay eligible next tick.
   */
  async expireUnpaidOrders(
    now = new Date(),
    budgetMs = ORDER_EXPIRE_UNPAID_BUDGET_MS,
  ): Promise<{ cancelled: number; deferred: number }> {
    const startedAt = Date.now();
    const candidates = await this.prisma.order.findMany({
      where: {
        status: 'NEW',
        totalCents: { gt: 0 },
        paymentStatus: { in: ['PENDING', 'UNPAID', 'FAILED'] },
        placedAt: { lt: new Date(now.getTime() - 15 * 60_000) },
      },
      select: { id: true, status: true, paymentStatus: true, totalCents: true, placedAt: true },
      orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    let cancelled = 0;
    let started = 0;
    let deferred = 0;
    for (let i = 0; i < candidates.length; i++) {
      const order = candidates[i]!;
      if (!isUnpaidOrderExpired(order, now)) continue;
      // Budget gate, checked only for a genuinely eligible
      // candidate and never before the first start: deferring
      // (or blocking progress) on ineligible rows would strand
      // the eligible ones behind them for a whole tick.
      if (started > 0 && Date.now() - startedAt >= budgetMs) {
        deferred = candidates.slice(i).filter((o) => isUnpaidOrderExpired(o, now)).length;
        break;
      }
      started++;
      try {
        await this.lifecycle.cancelOrder(
          order.id,
          'Payment not completed in time; order expired',
          undefined,
          { inlineRefundBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
        );
        cancelled++;
      } catch (err) {
        // Raced with payment/cancel: the CAS in cancelOrder decides.
        this.logger.warn(`Expire unpaid order ${order.id} skipped: ${String(err)}`);
      }
    }
    if (deferred > 0) {
      this.logger.warn(
        `Expire unpaid orders: ${deferred} candidate(s) deferred to the next tick ` +
          `(inline budget ${budgetMs}ms exceeded after ${started} started).`,
      );
    }
    return { cancelled, deferred };
  }
}
