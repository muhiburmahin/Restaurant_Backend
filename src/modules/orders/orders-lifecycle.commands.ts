import { HttpStatus, Logger } from '@nestjs/common';
import { randomInt } from 'crypto';
import type { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { ORDER_TRANSITIONS, assertTransition } from '../../common/utils/state-machine.util';
import { PaymentsService } from '../payments/payments.service';
import { canFulfilOrder, pointsEarnedForOrder } from './pricing';
import { writeAudit } from '../audit-logs/shared.util';
import { clampRestoreCents } from '../gift-cards/gift-card-money';
import { tierForLifetime } from '../loyalty/loyalty.service';
import type { OrderStatusDto } from './orders.dto';
import { OrdersPricingPresenter } from './orders-pricing-presenter';
import { OrdersQueries } from './orders-queries';
import { HTTP_INLINE_REFUND_BUDGET_MS } from '../payments/payments-shared';
import {
  ORDER_REFUND_EVENT,
  OrderRefundService,
  type OrderRefundPayload,
} from './order-refund.service';

/** Cancel / status-transition commands for OrdersService (see facade). */
export class OrdersLifecycleCommands {
  private readonly orderRefunds: OrderRefundService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly outbox: OutboxService,
    private readonly logger: Logger,
    private readonly queries: OrdersQueries,
    private readonly presenter: OrdersPricingPresenter,
  ) {
    this.orderRefunds = new OrderRefundService(prisma, payments, logger);
  }

  /** ORDER_REFUND_EVENT handler body (registered in OrdersService). */
  processOrderRefund(payload: OrderRefundPayload) {
    return this.orderRefunds.processOrderRefund(payload);
  }

  /** Bounded pre-45B REFUND_FAILED/PENDING backfill (orders job path). */
  backfillOrderRefunds(now = new Date()) {
    return this.orderRefunds.backfillOrderRefunds(now);
  }

  async cancelByCode(code: string, phone: string, reason?: string) {
    const order = await this.queries.findByCodeVerified(code, phone);
    if (order.status !== 'NEW') {
      throw new AppError(
        ErrorCodes.CONFLICT,
        `This order is already ${order.status.toLowerCase().replace(/_/g, ' ')} and can no longer be cancelled online. Please call the restaurant.`,
        HttpStatus.CONFLICT,
        { field: 'status', status: order.status },
      );
    }
    return this.cancelOrder(order.id, reason ?? 'Cancelled by guest', undefined);
  }

  /**
   * Shared cancel path: restores gift-card balance, points and promo
   * usage exactly once (guarded by the status transition), then refunds
   * any captured card payment.
   */
  async cancelOrder(
    id: string,
    reason: string,
    actorId?: string,
    opts: { inlineRefundBudgetMs?: number } = {},
  ) {
    const { cancelled, refundPayload } = await this.prisma.$transaction(async (tx) => {
      // Row lock first: concurrent cancels/status changes serialize
      // here, so balances are restored exactly once (no stale read).
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id },
        include: {
          items: { include: { itemModifiers: true } },
          // Round 45B: captured siblings decide, inside this
          // transaction, whether the refund backstop event is
          // enqueued below.
          payments: {
            where: {
              purpose: 'ORDER',
              status: { in: ['PAID', 'PARTIALLY_REFUNDED'] },
            },
            select: { id: true },
          },
        },
      });
      if (!order) throw AppError.notFound('Order');
      assertTransition('Order', ORDER_TRANSITIONS, order.status, 'CANCELLED');

      let giftCardRestoredCents = 0;
      if (order.giftCardId && order.giftCardAppliedCents > 0) {
        const locked = await tx.$queryRaw<
          Array<{ balanceCents: number; status: string; initialAmountCents: number }>
        >`SELECT "balanceCents", status, "initialAmountCents" FROM "GiftCard" WHERE id = ${order.giftCardId} FOR UPDATE`;
        // refundRedemption may already have restored (part of) this
        // order's gift balance, writing a REFUND ledger row. Check
        // under the card row lock — refundRedemption takes the same
        // lock, so a concurrent restore is either fully visible here
        // or waits — and restore only the remainder, never twice
        // (mirrors the loyalty alreadyRestored check below).
        const priorRestore = await tx.giftCardTransaction.findFirst({
          where: { giftCardId: order.giftCardId, orderId: order.id, type: 'REFUND' },
        });
        const alreadyRestoredCents = priorRestore
          ? typeof priorRestore.amountCents === 'number'
            ? priorRestore.amountCents
            : order.giftCardAppliedCents
          : 0;
        // Clamp at face value (round-6): an admin top-up after this
        // order redeemed leaves less headroom than the debit; without
        // the clamp the DB balance<=initial check aborted the cancel.
        const restoreCents = clampRestoreCents({
          balanceCents: locked[0]?.balanceCents ?? 0,
          initialAmountCents: locked[0]?.initialAmountCents ?? Number.MAX_SAFE_INTEGER,
          requestedCents: order.giftCardAppliedCents - alreadyRestoredCents,
        });
        if (restoreCents > 0) {
          const balanceAfter = (locked[0]?.balanceCents ?? 0) + restoreCents;
          await tx.giftCard.update({
            where: { id: order.giftCardId },
            data: {
              balanceCents: balanceAfter,
              // Never resurrect a DISABLED card by restoring balance.
              status:
                locked[0]?.status === 'DISABLED'
                  ? 'DISABLED'
                  : balanceAfter >= (locked[0]?.initialAmountCents ?? balanceAfter)
                    ? 'ACTIVE'
                    : 'PARTIALLY_REDEEMED',
              version: { increment: 1 },
            },
          });
          await tx.giftCardTransaction.create({
            data: {
              giftCardId: order.giftCardId,
              type: 'REFUND',
              amountCents: restoreCents,
              balanceAfterCents: balanceAfter,
              orderId: order.id,
              note: `Order ${order.code} cancelled: balance restored`,
            },
          });
          giftCardRestoredCents = restoreCents;
        }
      }
      if (order.userId && order.pointsRedeemed > 0) {
        const account = await tx.loyaltyAccount.findUnique({
          where: { userId: order.userId },
        });
        if (account) {
          const locked = await tx.$queryRaw<Array<{ pointsBalance: number }>>`
            SELECT "pointsBalance" FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`;
          const alreadyRestored = await tx.loyaltyTransaction.findFirst({
            where: { accountId: account.id, orderId: order.id, type: 'ADMIN_ADJUST' },
          });
          if (!alreadyRestored) {
            const balanceAfter = (locked[0]?.pointsBalance ?? 0) + order.pointsRedeemed;
            await tx.loyaltyAccount.update({
              where: { id: account.id },
              data: { pointsBalance: balanceAfter },
            });
            await tx.loyaltyTransaction.create({
              data: {
                accountId: account.id,
                type: 'ADMIN_ADJUST',
                points: order.pointsRedeemed,
                balanceAfter,
                orderId: order.id,
                reason: `Order ${order.code} cancelled: points restored`,
              },
            });
          }
        }
      }
      if (order.promoCodeId) {
        await tx.promoCode.updateMany({
          where: { id: order.promoCodeId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } },
        });
      }
      const claimed = await tx.order.updateMany({
        where: { id, status: order.status, version: order.version },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: reason,
          refundStatus:
            order.paymentStatus === 'PAID' || (order.payments?.length ?? 0) > 0
              ? 'REFUND_PENDING'
              : order.refundStatus,
          version: { increment: 1 },
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('Order changed while cancelling; please retry.');
      }
      const updated = await tx.order.findUniqueOrThrow({
        where: { id },
        include: { items: { include: { itemModifiers: true } } },
      });
      // Round-6 audit invariant: admin mutations leave an AuditLog row
      // in the same transaction (guest/system cancels have no actor).
      if (actorId) {
        await writeAudit(tx, {
          actorId,
          action: 'order.cancel',
          entityType: 'Order',
          entityId: id,
          before: { status: order.status, paymentStatus: order.paymentStatus },
          after: { status: 'CANCELLED', reason, giftCardRestoredCents },
        });
      }
      // Round 51B: no code (guest credential) or guest PII in
      // the payload — the notifications handler DB-derives
      // recipient/name/code/totalCents from the Order row at
      // send time (resolveAggregate; order.cancelled template
      // renders {name}/{code}), and an anonymized row resolves
      // to no recipient instead of mailing the snapshot.
      // Round 52B: the free-text `reason` is stripped too —
      // resolveAggregate('Order') now derives {reason} from
      // cancelReason (null after anonymize scrub), so admin
      // templates that render it keep working without the
      // free text sitting in a stored payload.
      // giftCardRestoredCents is a cancel-transaction delta
      // not re-derivable at drain time; pointsRestored /
      // totalCents are numbers (no PII), kept as template facts.
      await this.outbox.enqueue(tx, {
        aggregateType: 'Order',
        aggregateId: id,
        eventType: 'order.cancelled',
        payload: {
          orderId: id,
          totalCents: order.totalCents,
          giftCardRestoredCents,
          pointsRestored: order.pointsRedeemed,
        },
      });
      // Round 45B: the refund backstop. Enqueued in the business
      // transaction when captured siblings exist, BEFORE the
      // inline attempt below, so deferral/failure/crash after
      // this commit still refunds via the handler (see
      // order-refund.service for the full accounting).
      // Round 47C: minimal payload — no order code (guest
      // credential) and no free-text reason (guest PII; anonymize's
      // identity scan dead-lettered such events and stranded the
      // refund). The handler re-reads status/reason from the row.
      const refundPayload: OrderRefundPayload | null =
        (order.payments?.length ?? 0) > 0 ? { orderId: id, actorId } : null;
      if (refundPayload) {
        await this.outbox.enqueue(tx, {
          aggregateType: 'Order',
          aggregateId: id,
          eventType: ORDER_REFUND_EVENT,
          payload: { ...refundPayload },
        });
      }
      return { cancelled: updated, refundPayload };
    });

    // Refund captured card payments outside the transaction,
    // budget-capped (round 45B): the first slice always starts,
    // slices past the inline budget defer to the ORDER_REFUND_EVENT
    // enqueued above, and a failed slice leaves that event
    // PENDING for the drainer instead of stranding the money on
    // the REFUND_FAILED flag. HTTP paths (guest/admin/account)
    // use the shared HTTP_INLINE_REFUND_BUDGET_MS; the
    // expire-unpaid job passes the same budget explicitly (see
    // orders-checkout). refundPending is truthful in every arm:
    // deferred, failed and provider-PENDING slices all report it.
    const { refunds, refundPending } = refundPayload
      ? await this.orderRefunds.attemptOrderRefund(refundPayload, {
          inlineBudgetMs: opts.inlineRefundBudgetMs ?? HTTP_INLINE_REFUND_BUDGET_MS,
        })
      : { refunds: [], refundPending: false };
    const fresh = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { include: { itemModifiers: true } } },
    });
    return {
      ...this.presenter.serialize(fresh ?? cancelled, Boolean(actorId)),
      refunds,
      // Round 44C additive field, round 45B semantics: true
      // when any slice failed, deferred past the inline budget,
      // or the provider left it PENDING. The existing refunds[]
      // / refundStatus fields are unchanged.
      refundPending,
    };
  }

  async changeStatus(id: string, dto: OrderStatusDto, actorId?: string) {
    const to = dto.status as OrderStatus;
    if (to === 'CANCELLED') {
      if (!dto.reason?.trim()) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'reason is required when cancelling an order.',
          HttpStatus.BAD_REQUEST,
          { field: 'reason' },
        );
      }
      return this.cancelOrder(id, dto.reason, actorId);
    }
    const ctx = await this.presenter.loadContext(this.prisma);
    const updated = await this.prisma.$transaction(async (tx) => {
      // Row lock: concurrent status changes serialize; the CAS update
      // below is the second line of defence against stale reads.
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id } });
      if (!order) throw AppError.notFound('Order');
      assertTransition('Order', ORDER_TRANSITIONS, order.status, to);
      // Kitchen fulfilment is gated on payment: no ACCEPTED (or any
      // forward step) for unpaid card orders.
      if (!canFulfilOrder(order)) {
        throw new AppError(
          ErrorCodes.CONFLICT,
          'This order has not been paid yet and cannot be accepted by the kitchen.',
          HttpStatus.CONFLICT,
          { field: 'paymentStatus', paymentStatus: order.paymentStatus },
        );
      }
      // Fulfilment shape: pickup collects, delivery goes out.
      if (to === 'OUT_FOR_DELIVERY' && order.type !== 'DELIVERY') {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'A pickup order cannot go out for delivery; mark it COLLECTED instead.',
          HttpStatus.BAD_REQUEST,
          { field: 'status' },
        );
      }
      if (to === 'COLLECTED' && order.type !== 'PICKUP') {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'A delivery order cannot be collected; mark it DELIVERED instead.',
          HttpStatus.BAD_REQUEST,
          { field: 'status' },
        );
      }
      const now = new Date();
      const data: Prisma.OrderUpdateInput = { status: to, version: { increment: 1 } };
      if (to === 'ACCEPTED') {
        data.acceptedAt = now;
        if (dto.prepMinutes) {
          data.prepMinutes = dto.prepMinutes;
          data.promisedAt = new Date(
            now.getTime() +
              (dto.prepMinutes + (order.type === 'DELIVERY' ? (ctx.deliveryEtaMinutes ?? 0) : 0)) *
                60_000,
          );
        }
      }
      if (to === 'READY') {
        data.readyAt = now;
        if (order.type === 'PICKUP' && !order.pickupCode) {
          data.pickupCode = String(randomInt(1000, 10000));
        }
      }
      if (to === 'OUT_FOR_DELIVERY' && dto.driverName) data.driverName = dto.driverName;
      const completed = to === 'DELIVERED' || to === 'COLLECTED';
      if (completed) data.completedAt = now;

      // Collecting a pay-at-pickup order is when it gets paid.
      if (to === 'COLLECTED' && order.paymentStatus === 'PAY_AT_PICKUP') {
        data.paymentStatus = 'PAID';
      }
      const claimed = await tx.order.updateMany({
        where: { id, status: order.status, version: order.version },
        data,
      });
      if (claimed.count === 0) {
        throw AppError.conflict('Order changed while updating its status; please retry.');
      }
      const row = await tx.order.findUniqueOrThrow({
        where: { id },
        include: { items: { include: { itemModifiers: true } } },
      });

      // Loyalty earn on completion, exactly once (guarded by
      // loyaltyPointsEarned still being 0 + ledger existence check).
      const paidForEarn = row.paymentStatus === 'PAID' || order.totalCents <= 0;
      if (completed && paidForEarn && order.userId && order.loyaltyPointsEarned === 0) {
        const points = pointsEarnedForOrder(
          order.commissionableBaseCents,
          ctx.loyalty.earnPointsPerDollar,
        );
        if (points > 0) {
          const account = await tx.loyaltyAccount.findUnique({
            where: { userId: order.userId },
          });
          if (account) {
            const existing = await tx.loyaltyTransaction.findFirst({
              where: { accountId: account.id, orderId: id, type: 'EARN_ORDER' },
            });
            if (!existing) {
              const locked = await tx.$queryRaw<
                Array<{ pointsBalance: number; lifetimePoints: number }>
              >`
                SELECT "pointsBalance", "lifetimePoints" FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`;
              const balanceAfter = (locked[0]?.pointsBalance ?? 0) + points;
              const lifetimeAfter = (locked[0]?.lifetimePoints ?? 0) + points;
              await tx.loyaltyAccount.update({
                where: { id: account.id },
                data: {
                  pointsBalance: balanceAfter,
                  lifetimePoints: lifetimeAfter,
                  // Round-10: configured ladder, not hardcoded
                  // 1000/5000 (admin tier edits were ignored here).
                  tier: tierForLifetime(lifetimeAfter, ctx.loyalty.tiers),
                },
              });
              await tx.loyaltyTransaction.create({
                data: {
                  accountId: account.id,
                  type: 'EARN_ORDER',
                  points,
                  balanceAfter,
                  orderId: id,
                  reason: `Order ${order.code} completed`,
                },
              });
              await tx.order.updateMany({
                where: { id, loyaltyPointsEarned: 0 },
                data: { loyaltyPointsEarned: points },
              });
              row.loyaltyPointsEarned = points;
              // Round 51B: id only — the earn_order handler is
              // an unread acknowledgement (points are granted
              // in this transaction), so the code credential /
              // userId / points snapshot no longer ride along.
              await this.outbox.enqueue(tx, {
                aggregateType: 'Order',
                aggregateId: id,
                eventType: 'loyalty.earn_order',
                payload: { orderId: id },
              });
            }
          }
        }
      }

      if (actorId) {
        await writeAudit(tx, {
          actorId,
          action: 'order.status_change',
          entityType: 'Order',
          entityId: id,
          before: { status: order.status, paymentStatus: order.paymentStatus },
          after: { status: to, paymentStatus: row.paymentStatus },
        });
      }
      // Round 51B: no code (guest credential) or guest PII —
      // on READY the notifications handler forwards this
      // payload to order.ready and DB-derives recipient/code
      // from the Order row (resolveAggregate); other
      // transitions are an acknowledgement. Round 52B: the
      // pickupCode collection secret is stripped too —
      // resolveAggregate('Order') derives {pickupCode} from
      // the row, gated by pickupCodeVisible on the row's
      // current status (the same predicate this site applied
      // to the target status), so admin order.ready templates
      // keep rendering it without the secret in a payload.
      await this.outbox.enqueue(tx, {
        aggregateType: 'Order',
        aggregateId: id,
        eventType: 'order.status_changed',
        payload: {
          orderId: id,
          fromStatus: order.status,
          toStatus: to,
          promisedAt: row.promisedAt?.toISOString() ?? null,
        },
      });
      return row;
    });
    return this.presenter.serialize(updated, true);
  }
}
