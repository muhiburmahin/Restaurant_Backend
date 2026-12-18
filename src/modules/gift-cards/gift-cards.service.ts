/**
 * Gift-cards service — the front door for gift cards: buy, check balance,
 * redeem, corporate orders and admin actions. The detailed steps live in the
 * gift-cards-*.commands.ts files.
 */
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import type { PaginationDto } from '../../common/dto/pagination.dto';
import { OutboxService } from '../../common/outbox/outbox.service';
import { JobsService } from '../../common/jobs/jobs.service';
import type { Env } from '../../config/env.schema';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../../integrations/email/email.service';
import { PaymentsService } from '../payments/payments.service';
import type { GiftCardConfig } from './gift-cards.shared';
import { GiftCardContext } from './gift-cards.shared';
import { GiftCardsPurchaseCommands } from './gift-cards-purchase.commands';
import {
  GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS,
  GIFT_CARD_PAID_HANDLER_TIMEOUT_MS,
  GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS,
  GiftCardsIssueCommands,
} from './gift-cards-issue.commands';
import { GiftCardsRedeemCommands } from './gift-cards-redeem.commands';
import { GiftCardsAdminCommands } from './gift-cards-admin.commands';
import type {
  AdminCorporateOrderDto,
  AdminGiftCardQueryDto,
  AdminIssueGiftCardDto,
  CorporateEnquiryDto,
  CreateGiftCardDesignDto,
  CreateGiftCardOrderDto,
  GiftCardConfigDto,
  UpdateGiftCardDesignDto,
} from './gift-cards.dto';

// Public names that lived in this file before the round-10 split;
// re-exported so existing imports (controllers, specs) are unchanged.
export {
  GIFT_CARD_DEFAULTS,
  applyAdjustment,
  applyRedemption,
  type GiftCardConfig,
} from './gift-cards.shared';

/**
 * GiftCardsService — facade over the split collaborators:
 * - GiftCardContext: stored config + HMAC key.
 * - GiftCardsPurchaseCommands: catalogue, orders, purchase refunds.
 * - GiftCardsIssueCommands: issuance from paid payments, delivery.
 * - GiftCardsRedeemCommands: balance, redeem, refund redemption.
 * - GiftCardsAdminCommands: admin list/issue/adjust/designs/config.
 */
@Injectable()
export class GiftCardsService implements OnModuleInit {
  private readonly logger = new Logger(GiftCardsService.name);
  private readonly context: GiftCardContext;
  private readonly issue: GiftCardsIssueCommands;
  private readonly purchase: GiftCardsPurchaseCommands;
  private readonly redeemCommands: GiftCardsRedeemCommands;
  private readonly admin: GiftCardsAdminCommands;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly email: EmailService,
    private readonly payments: PaymentsService,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
  ) {
    this.context = new GiftCardContext(prisma, config);
    this.issue = new GiftCardsIssueCommands(prisma, email, this.logger, this.context);
    this.purchase = new GiftCardsPurchaseCommands(prisma, config, payments, this.context, this.issue);
    this.redeemCommands = new GiftCardsRedeemCommands(prisma, this.context);
    this.admin = new GiftCardsAdminCommands(prisma, this.context, this.issue);
  }

  // Round 37C: re-init guard. Jobs register by name (overwrite),
  // but outbox handlers are fresh closures each init and dedupe
  // only by identity — a second init double-delivered every event.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    // Issuance happens ONLY when payment is confirmed via the outbox.
    // Round 42B: explicit timeout covering the bounded handler
    // worst case (tx + inline delivery budget + one single-
    // attempt send + DB margin; see gift-cards-issue.commands).
    // Handler-path mail is single-attempt because a failure
    // lands on the delivery row for the resend job, and cards
    // past the inline budget defer to that job — so quantity-20
    // orders no longer get abandoned mid-loop at the 30s default.
    this.outbox?.registerHandler('gift-card.purchase.paid', async (event) => {
      const payload = event.payload as { paymentId?: string };
      const paymentId = payload.paymentId ?? event.aggregateId;
      await this.issueFromPaidPayment(paymentId, {
        // Round 55B: aggregate is the card (or the payment before
        // issuance); the payload paymentId is linkage by design,
        // validated against the payment row in the handler so a
        // poisoned payload cannot issue another guest's order.
        aggregateId: event.aggregateId,
        inlineDeliveryBudgetMs:
          GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS,
        emailMaxAttempts: 1,
        // Round 54B: forward the drain's DB-anchored nowAt so
        // scheduled-delivery/expiry decisions judge on the DB
        // clock, not this instance's (round 53B contract).
        nowAt: event.nowAt,
      });
    }, { timeoutMs: GIFT_CARD_PAID_HANDLER_TIMEOUT_MS });
    this.jobs?.register('gift-cards.scheduled-delivery', async (now) => {
      await this.deliverDue(now);
    });
    // Refunded/chargeback purchases must not leave spendable cards.
    // DB-only, but the transaction worst case equalled the 30s
    // default handler timeout (round 42B) — explicit headroom.
    this.outbox?.registerHandler('gift-card.purchase.refunded', async (event) => {
      const payload = event.payload as { paymentId?: string };
      // Round 55B: same linkage validation as the paid handler —
      // aggregate card/payment must match the payload payment's
      // own linkage, or the clawback would disable another
      // guest's cards. Payload amountCents/totalRefundedCents are
      // never read: clawback derives from DB refund rows.
      if (payload.paymentId) {
        await this.handlePurchaseRefunded(payload.paymentId, event.aggregateId);
      }
    }, { timeoutMs: GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS });
    this.jobs?.register('gift-cards.delivery-resend', async (now) => {
      await this.resendFailedDeliveries(now);
    });
    if (!this.outbox) {
      this.logger.warn(
        'OutboxService not injectable in GiftCardsModule — coordinator must provide it globally so gift-card.purchase.paid is handled.',
      );
    }
  }

  // Delegates: public API unchanged; implementation lives in the
  // purchase / issue / redeem / admin collaborators wired above.

  async getConfig(): Promise<GiftCardConfig> {
    return this.context.getConfig();
  }

  async catalog() {
    return this.purchase.catalog();
  }

  async createOrder(dto: CreateGiftCardOrderDto, buyerUserId?: string) {
    return this.purchase.createOrder(dto, buyerUserId);
  }

  async confirmStubOrder(paymentId: string) {
    return this.purchase.confirmStubOrder(paymentId);
  }

  async handlePurchaseRefunded(
    paymentId: string,
    aggregateId?: string,
  ): Promise<void> {
    return this.purchase.handlePurchaseRefunded(paymentId, aggregateId);
  }

  async corporateEnquiry(dto: CorporateEnquiryDto) {
    return this.purchase.corporateEnquiry(dto);
  }

  async issueFromPaidPayment(
    paymentId: string,
    opts: {
      inlineDeliveryBudgetMs?: number;
      emailMaxAttempts?: number;
      nowAt?: () => Date;
      aggregateId?: string;
    } = {},
  ): Promise<{ giftCardCodes: string[] }> {
    return this.issue.issueFromPaidPayment(paymentId, opts);
  }

  async deliverDue(now = new Date()): Promise<{ delivered: number }> {
    return this.issue.deliverDue(now);
  }

  async deliverWithFreshSecret(giftCardId: string): Promise<boolean> {
    return this.issue.deliverWithFreshSecret(giftCardId);
  }

  async adminResendDelivery(id: string, actorId: string) {
    return this.issue.adminResendDelivery(id, actorId);
  }

  async resendFailedDeliveries(now = new Date()): Promise<{ resent: number }> {
    return this.issue.resendFailedDeliveries(now);
  }

  async balance(code: string) {
    return this.redeemCommands.balance(code);
  }

  async redeem(
    params: {
    code?: string;
    giftCardId?: string;
    amountCents: number;
    orderId?: string;
    idempotencyKey?: string;
  },
  ): Promise<{ giftCardId: string; codeLast4: string | null; redeemedCents: number; balanceAfterCents: number }> {
    return this.redeemCommands.redeem(params);
  }

  async refundRedemption(
    params: {
    giftCardId: string;
    amountCents: number;
    orderId?: string;
    reason: string;
  },
  ) {
    return this.redeemCommands.refundRedemption(params);
  }

  async adminList(q: AdminGiftCardQueryDto) {
    return this.admin.adminList(q);
  }

  async adminDetail(id: string) {
    return this.admin.adminDetail(id);
  }

  async adminTransactions(id: string, q: ListQueryDto) {
    return this.admin.adminTransactions(id, q);
  }

  async adminIssue(dto: AdminIssueGiftCardDto, actorId: string, idempotencyKey?: string) {
    return this.admin.adminIssue(dto, actorId, idempotencyKey);
  }

  async adminCorporateOrder(dto: AdminCorporateOrderDto, actorId: string, idempotencyKey?: string) {
    return this.admin.adminCorporateOrder(dto, actorId, idempotencyKey);
  }

  async adminAdjust(id: string, deltaCents: number, reason: string, actorId: string) {
    return this.admin.adminAdjust(id, deltaCents, reason, actorId);
  }

  async adminDisable(id: string, reason: string, actorId: string) {
    return this.admin.adminDisable(id, reason, actorId);
  }

  async adminListDesigns(q: PaginationDto) {
    return this.admin.adminListDesigns(q);
  }

  async adminDesignDetail(id: string) {
    return this.admin.adminDesignDetail(id);
  }

  async adminCreateDesign(dto: CreateGiftCardDesignDto, actorId: string) {
    return this.admin.adminCreateDesign(dto, actorId);
  }

  async adminUpdateDesign(id: string, dto: UpdateGiftCardDesignDto, actorId: string) {
    return this.admin.adminUpdateDesign(id, dto, actorId);
  }

  async adminDeleteDesign(id: string, actorId: string) {
    return this.admin.adminDeleteDesign(id, actorId);
  }

  async adminUpdateConfig(dto: GiftCardConfigDto, actorId: string) {
    return this.admin.adminUpdateConfig(dto, actorId);
  }
}
