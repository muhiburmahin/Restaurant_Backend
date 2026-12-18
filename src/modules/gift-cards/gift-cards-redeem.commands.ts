import { HttpStatus } from '@nestjs/common';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { hashGiftCardSecret } from '../../common/utils/security.util';
import { PrismaService } from '../../database/prisma.service';
import { validationError } from '../audit-logs/shared.util';
import { clampRestoreCents, isGiftCardSpendable, normalizeGiftCardSecret } from './gift-card-money';
import { applyRedemption, GiftCardContext } from './gift-cards.shared';

/** Gift-card balance / redemption commands (see GiftCardsService facade). */
export class GiftCardsRedeemCommands {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: GiftCardContext,
  ) {}

  async balance(code: string) {
    const secret = normalizeGiftCardSecret(code);
    const card = await this.prisma.giftCard.findUnique({
      where: { codeHash: hashGiftCardSecret(secret, this.context.hmacKey()) },
      include: {
        transactions: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });
    if (!card) {
      throw new AppError(
        ErrorCodes.NOT_FOUND,
        "We couldn't find that card — check the code and try again.",
        HttpStatus.NOT_FOUND,
      );
    }
    return {
      codeLast4: card.codeLast4,
      reference: card.code,
      balanceCents: card.balanceCents,
      initialAmountCents: card.initialAmountCents,
      status: card.status,
      expiresAt: card.expiresAt,
      neverExpires: card.expiresAt === null,
      history: card.transactions.map((t) => ({
        type: t.type, amountCents: t.amountCents,
        balanceAfterCents: t.balanceAfterCents, createdAt: t.createdAt,
      })),
    };
  }

  /**
   * Redeem against an order (used by the orders module). Row-locked,
   * immutable ledger + redemption record, partial/multiple redemption,
   * balance never goes negative. Idempotent on idempotencyKey.
   */
  async redeem(params: {
    code?: string;
    giftCardId?: string;
    amountCents: number;
    orderId?: string;
    idempotencyKey?: string;
  }): Promise<{ giftCardId: string; codeLast4: string | null; redeemedCents: number; balanceAfterCents: number }> {
    if (!params.code) {
      // Redemption is by secret only; an internal id is not a credential.
      throw validationError('code (the redemption secret) is required.', 'code');
    }
    // The idempotency key is bound to card + amount + order: replaying
    // it for a different redemption is a conflict, never a silent
    // return of the other redemption as if this spend succeeded.
    type PriorRedemption = {
      giftCardId: string;
      amountCents: number;
      orderId: string | null;
      balanceAfterCents: number;
      giftCard: { codeLast4: string | null };
    };
    const assertKeyBoundToRequest = (prior: PriorRedemption, cardId?: string) => {
      if (
        prior.amountCents !== params.amountCents ||
        (prior.orderId ?? null) !== (params.orderId ?? null) ||
        (params.giftCardId !== undefined && params.giftCardId !== prior.giftCardId) ||
        (cardId !== undefined && cardId !== prior.giftCardId)
      ) {
        throw AppError.conflict(
          'Idempotency key already used for a different gift card redemption.',
        );
      }
    };
    const replay = (prior: PriorRedemption) => ({
      giftCardId: prior.giftCardId,
      codeLast4: prior.giftCard.codeLast4,
      redeemedCents: prior.amountCents,
      balanceAfterCents: prior.balanceAfterCents,
    });
    const findPrior = () => this.prisma.giftCardRedemption.findUnique({
      where: { idempotencyKey: params.idempotencyKey as string },
      include: { giftCard: { select: { codeLast4: true } } },
    });
    let prior: PriorRedemption | null = null;
    if (params.idempotencyKey) {
      prior = await findPrior();
      if (prior) assertKeyBoundToRequest(prior);
    }
    const lookup = await this.prisma.giftCard.findUnique({
      where: {
        codeHash: hashGiftCardSecret(normalizeGiftCardSecret(params.code), this.context.hmacKey()),
      },
      select: { id: true },
    });
    if (prior) {
      // Amount/order matched; the secret must belong to the same card.
      if (!lookup || lookup.id !== prior.giftCardId) {
        throw AppError.conflict(
          'Idempotency key already used for a different gift card redemption.',
        );
      }
      return replay(prior);
    }
    const lookupId = lookup && (!params.giftCardId || params.giftCardId === lookup.id)
      ? lookup.id
      : null;
    if (!lookupId) {
      throw new AppError(
        ErrorCodes.NOT_FOUND,
        "We couldn't find that card — check the code and try again.",
        HttpStatus.NOT_FOUND,
      );
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
          SELECT * FROM "GiftCard" WHERE id = ${lookupId} FOR UPDATE`;
        const locked = rows[0];
        if (!locked) throw AppError.notFound('Gift card');
        if (params.idempotencyKey) {
          // Concurrent same-key redeem on this card serialized on the row
          // lock above; replay the winner instead of debiting twice.
          const winner = await tx.giftCardRedemption.findUnique({
            where: { idempotencyKey: params.idempotencyKey },
            include: { giftCard: { select: { codeLast4: true } } },
          });
          if (winner) {
            assertKeyBoundToRequest(winner, lookupId);
            return replay(winner);
          }
        }
        const card = await tx.giftCard.findUniqueOrThrow({ where: { id: lookupId } });
        // Status/expiry/schedule rechecked under the row lock.
        if (!isGiftCardSpendable(card)) {
          throw AppError.conflict(
            card.status === 'DISABLED'
              ? 'This gift card has been disabled and cannot be redeemed.'
              : card.expiresAt && card.expiresAt <= new Date()
                ? 'This gift card has expired.'
                : 'This gift card has not been delivered yet and cannot be redeemed.',
          );
        }
        const { balanceAfterCents, status } = applyRedemption(card.balanceCents, params.amountCents);
        await tx.giftCard.update({
          where: { id: card.id },
          data: { balanceCents: balanceAfterCents, status, version: { increment: 1 } },
        });
        await tx.giftCardTransaction.create({
          data: {
            giftCardId: card.id, type: 'REDEEM',
            amountCents: -params.amountCents, balanceAfterCents,
            orderId: params.orderId ?? null,
            note: params.orderId ? `Redeemed on order ${params.orderId}` : 'Redeemed',
          },
        });
        await tx.giftCardRedemption.create({
          data: {
            giftCardId: card.id,
            orderId: params.orderId ?? null,
            amountCents: params.amountCents,
            balanceAfterCents,
            idempotencyKey: params.idempotencyKey ?? null,
          },
        });
        return {
          giftCardId: card.id,
          codeLast4: card.codeLast4,
          redeemedCents: params.amountCents,
          balanceAfterCents,
        };
      });
    } catch (err) {
      // Concurrent same-key redeem on a DIFFERENT card: the unique
      // idempotencyKey rolled this transaction back. Surface it as the
      // binding conflict (or replay, if it was in fact this request).
      if (params.idempotencyKey && (err as { code?: string })?.code === 'P2002') {
        const winner = await findPrior();
        if (winner) {
          assertKeyBoundToRequest(winner, lookupId);
          return replay(winner);
        }
      }
      throw err;
    }
  }

  /** Reverse a redemption (order cancelled/refunded). Row-locked, ledgered. */
  async refundRedemption(params: {
    giftCardId: string;
    amountCents: number;
    orderId?: string;
    reason: string;
  }) {
    if (!Number.isInteger(params.amountCents) || params.amountCents <= 0) {
      throw validationError('amountCents must be a positive whole number of cents.', 'amountCents');
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "GiftCard" WHERE id = ${params.giftCardId} FOR UPDATE`;
      const card = await tx.giftCard.findUnique({ where: { id: params.giftCardId } });
      if (!card) throw AppError.notFound('Gift card');
      if (params.orderId) {
        const prior = await tx.giftCardTransaction.findFirst({
          where: { giftCardId: card.id, orderId: params.orderId, type: 'REFUND' },
        });
        if (prior) return { giftCardId: card.id, balanceAfterCents: card.balanceCents };
      }
      // Clamp at face value (round-6): an admin top-up after the
      // redemption leaves less headroom than the amount being
      // restored; ledger exactly what is credited.
      const restoredCents = clampRestoreCents({
        balanceCents: card.balanceCents,
        initialAmountCents: card.initialAmountCents,
        requestedCents: params.amountCents,
      });
      const balanceAfterCents = card.balanceCents + restoredCents;
      await tx.giftCard.update({
        where: { id: card.id },
        data: {
          balanceCents: balanceAfterCents,
          status: card.status === 'DISABLED'
            ? 'DISABLED'
            : balanceAfterCents >= card.initialAmountCents ? 'ACTIVE' : 'PARTIALLY_REDEEMED',
          version: { increment: 1 },
        },
      });
      await tx.giftCardTransaction.create({
        data: {
          giftCardId: card.id, type: 'REFUND', amountCents: restoredCents,
          balanceAfterCents, orderId: params.orderId ?? null, note: params.reason,
        },
      });
      return { giftCardId: card.id, balanceAfterCents, restoredCents };
    });
  }
}
