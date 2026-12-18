import { HttpStatus } from '@nestjs/common';
import { Prisma, type GiftCard } from '@prisma/client';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import {
  actorScope,
  hashRequestBody,
  IN_PROGRESS_STALE_MS,
} from '../../common/idempotency/idempotency';
import { assertValidIdempotencyKey } from '../../common/validation/header-validation';
import { paginate, type PaginationDto } from '../../common/dto/pagination.dto';
import { parseSort, ListQueryDto } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import { isUniqueViolation, putSetting, validationError, writeAudit } from '../audit-logs/shared.util';
import { assertAdminIssuanceCaps } from './gift-card-money';
import type { GiftCardConfig } from './gift-cards.shared';
import { applyAdjustment, GiftCardContext } from './gift-cards.shared';
import {
  GIFT_CARD_ADMIN_DELIVERY_BUDGET_MS, GiftCardsIssueCommands,
} from './gift-cards-issue.commands';
import type {
  AdminCorporateOrderDto,
  AdminGiftCardQueryDto,
  AdminIssueGiftCardDto,
  CreateGiftCardDesignDto,
  GiftCardConfigDto,
  UpdateGiftCardDesignDto,
} from './gift-cards.dto';

/** Gift-card admin commands: list/detail, issue, adjust, designs, config (see GiftCardsService facade). */
export class GiftCardsAdminCommands {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: GiftCardContext,
    private readonly issue: GiftCardsIssueCommands,
  ) {}

  // ------------------------------------------------------------------ admin
  async adminList(q: AdminGiftCardQueryDto) {
    const where: Prisma.GiftCardWhereInput = {
      ...(q.status ? { status: q.status as GiftCard['status'] } : {}),
      ...(q.isCorporate !== undefined ? { isCorporate: q.isCorporate === 'true' } : {}),
      ...(q.search
        ? {
            OR: [
              { code: { contains: q.search, mode: 'insensitive' } },
              { recipientEmail: { contains: q.search, mode: 'insensitive' } },
              { buyerEmail: { contains: q.search, mode: 'insensitive' } },
              { codeLast4: q.search },
            ],
          }
        : {}),
    };
    const [items, total, liability] = await Promise.all([
      this.prisma.giftCard.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'balanceCents', 'initialAmountCents']),
        skip: q.skip, take: q.take,
        select: {
          id: true, code: true, codeLast4: true, status: true,
          initialAmountCents: true, balanceCents: true, recipientName: true,
          recipientEmail: true, buyerEmail: true, isCorporate: true,
          deliveryMethod: true, scheduledAt: true, expiresAt: true, createdAt: true,
        },
      }),
      this.prisma.giftCard.count({ where }),
      this.prisma.giftCard.aggregate({
        where: { status: { in: ['ACTIVE', 'PARTIALLY_REDEEMED'] } },
        _sum: { balanceCents: true },
      }),
    ]);
    return {
      ...paginate(items, total, q.page, q.limit),
      outstandingLiabilityCents: liability._sum.balanceCents ?? 0,
    };
  }

  async adminDetail(id: string) {
    const card = await this.prisma.giftCard.findUnique({
      where: { id },
      include: {
        design: true,
        transactions: { orderBy: { createdAt: 'desc' }, take: 100 },
        deliveries: { orderBy: { createdAt: 'desc' }, take: 100 }, // round-31C: cap like siblings
        redemptions: { orderBy: { redeemedAt: 'desc' }, take: 100 },
      },
    });
    if (!card) throw AppError.notFound('Gift card');
    const { codeHash: _codeHash, pinHash: _pinHash, ...safe } = card;
    return safe;
  }

  async adminTransactions(id: string, q: ListQueryDto) {
    const card = await this.prisma.giftCard.findUnique({ where: { id }, select: { id: true } });
    if (!card) throw AppError.notFound('Gift card');
    const [items, total] = await Promise.all([
      this.prisma.giftCardTransaction.findMany({
        where: { giftCardId: id },
        orderBy: parseSort(q.sort, ['createdAt', 'amountCents']),
        skip: q.skip, take: q.take,
      }),
      this.prisma.giftCardTransaction.count({ where: { giftCardId: id } }),
    ]);
    return paginate(items, total, q.page, q.limit);
  }

  // ------------------------------------------------- admin issuance
  /**
   * Round 18 idempotency for admin issuance, service-level on the
   * existing IdempotencyRecord table (no schema change). The generic
   * @Idempotent interceptor cannot be used here: it persists the full
   * response body (the one-time redemption secret must never be
   * stored — cards keep only its hash) and deletes its record on
   * error, so a partial batch retry re-issued everything. Here the
   * stored replay body never contains secrets, completion is written
   * inside the issuance transaction, and the claim is released only
   * when issuance rolled back (nothing was issued, retry is safe).
   * Without a key, issuance is still atomic (all-or-none); the key
   * additionally dedupes retry-after-success / double-submit.
   */
  private normalizeIdempotencyKey(key?: string): string | null {
    if (!key || key.trim() === '') return null;
    const trimmed = key.trim();
    assertValidIdempotencyKey(trimmed);
    return trimmed;
  }

  private async claimAdminIdempotency(
    scope: string,
    key: string,
    dto: unknown,
    actorId: string,
  ): Promise<{ recordId: string } | { replay: Record<string, unknown> }> {
    const boundScope = actorScope(scope, actorId);
    const requestHash = hashRequestBody(dto);
    const ttlMs = 24 * 60 * 60 * 1000;
    try {
      const created = await this.prisma.idempotencyRecord.create({
        data: {
          scope: boundScope, key, requestHash,
          expiresAt: new Date(Date.now() + ttlMs),
        },
      });
      return { recordId: created.id };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { scope_key: { scope: boundScope, key } },
    });
    if (!existing) {
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'A request with this Idempotency-Key is still in progress.',
        HttpStatus.CONFLICT,
      );
    }
    if (existing.expiresAt <= new Date()) {
      const claimed = await this.prisma.idempotencyRecord.updateMany({
        where: { id: existing.id, expiresAt: { lte: new Date() } },
        data: {
          requestHash, responseStatus: null,
          responseBody: Prisma.DbNull, resourceType: null, resourceId: null,
          expiresAt: new Date(Date.now() + ttlMs),
        },
      });
      if (claimed.count === 1) return { recordId: existing.id };
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'A request with this Idempotency-Key is still in progress.',
        HttpStatus.CONFLICT,
      );
    }
    if (existing.requestHash !== requestHash) {
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'Idempotency-Key was already used with a different request body.',
        HttpStatus.CONFLICT,
      );
    }
    if (existing.responseStatus === null) {
      // Abandoned claim (winner died mid-issuance; the issuance
      // transaction rolled back, so nothing was issued): reclaim
      // after the same stale window the interceptor uses.
      if (
        existing.updatedAt &&
        existing.updatedAt.getTime() <= Date.now() - IN_PROGRESS_STALE_MS
      ) {
        const claimed = await this.prisma.idempotencyRecord.updateMany({
          where: {
            id: existing.id, responseStatus: null,
            updatedAt: existing.updatedAt,
          },
          data: { expiresAt: new Date(Date.now() + ttlMs) },
        });
        if (claimed.count === 1) return { recordId: existing.id };
      }
      throw new AppError(
        ErrorCodes.IDEMPOTENCY_CONFLICT,
        'A request with this Idempotency-Key is still in progress.',
        HttpStatus.CONFLICT,
      );
    }
    return {
      replay: (existing.responseBody ?? {}) as Record<string, unknown>,
    };
  }

  private async releaseAdminIdempotency(recordId: string): Promise<void> {
    // Issuance rolled back: nothing was issued, so the key must be
    // immediately retryable. Only an in-progress claim is released.
    await this.prisma.idempotencyRecord
      .deleteMany({ where: { id: recordId, responseStatus: null } })
      .catch(() => undefined);
  }

  async adminIssue(dto: AdminIssueGiftCardDto, actorId: string, idempotencyKey?: string) {
    try {
      assertAdminIssuanceCaps({ amountPerCardCents: dto.amountCents, quantity: 1 });
    } catch (err) {
      throw validationError(err instanceof Error ? err.message : 'Invalid amount.', 'amountCents');
    }
    const key = this.normalizeIdempotencyKey(idempotencyKey);
    const claim = key
      ? await this.claimAdminIdempotency('gift-cards.admin-issue', key, dto, actorId)
      : null;
    if (claim && 'replay' in claim) {
      return {
        ...claim.replay,
        redemptionCode: null,
        idempotentReplay: true,
        note: 'Idempotent replay: original card returned, no second card issued. The redemption code was shown once and is not stored; use resend-delivery to email a fresh code.',
      };
    }
    let safeBody: Record<string, unknown> = {};
    let issued: Awaited<ReturnType<GiftCardsIssueCommands['issueCardsBatch']>>;
    try {
      issued = await this.issue.issueCardsBatch(
        [{
          amountCents: dto.amountCents,
          designId: dto.designId,
          recipientName: dto.recipientName,
          recipientEmail: dto.recipientEmail,
          senderName: dto.senderName,
          message: dto.message,
          note: `Admin issue: ${dto.reason}`,
          ...(dto.sendEmail && dto.recipientEmail
            ? {
                delivery: {
                  recipientName: dto.recipientName ?? null,
                  recipientEmail: dto.recipientEmail,
                },
              }
            : {}),
        }],
        async (tx, rows) => {
          const card = rows[0]!.card;
          safeBody = {
            id: card.id, reference: card.code, codeLast4: card.codeLast4,
            balanceCents: card.balanceCents,
            expiresAt: card.expiresAt?.toISOString() ?? null,
          };
          await writeAudit(tx, {
            actorId, action: 'gift_card.issue', entityType: 'GiftCard', entityId: card.id,
            after: { code: card.code, amountCents: dto.amountCents, reason: dto.reason },
          });
          if (claim) {
            await tx.idempotencyRecord.update({
              where: { id: claim.recordId },
              data: {
                responseStatus: 201,
                responseBody: safeBody as Prisma.InputJsonValue,
                resourceType: 'GiftCard', resourceId: card.id,
              },
            });
          }
        },
      );
    } catch (err) {
      if (claim) await this.releaseAdminIdempotency(claim.recordId);
      throw err;
    }
    const { card, secret, deliveryRequested } = issued[0]!;
    // Round 43C: single attempt — a full-budget send (~121s
    // worst case) outlives the default 60s request timeout and
    // the 504 would swallow the one-time redemptionCode below;
    // a transient failure is retried by the resend job.
    const delivered = deliveryRequested
      ? await this.issue.deliverBestEffort(card, secret, { maxAttempts: 1 })
      : true;
    return {
      ...safeBody,
      // Shown exactly once, in this response only; never stored or logged.
      redemptionCode: secret,
      ...(deliveryRequested && !delivered ? { deliveryFailed: true } : {}),
    };
  }

  async adminCorporateOrder(dto: AdminCorporateOrderDto, actorId: string, idempotencyKey?: string) {
    // Round 43C: inline-delivery budget is measured from the
    // request starting, so a slow issuance transaction leaves
    // correspondingly less (or no) inline delivery time.
    const requestStartedAtMs = Date.now();
    const recipients = dto.recipients ?? [];
    const quantity = recipients.length || dto.quantity;
    if (!quantity) {
      throw validationError('Provide either recipients or quantity for a corporate order.', 'quantity');
    }
    try {
      assertAdminIssuanceCaps({ amountPerCardCents: dto.amountPerCardCents, quantity });
    } catch (err) {
      throw validationError(
        err instanceof Error ? err.message : 'Invalid corporate order.',
        'amountPerCardCents',
      );
    }
    const key = this.normalizeIdempotencyKey(idempotencyKey);
    const claim = key
      ? await this.claimAdminIdempotency('gift-cards.admin-corporate-order', key, dto, actorId)
      : null;
    if (claim && 'replay' in claim) {
      return {
        ...claim.replay,
        idempotentReplay: true,
        note: 'Idempotent replay: original batch returned, no second batch issued. Redemption codes were shown once and are not stored; use resend-delivery to email fresh codes.',
      };
    }
    let safeBody: Record<string, unknown> = {};
    let issued: Awaited<ReturnType<GiftCardsIssueCommands['issueCardsBatch']>>;
    try {
      issued = await this.issue.issueCardsBatch(
        Array.from({ length: quantity }, (_, i) => {
          const recipient = recipients[i];
          return {
            amountCents: dto.amountPerCardCents,
            recipientName: recipient?.name,
            recipientEmail: recipient?.email,
            senderName: dto.companyName,
            buyerEmail: dto.buyerEmail,
            isCorporate: true,
            note: `Corporate bulk issue for ${dto.companyName}: ${dto.reason}`,
            ...(recipient
              ? {
                  delivery: {
                    recipientName: recipient.name,
                    recipientEmail: recipient.email,
                  },
                }
              : {}),
          };
        }),
        async (tx, rows) => {
          safeBody = {
            companyName: dto.companyName,
            quantity,
            amountPerCardCents: dto.amountPerCardCents,
            totalCents: quantity * dto.amountPerCardCents,
            cards: rows.map(({ card }, i) => ({
              reference: card.code, codeLast4: card.codeLast4,
              ...(recipients[i] ? { recipientEmail: recipients[i]!.email } : {}),
            })),
          };
          await writeAudit(tx, {
            actorId, action: 'gift_card.corporate_issue', entityType: 'GiftCard',
            after: {
              companyName: dto.companyName, quantity,
              amountPerCardCents: dto.amountPerCardCents,
              totalCents: quantity * dto.amountPerCardCents, reason: dto.reason,
            },
          });
          if (claim) {
            await tx.idempotencyRecord.update({
              where: { id: claim.recordId },
              data: {
                responseStatus: 201,
                responseBody: safeBody as Prisma.InputJsonValue,
                resourceType: 'GiftCardBatch',
                resourceId: rows[0]?.card.id ?? null,
              },
            });
          }
        },
      );
    } catch (err) {
      if (claim) await this.releaseAdminIdempotency(claim.recordId);
      throw err;
    }
    const cards: Array<Record<string, unknown>> = [];
    const deferred: GiftCard[] = [];
    for (const [i, { card, secret, deliveryRequested }] of issued.entries()) {
      const recipient = recipients[i];
      if (recipient && deliveryRequested) {
        // Round 43C: single-attempt sends started only inside
        // the admin delivery budget (up to 500 recipients at
        // the full budget was hours of inline SMTP, long past
        // any request timeout); the rest defer to the resend
        // job's next tick via the deferred marker.
        if (
          Date.now() - requestStartedAtMs
          >= GIFT_CARD_ADMIN_DELIVERY_BUDGET_MS
        ) {
          deferred.push(card);
          cards.push({
            reference: card.code, codeLast4: card.codeLast4,
            recipientEmail: recipient.email,
            deliveryDeferred: true,
          });
          continue;
        }
        const delivered = await this.issue.deliverBestEffort(
          card, secret, { maxAttempts: 1 },
        );
        cards.push({
          reference: card.code, codeLast4: card.codeLast4,
          recipientEmail: recipient.email,
          ...(delivered ? {} : { deliveryFailed: true }),
        });
      } else {
        // No recipient: the code is returned once to the admin buyer.
        cards.push({ reference: card.code, codeLast4: card.codeLast4, redemptionCode: secret });
      }
    }
    await this.issue.deferDeliveries(deferred);
    return {
      companyName: dto.companyName,
      quantity,
      amountPerCardCents: dto.amountPerCardCents,
      totalCents: quantity * dto.amountPerCardCents,
      cards,
    };
  }

  async adminAdjust(id: string, deltaCents: number, reason: string, actorId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "GiftCard" WHERE id = ${id} FOR UPDATE`;
      const card = await tx.giftCard.findUnique({ where: { id } });
      if (!card) throw AppError.notFound('Gift card');
      const balanceAfterCents = applyAdjustment(
        card.balanceCents, deltaCents, card.initialAmountCents,
      );
      const updated = await tx.giftCard.update({
        where: { id },
        data: {
          balanceCents: balanceAfterCents,
          // Round 17: a top-up back to face value is ACTIVE again,
          // not PARTIALLY_REDEEMED.
          status: card.status === 'DISABLED'
            ? 'DISABLED'
            : balanceAfterCents === 0
              ? 'FULLY_REDEEMED'
              : balanceAfterCents >= card.initialAmountCents
                ? 'ACTIVE'
                : 'PARTIALLY_REDEEMED',
          version: { increment: 1 },
        },
      });
      await tx.giftCardTransaction.create({
        data: {
          giftCardId: id, type: 'ADJUSTMENT', amountCents: deltaCents,
          balanceAfterCents, note: reason,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'gift_card.adjust', entityType: 'GiftCard', entityId: id,
        before: { balanceCents: card.balanceCents },
        after: { balanceCents: balanceAfterCents, deltaCents, reason },
      });
      return updated;
    });
    return {
      id: result.id, reference: result.code, codeLast4: result.codeLast4,
      balanceCents: result.balanceCents, status: result.status,
    };
  }

  async adminDisable(id: string, reason: string, actorId: string) {
    const card = await this.prisma.giftCard.findUnique({ where: { id } });
    if (!card) throw AppError.notFound('Gift card');
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.giftCard.update({
        where: { id },
        data: { status: 'DISABLED', version: { increment: 1 } },
      });
      await writeAudit(tx, {
        actorId, action: 'gift_card.disable', entityType: 'GiftCard', entityId: id,
        before: { status: card.status, balanceCents: card.balanceCents },
        after: { status: 'DISABLED', reason },
      });
      return u;
    });
    return { id: updated.id, reference: updated.code, status: updated.status, balanceCents: updated.balanceCents };
  }

  // ------------------------------------------------------ gift-card designs
  // Round-3 finding 4: designs were seed-only. DELETE is
  // referential-safe: a design used by issued gift cards is
  // deactivated (hidden from the public catalog, reactivatable);
  // an unused design is hard-deleted so its slug can be reused.

  private designSlug(name: string, slug?: string): string {
    return (
      slug ??
      (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
        .slice(0, 80) || 'design')
    );
  }

  private assertDesignSlugFree(slug: string, taken: boolean): void {
    if (taken) {
      const message = `slug "${slug}" is already in use. Choose another slug.`;
      throw AppError.conflict(message, [{ field: 'slug', messages: [message] }]);
    }
  }

  async adminListDesigns(q: PaginationDto) {
    const [designs, total, counts] = await Promise.all([
      this.prisma.giftCardDesign.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip: q.skip, take: q.take,
      }),
      this.prisma.giftCardDesign.count(),
      this.prisma.giftCard.groupBy({
        by: ['designId'], _count: { _all: true },
        where: { designId: { not: null } },
      }),
    ]);
    const byId = new Map(counts.map((c) => [c.designId, c._count._all]));
    return paginate(
      designs.map((d) => ({ ...d, referenceCount: byId.get(d.id) ?? 0 })),
      total, q.page, q.limit,
    );
  }

  async adminDesignDetail(id: string) {
    const design = await this.prisma.giftCardDesign.findUnique({
      where: { id },
    });
    if (!design) throw AppError.notFound('Gift card design');
    const referenceCount = await this.prisma.giftCard.count({
      where: { designId: id },
    });
    return { ...design, referenceCount };
  }

  async adminCreateDesign(dto: CreateGiftCardDesignDto, actorId: string) {
    const slug = this.designSlug(dto.name, dto.slug);
    this.assertDesignSlugFree(
      slug,
      Boolean(
        await this.prisma.giftCardDesign.findUnique({ where: { slug } }),
      ),
    );
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.giftCardDesign.create({
        data: {
          slug,
          name: dto.name,
          imageUrl: dto.imageUrl ?? null,
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'gift_card_design.create',
        entityType: 'GiftCardDesign', entityId: row.id, after: row,
      });
      return row;
    });
    return { ...created, referenceCount: 0 };
  }

  async adminUpdateDesign(
    id: string, dto: UpdateGiftCardDesignDto, actorId: string,
  ) {
    const design = await this.prisma.giftCardDesign.findUnique({
      where: { id },
    });
    if (!design) throw AppError.notFound('Gift card design');
    if (dto.slug !== undefined && dto.slug !== design.slug) {
      this.assertDesignSlugFree(
        dto.slug,
        Boolean(
          await this.prisma.giftCardDesign.findUnique({
            where: { slug: dto.slug },
          }),
        ),
      );
    }
    const data = Object.fromEntries(
      Object.entries(dto).filter(([, v]) => v !== undefined),
    );
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.giftCardDesign.update({ where: { id }, data });
      await writeAudit(tx, {
        actorId, action: 'gift_card_design.update',
        entityType: 'GiftCardDesign', entityId: id,
        before: design, after: row,
      });
      return row;
    });
    const referenceCount = await this.prisma.giftCard.count({
      where: { designId: id },
    });
    return { ...updated, referenceCount };
  }

  async adminDeleteDesign(id: string, actorId: string) {
    const design = await this.prisma.giftCardDesign.findUnique({
      where: { id },
    });
    if (!design) throw AppError.notFound('Gift card design');
    return this.prisma.$transaction(async (tx) => {
      const referenceCount = await tx.giftCard.count({
        where: { designId: id },
      });
      if (referenceCount > 0) {
        const row = await tx.giftCardDesign.update({
          where: { id }, data: { isActive: false },
        });
        await writeAudit(tx, {
          actorId, action: 'gift_card_design.deactivate',
          entityType: 'GiftCardDesign', entityId: id,
          before: design, after: { ...row, referenceCount },
        });
        return { id, deleted: false, deactivated: true, isActive: false, referenceCount };
      }
      await tx.giftCardDesign.delete({ where: { id } });
      await writeAudit(tx, {
        actorId, action: 'gift_card_design.delete',
        entityType: 'GiftCardDesign', entityId: id,
        before: design, after: { deleted: true, referenceCount },
      });
      return { id, deleted: true, deactivated: false, referenceCount };
    });
  }

  async adminUpdateConfig(dto: GiftCardConfigDto, actorId: string) {
    const current = await this.context.getConfig();
    const next: GiftCardConfig = { ...current, ...dto };
    if (next.customMinCents > next.customMaxCents) {
      throw validationError('customMinCents cannot exceed customMaxCents.', 'customMinCents');
    }
    if (!next.neverExpires && !next.expiryMonths) {
      throw validationError(
        'expiryMonths is required when neverExpires is false.',
        'expiryMonths',
      );
    }
    await putSetting(this.prisma, 'giftcards.config', 'gift-cards', 'Gift card options',
      next as Record<string, unknown>, actorId, true);
    await writeAudit(this.prisma, {
      actorId, action: 'gift_card.config_update', entityType: 'SiteSetting',
      entityId: 'giftcards.config', before: current, after: next,
    });
    return next;
  }
}
