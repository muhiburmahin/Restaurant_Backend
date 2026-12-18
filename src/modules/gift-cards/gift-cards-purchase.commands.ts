import { ConfigService } from '@nestjs/config';
import type { GiftCard, Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';
import { PrismaService } from '../../database/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import { createWithReferenceCode, enqueueOutbox, validationError } from '../audit-logs/shared.util';
import { allocateClawback } from './gift-card-money';
import { codeRef, restaurantName } from '../../config/brand';
import { formatCents } from '../../common/utils/money.util';
import type { GiftCardConfig, PendingOrderMeta } from './gift-cards.shared';
import {
  GiftCardContext, giftPurchaseAggregateMatches,
} from './gift-cards.shared';
import {
  GIFT_CARD_TX_MAX_WAIT_MS, GIFT_CARD_TX_TIMEOUT_MS,
  GiftCardsIssueCommands,
} from './gift-cards-issue.commands';
import type { CorporateEnquiryDto, CreateGiftCardOrderDto } from './gift-cards.dto';

/** Gift-card purchase commands: catalogue, orders, refunds (see GiftCardsService facade). */
export class GiftCardsPurchaseCommands {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly payments: PaymentsService,
    private readonly context: GiftCardContext,
    private readonly issue: GiftCardsIssueCommands,
  ) {}

  private assertStubAllowed(): void {
    if (this.config.get('NODE_ENV', { infer: true }) === 'production') {
      throw AppError.forbidden(
        'Stub gift-card confirmation is disabled in production.',
      );
    }
  }

  async catalog() {
    const [designs, config] = await Promise.all([
      this.prisma.giftCardDesign.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
      }),
      this.context.getConfig(),
    ]);
    return {
      designs,
      amountOptionsCents: config.amountOptionsCents,
      customAmount: { minCents: config.customMinCents, maxCents: config.customMaxCents },
      neverExpires: config.neverExpires,
      expiryMonths: config.neverExpires ? null : (config.expiryMonths ?? null),
      serviceFeeCents: 0,
      partialRedemption: true,
      deliveryMethods: ['EMAIL_NOW', 'EMAIL_SCHEDULED', 'PRINT_AT_HOME'],
    };
  }

  private async assertAmount(amountCents: number): Promise<GiftCardConfig> {
    const config = await this.context.getConfig();
    const isOption = config.amountOptionsCents.includes(amountCents);
    if (!isOption && (amountCents < config.customMinCents || amountCents > config.customMaxCents)) {
      throw validationError(
        `Choose a gift card amount of ${config.amountOptionsCents.map((c) => formatCents(c)).join(', ')}, or a custom amount between ${formatCents(config.customMinCents)} and ${formatCents(config.customMaxCents)}.`,
        'amountCents',
      );
    }
    return config;
  }

  /**
   * Create a PENDING gift-card order (Payment row + Stripe intent).
   * No card exists until the payment is confirmed and the
   * 'gift-card.purchase.paid' outbox handler issues it.
   */
  async createOrder(dto: CreateGiftCardOrderDto, buyerUserId?: string) {
    await this.assertAmount(dto.amountCents);
    const quantity = dto.quantity ?? 1;
    const deliveryMethod = dto.deliveryMethod ?? 'EMAIL_NOW';
    let scheduledAt: Date | undefined;
    if (deliveryMethod === 'EMAIL_SCHEDULED') {
      if (!dto.scheduledAt) {
        throw validationError('scheduledAt is required for scheduled email delivery.', 'scheduledAt');
      }
      scheduledAt = new Date(dto.scheduledAt);
      if (Number.isNaN(scheduledAt.getTime()) || scheduledAt <= new Date()) {
        throw validationError('scheduledAt must be a future date and time.', 'scheduledAt');
      }
      // Round-10: cap the horizon (money held for a card scheduled
      // years/decades out, expiry clock anchored to that date).
      if (scheduledAt.getTime() > Date.now() + 366 * 24 * 3600_000) {
        throw validationError(
          'scheduledAt can be at most 12 months ahead.',
          'scheduledAt',
        );
      }
    } else if (dto.scheduledAt) {
      // Round-10: silently ignoring scheduledAt sent the card
      // immediately when the buyer asked for a future date.
      throw validationError(
        'scheduledAt only applies to EMAIL_SCHEDULED delivery; choose that delivery method or remove scheduledAt.',
        'scheduledAt',
      );
    }
    if (deliveryMethod !== 'PRINT_AT_HOME' && !dto.recipientEmail) {
      throw validationError('recipientEmail is required for email delivery.', 'recipientEmail');
    }
    if (dto.designId) {
      const design = await this.prisma.giftCardDesign.findFirst({
        where: { id: dto.designId, isActive: true },
      });
      if (!design) throw validationError('designId does not match an available design.', 'designId');
    }
    const meta: PendingOrderMeta = {
      amountCents: dto.amountCents,
      quantity,
      designId: dto.designId,
      deliveryMethod,
      scheduledAt: scheduledAt?.toISOString(),
      recipientName: dto.recipientName,
      recipientEmail: dto.recipientEmail,
      senderName: dto.senderName,
      buyerEmail: dto.buyerEmail,
      message: dto.message,
      occasion: dto.occasion,
      buyerUserId,
    };
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      throw validationError('quantity must be between 1 and 20.', 'quantity');
    }
    const totalCents = dto.amountCents * quantity;
    // PaymentsService owns the Payment row + Stripe intent; the pending-order
    // details ride in providerMeta until the paid handler issues the card(s).
    // Round 17: stamped atomically with the Payment row — patching
    // providerMeta in a second update could be beaten by a fast paid
    // webhook, whose issuance then refused for missing order details
    // (and a failed patch stranded a payable intent with no meta).
    const intent = await this.payments.createIntent({
      purpose: 'GIFT_CARD_PURCHASE',
      amountCents: totalCents,
      description: `${restaurantName()} gift card purchase`,
      providerMeta: meta as unknown as Record<string, unknown>,
    });
    return {
      orderId: intent.paymentId,
      status: 'PENDING_PAYMENT',
      amountCents: dto.amountCents,
      quantity,
      totalCents,
      serviceFeeCents: 0,
      payment: {
        paymentId: intent.paymentId,
        clientSecret: intent.clientSecret,
        providerRef: intent.providerRef,
        stub: intent.stub,
      },
      note: 'Gift card(s) are issued only after payment is confirmed.',
    };
  }

  /** Demo-only: confirm a stub payment (never available with real Stripe). */
  async confirmStubOrder(paymentId: string) {
    this.assertStubAllowed();
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.purpose !== 'GIFT_CARD_PURCHASE') {
      throw AppError.notFound('Gift card order');
    }
    if (payment.provider !== 'STUB_DEMO') {
      throw AppError.forbidden('Stub confirmation is only available for stub/demo payments.');
    }
    if (payment.status === 'PAID') return { orderId: payment.id, status: 'PAID', alreadyPaid: true };
    // PaymentsService marks paid + enqueues gift-card.purchase.paid exactly once.
    await this.payments.confirmStatus(payment.id);
    // In stub mode with no outbox drain guaranteed, issue immediately through
    // the same handler path; issueFromPaidPayment is idempotent.
    const issued = await this.issue.issueFromPaidPayment(payment.id);
    return { orderId: payment.id, status: 'PAID', stub: true, issued };
  }

  /**
   * Purchase refunded/chargeback: disable (full) or reduce (partial)
   * every card issued for the payment. Idempotent via the applied
   * total recorded on the payment, under an advisory lock.
   */
  async handlePurchaseRefunded(
    paymentId: string,
    // Round 55B: outbox aggregate the payload payment must link
    // to (see giftPurchaseAggregateMatches in gift-cards.shared).
    aggregateId?: string,
  ): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        // Same advisory lock as issueFromPaidPayment (see there): if
        // this runs first and finds no issued cards, issuance afterwards
        // re-checks succeeded refunds under the lock and refuses.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`gift-purchase:${paymentId}`}))`;
        const payment = await tx.payment.findUnique({
          where: { id: paymentId },
          include: { refunds: { where: { status: 'SUCCEEDED' } } },
        });
        if (!payment || payment.purpose !== 'GIFT_CARD_PURCHASE') return;
        const meta = (payment.providerMeta ?? {}) as unknown as PendingOrderMeta & {
          issuedGiftCardIds?: string[];
          giftRefundAppliedCents?: number;
        };
        // Round 55B: a payload paymentId naming another guest's
        // refunded purchase must not claw back/disable their
        // cards under this event's aggregate. Throwing
        // dead-letters visibly instead of silently skipping a
        // possibly-real refund.
        if (
          aggregateId
          && !giftPurchaseAggregateMatches(
            aggregateId, payment, meta.issuedGiftCardIds,
          )
        ) {
          throw AppError.conflict(
            'Gift card payment does not match the event aggregate; refusing clawback.',
          );
        }
        const cardIds = (Array.isArray(meta.issuedGiftCardIds)
          ? meta.issuedGiftCardIds.filter(
            (id): id is string => typeof id === 'string' && id.length > 0,
          )
          : [])
          .concat(
            Array.isArray(meta.issuedGiftCardIds) && meta.issuedGiftCardIds.length
              ? []
              : payment.giftCardId ? [payment.giftCardId] : [],
          );
        if (!cardIds.length) return;
        const totalRefunded = Math.min(
          payment.amountCents,
          payment.refunds.reduce((sum, r) => sum + r.amountCents, 0),
        );
        // Round 55B numeric shape guard (providerMeta is a JSON
        // payload): only a non-negative integer applied total —
        // the only shape this handler writes — counts, capped at
        // the refunded total. A negative/fractional value
        // previously inflated the clawback delta past the actual
        // refund into the cards' remaining balance.
        const alreadyApplied = Math.min(
          totalRefunded,
          typeof meta.giftRefundAppliedCents === 'number'
            && Number.isInteger(meta.giftRefundAppliedCents)
            && meta.giftRefundAppliedCents > 0
            ? meta.giftRefundAppliedCents
            : 0,
        );
        const delta = totalRefunded - alreadyApplied;
        const fullyRefunded = totalRefunded >= payment.amountCents;
        const cards: GiftCard[] = [];
        for (const id of cardIds) {
          await tx.$queryRaw`SELECT id FROM "GiftCard" WHERE id = ${id} FOR UPDATE`;
          const card = await tx.giftCard.findUnique({ where: { id } });
          if (card) cards.push(card);
        }
        let clawedCents = 0;
        if (delta > 0) {
          const reductions = allocateClawback(cards.map((c) => c.balanceCents), delta);
          clawedCents = reductions.reduce((sum, r) => sum + r, 0);
          for (const [index, card] of cards.entries()) {
            const reduction = reductions[index] ?? 0;
            const balanceAfter = card.balanceCents - reduction;
            await tx.giftCard.update({
              where: { id: card.id },
              data: {
                balanceCents: balanceAfter,
                // Round 17: an untouched card (reduction 0, balance
                // still at face value) keeps ACTIVE instead of being
                // downgraded to PARTIALLY_REDEEMED by a sibling's
                // clawback.
                status: fullyRefunded
                  ? 'DISABLED'
                  : card.status === 'DISABLED'
                    ? 'DISABLED'
                    : balanceAfter === 0
                      ? 'FULLY_REDEEMED'
                      : balanceAfter >= card.initialAmountCents
                        ? 'ACTIVE'
                        : 'PARTIALLY_REDEEMED',
                version: { increment: 1 },
              },
            });
            if (reduction > 0) {
              await tx.giftCardTransaction.create({
                data: {
                  giftCardId: card.id, type: 'ADJUSTMENT',
                  amountCents: -reduction, balanceAfterCents: balanceAfter,
                  note: `Purchase refunded/chargeback (payment ${payment.id}): balance clawed back`,
                },
              });
            }
          }
        } else if (fullyRefunded) {
          // Legacy/already-applied full refund: still disable.
          await tx.giftCard.updateMany({
            where: { id: { in: cardIds }, status: { not: 'DISABLED' } },
            data: { status: 'DISABLED', version: { increment: 1 } },
          });
        }
        if (delta > 0) {
          await tx.payment.update({
            where: { id: payment.id },
            data: {
              providerMeta: {
                ...meta,
                // Round 17: record only what was actually clawed.
                // When part of the balance was already redeemed, the
                // shortfall stays outstanding: if that redemption is
                // later restored (order cancel), a re-run of this
                // handler claws the remainder instead of leaving
                // refunded money spendable.
                giftRefundAppliedCents: alreadyApplied + clawedCents,
              } as unknown as Prisma.InputJsonValue,
            },
          });
        }
      },
      {
        timeout: GIFT_CARD_TX_TIMEOUT_MS,
        maxWait: GIFT_CARD_TX_MAX_WAIT_MS,
      },
    );
  }

  async corporateEnquiry(dto: CorporateEnquiryDto) {
    const enquiry = await createWithReferenceCode(
      codeRef('CORP'),
      () => this.prisma.enquiry.count({ where: { code: { startsWith: `${codeRef('CORP')}-` } } }),
      (code) =>
        this.prisma.$transaction(async (tx) => {
          const created = await tx.enquiry.create({
            data: {
              code,
              type: 'CORPORATE_GIFT',
              guestName: dto.contactName,
              guestEmail: dto.contactEmail,
              guestPhone: dto.contactPhone ?? null,
              companyName: dto.companyName,
              guests: dto.quantity,
              message: dto.message ?? null,
              estimate: {
                quantity: dto.quantity,
                amountPerCardCents: dto.amountPerCardCents,
                totalCents: dto.quantity * dto.amountPerCardCents,
                note: 'Bulk pricing confirmed by the restaurant — no discount is promised here.',
              },
            },
          });
          // Round 54B (53C residual): id + enum only, matching
          // the enquiries creation shape; recipient/name/code
          // derive from the Enquiry row at drain time, so an
          // anonymized row sends nothing guest-facing and no
          // contact identity sits in the stored payload.
          await enqueueOutbox(tx, 'Enquiry', created.id, 'enquiry.received', {
            enquiryId: created.id, type: 'CORPORATE_GIFT',
          });
          return created;
        }),
    );
    return {
      reference: enquiry.code,
      status: enquiry.status,
      quantity: dto.quantity,
      amountPerCardCents: dto.amountPerCardCents,
      totalCents: dto.quantity * dto.amountPerCardCents,
      replyPromise: 'We reply within 4 hours.',
    };
  }
}
