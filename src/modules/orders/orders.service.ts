import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import type { Env } from '../../config/env.schema';
import { PaymentsService } from '../payments/payments.service';
import { CodeAttemptLimiter } from '../reservations/code-attempt-limiter';
import { JobsService } from '../../common/jobs/jobs.service';
import type { PaginatedResult } from '../../common/dto/pagination.dto';
import type {
  CreateOrderDto,
  OrderListQueryDto,
  OrderStatusDto,
  QuoteOrderDto,
} from './orders.dto';
import { OrdersCheckoutCommands } from './orders-checkout.commands';
import { OrdersLifecycleCommands } from './orders-lifecycle.commands';
import { OrdersPricingPresenter, type OrderContext } from './orders-pricing-presenter';
import { OrdersQueries } from './orders-queries';
import {
  ORDER_REFUND_EVENT,
  ORDER_REFUND_HANDLER_TIMEOUT_MS,
  type OrderRefundPayload,
} from './order-refund.service';

export { ORDER_STATUSES } from './orders-queries';

@Injectable()
export class OrdersService implements OnModuleInit {
  private readonly logger = new Logger(OrdersService.name);
  private readonly outbox: OutboxService;
  private readonly codeLimiter: CodeAttemptLimiter;
  private readonly presenter: OrdersPricingPresenter;
  private readonly queries: OrdersQueries;
  private readonly lifecycle: OrdersLifecycleCommands;
  private readonly checkout: OrdersCheckoutCommands;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly config: ConfigService<Env, true>,
    @Optional() outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
  ) {
    this.outbox = outbox ?? new OutboxService(prisma);
    this.codeLimiter = new CodeAttemptLimiter(prisma);
    this.presenter = new OrdersPricingPresenter(prisma, config);
    this.queries = new OrdersQueries(prisma, this.codeLimiter, this.presenter);
    this.lifecycle = new OrdersLifecycleCommands(
      prisma,
      payments,
      this.outbox,
      this.logger,
      this.queries,
      this.presenter,
    );
    this.checkout = new OrdersCheckoutCommands(
      prisma,
      payments,
      this.outbox,
      this.logger,
      this.presenter,
      this.queries,
      this.lifecycle,
    );
  }

  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    this.outbox.registerHandler(
      ORDER_REFUND_EVENT,
      async (event) => {
        await this.lifecycle.processOrderRefund({
          ...(event.payload && typeof event.payload === 'object'
            ? (event.payload as Record<string, unknown>)
            : {}),
          orderId: event.aggregateId,
        } as OrderRefundPayload);
      },
      { timeoutMs: ORDER_REFUND_HANDLER_TIMEOUT_MS },
    );
    this.jobs?.register('orders.expire-unpaid', async (now) => {
      const { cancelled, deferred } = await this.expireUnpaidOrders(now);
      try {
        const { enqueued } = await this.lifecycle.backfillOrderRefunds(now);
        if (enqueued) {
          this.logger.log(`Order refund backfill events enqueued: ${enqueued}`);
        }
      } catch (err) {
        this.logger.warn(`Order refund backfill failed: ${String(err)}`);
      }
      if (cancelled) this.logger.log(`Expired unpaid orders cancelled: ${cancelled}`);
      // Round 44C: deferred candidates stay eligible next tick;
      // the sweep itself logs the deferral, this keeps the job
      // summary honest about work left behind.
      if (deferred) {
        this.logger.log(`Expired unpaid orders deferred to next tick: ${deferred}`);
      }
    });
  }

  // Delegates: public API unchanged; implementation lives in the
  // queries / checkout-commands / lifecycle-commands / pricing-presenter
  // collaborators wired above.

  quote(dto: QuoteOrderDto, authorization?: string) {
    return this.checkout.quote(dto, authorization);
  }

  create(dto: CreateOrderDto, authorization?: string) {
    return this.checkout.create(dto, authorization);
  }

  getByCode(code: string, phone: string) {
    return this.queries.getByCode(code, phone);
  }

  reorder(code: string, phone: string) {
    return this.queries.reorder(code, phone);
  }

  retryPayment(code: string, phone: string) {
    return this.checkout.retryPayment(code, phone);
  }

  expireUnpaidOrders(now = new Date()): Promise<{ cancelled: number; deferred: number }> {
    return this.checkout.expireUnpaidOrders(now);
  }

  cancelByCode(code: string, phone: string, reason?: string) {
    return this.lifecycle.cancelByCode(code, phone, reason);
  }

  cancelOrder(id: string, reason: string, actorId?: string) {
    return this.lifecycle.cancelOrder(id, reason, actorId);
  }

  /** ORDER_REFUND_EVENT handler body (round 45B). */
  processOrderRefund(payload: OrderRefundPayload) {
    return this.lifecycle.processOrderRefund(payload);
  }

  list(
    query: OrderListQueryDto,
  ): Promise<PaginatedResult<unknown> & { statusCounts: Record<OrderStatus, number> }> {
    return this.queries.list(query);
  }

  getAdmin(id: string) {
    return this.queries.getAdmin(id);
  }

  changeStatus(id: string, dto: OrderStatusDto, actorId?: string) {
    return this.lifecycle.changeStatus(id, dto, actorId);
  }

  // Kept on the facade (was a private method here pre-split; tests reach
  // it via a cast).
  private assertKitchenOpenAt(
    tx: Prisma.TransactionClient,
    ctx: OrderContext,
    when: Date,
    scheduled = true,
  ): Promise<void> {
    return this.checkout.assertKitchenOpenAt(tx, ctx, when, scheduled);
  }
}
