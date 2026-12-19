import { Logger } from '@nestjs/common';
import { formatCents } from '../../common/utils/money.util';
import type { GiftCard, Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { generateGiftCardSecret, hashGiftCardSecret } from '../../common/utils/security.util';
import { PrismaService } from '../../database/prisma.service';
import { JOB_TIMEOUT_MS } from '../../common/jobs/jobs.service';
import {
  EMAIL_SEND_WORST_CASE_MS, EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS,
  EmailService,
} from '../../integrations/email/email.service';
import { writeAudit } from '../audit-logs/shared.util';
import { giftCardExpiryDate, normalizeGiftCardSecret } from './gift-card-money';
import { codeRef, restaurantName } from '../../config/brand';
import {
  sanitizeSubject, sanitizeTemplateValue,
} from '../notifications/notifications.types';
import {
  giftPurchaseAggregateMatches, type PendingOrderMeta,
} from './gift-cards.shared';
import { GiftCardContext } from './gift-cards.shared';

/** Marker for deliveries that can never succeed; resend excludes it. */
export const NOT_DELIVERABLE_ERROR =
  'not-deliverable: card disabled, expired, or has no balance';

export const GIFT_CARD_TX_TIMEOUT_MS = 20_000;
export const GIFT_CARD_TX_MAX_WAIT_MS = 10_000;
export const GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS = 60_000;
/** Config read, per-card delivery-row reads/writes, deferral marks. */
const GIFT_CARD_HANDLER_DB_MARGIN_MS = 30_000;
export const GIFT_CARD_PAID_HANDLER_TIMEOUT_MS =
  GIFT_CARD_TX_MAX_WAIT_MS
  + GIFT_CARD_TX_TIMEOUT_MS
  + GIFT_CARD_HANDLER_INLINE_DELIVERY_BUDGET_MS
  + EMAIL_SINGLE_ATTEMPT_WORST_CASE_MS
  + GIFT_CARD_HANDLER_DB_MARGIN_MS;
export const GIFT_CARD_REFUNDED_HANDLER_TIMEOUT_MS =
  GIFT_CARD_TX_MAX_WAIT_MS
  + GIFT_CARD_TX_TIMEOUT_MS
  + GIFT_CARD_HANDLER_DB_MARGIN_MS;

/** Selection query, per-row claim tx/reads/writes, deferral log. */
export const GIFT_CARD_JOB_DB_MARGIN_MS = 30_000;
export const GIFT_CARD_JOB_SEND_BUDGET_MS =
  JOB_TIMEOUT_MS
  - EMAIL_SEND_WORST_CASE_MS
  - GIFT_CARD_JOB_DB_MARGIN_MS;

export const GIFT_CARD_ADMIN_DELIVERY_BUDGET_MS = 10_000;

/** Marker for inline-budget deferrals; resend picks these up next tick. */
export const DEFERRED_GIFT_DELIVERY_ERROR_PREFIX = 'deferred:';
export const DEFERRED_GIFT_DELIVERY_ERROR =
  'deferred: inline delivery budget exceeded; resend job will deliver';
export function isDeferredGiftDelivery(error: string | null): boolean {
  return error?.startsWith(DEFERRED_GIFT_DELIVERY_ERROR_PREFIX) ?? false;
}

export const MAX_GIFT_DELIVERY_RESENDS = 20;
export function parseGiftResendAttempts(error: string | null): number {
  const match = error?.match(/^resend-attempts:(\d+):/);
  return match ? Number(match[1]) : 0;
}
export function giftResendBackoffMs(attempts: number): number {
  return Math.min(15 * 2 ** Math.max(0, attempts), 12 * 60) * 60_000;
}

export function isTerminallyUndeliverable(
  card: { status: string; balanceCents: number; expiresAt: Date | null } | null,
  now: Date,
): boolean {
  return (
    !card ||
    card.status === 'DISABLED' ||
    card.balanceCents <= 0 ||
    (card.expiresAt !== null && card.expiresAt <= now)
  );
}

/** Gift-card issuance + delivery commands (see GiftCardsService facade). */
export class GiftCardsIssueCommands {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly logger: Logger,
    private readonly context: GiftCardContext,
  ) {}

  async issueFromPaidPayment(
    paymentId: string,
    opts: {
      inlineDeliveryBudgetMs?: number;
      emailMaxAttempts?: number;
      nowAt?: () => Date;
      aggregateId?: string;
    } = {},
  ): Promise<{ giftCardCodes: string[] }> {
    const config = await this.context.getConfig();
    const issued = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`gift-purchase:${paymentId}`}))`;
        const payment = await tx.payment.findUnique({
          where: { id: paymentId },
          include: { refunds: { where: { status: 'SUCCEEDED' } } },
        });
        if (!payment || payment.purpose !== 'GIFT_CARD_PURCHASE') {
          throw AppError.notFound('Gift card payment');
        }
        const meta = (payment.providerMeta ?? {}) as unknown as PendingOrderMeta & {
          issuedGiftCardIds?: string[];
        };
        if (
          opts.aggregateId
          && !giftPurchaseAggregateMatches(
            opts.aggregateId, payment, meta.issuedGiftCardIds,
          )
        ) {
          throw AppError.conflict(
            'Gift card payment does not match the event aggregate; refusing to issue.',
          );
        }
        if (meta.issuedGiftCardIds?.length) {
          const existing = await tx.giftCard.findMany({
            where: { id: { in: meta.issuedGiftCardIds } },
          });
          return existing.map((card) => ({ card, secret: null as string | null }));
        }
        if (payment.status !== 'PAID') {
          throw AppError.conflict('Gift card payment is not PAID; refusing to issue.');
        }
        const totalRefundedCents = payment.refunds.reduce(
          (sum, r) => sum + r.amountCents, 0,
        );
        if (totalRefundedCents > 0) {
          throw AppError.conflict(
            'Gift card payment has been refunded; refusing to issue.',
          );
        }
        const quantity = meta.quantity ?? 1;
        if (
          !Number.isInteger(meta.amountCents) || meta.amountCents < 1 ||
          !Number.isInteger(quantity) || quantity < 1 || quantity > 20 ||
          meta.amountCents * quantity !== payment.amountCents
        ) {
          throw AppError.conflict(
            'Gift card order details do not match the paid amount; refusing to issue.',
          );
        }
        const scheduled = meta.deliveryMethod === 'EMAIL_SCHEDULED' && meta.scheduledAt
          ? new Date(meta.scheduledAt)
          : null;
        const decisionNow = opts.nowAt?.() ?? new Date();
        const deliverNow = !scheduled || scheduled <= decisionNow;
        const results: Array<{ card: GiftCard; secret: string | null }> = [];
        for (let i = 0; i < quantity; i++) {
          // Secret generated at delivery time for scheduled cards, so
          // no plain code is stored while waiting and the card is not
          // spendable until delivered (codeHash stays null).
          const secret = deliverNow ? generateGiftCardSecret() : null;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('code:gift'))`;
          const codeRows = await tx.$queryRaw<Array<{ next: number }>>`
            SELECT COALESCE(MAX(NULLIF(regexp_replace(code, '\\D', '', 'g'), '')::int), 999) + 1 AS next
            FROM "GiftCard" WHERE code LIKE ${`${codeRef('GIFT')}-%`}`;
          const code = `${codeRef('GIFT')}-${String(codeRows[0]?.next ?? 1000).padStart(4, '0')}`;
          const created = await tx.giftCard.create({
            data: {
              code,
              codeHash: secret ? hashGiftCardSecret(normalizeGiftCardSecret(secret), this.context.hmacKey()) : null,
              codeLast4: secret ? secret.slice(-4) : null,
              designId: meta.designId ?? null,
              initialAmountCents: meta.amountCents,
              balanceCents: meta.amountCents,
              status: 'ACTIVE',
              recipientName: meta.recipientName ?? null,
              recipientEmail: meta.recipientEmail ?? null,
              senderName: meta.senderName,
              message: meta.message ?? null,
              occasion: meta.occasion ?? null,
              deliveryMethod: (meta.deliveryMethod ?? 'EMAIL_NOW') as GiftCard['deliveryMethod'],
              scheduledAt: scheduled,
              buyerEmail: meta.buyerEmail,
              buyerUserId: meta.buyerUserId ?? null,
              // Expiry clock starts at delivery, so a card scheduled
              // months ahead still gets its full validity window
              // (and can never expire before it is delivered).
              expiresAt: config.neverExpires
                ? null
                : giftCardExpiryDate(
                    scheduled && scheduled > decisionNow
                      ? scheduled
                      : decisionNow,
                    config.expiryMonths ?? 60,
                  ),
            },
          });
          await tx.giftCardTransaction.create({
            data: {
              giftCardId: created.id, type: 'ISSUE',
              amountCents: meta.amountCents, balanceAfterCents: meta.amountCents,
              note: `Issued on paid gift-card order ${payment.id}`,
            },
          });
          await tx.giftCardDelivery.create({
            data: {
              giftCardId: created.id,
              method: created.deliveryMethod,
              status: deliverNow ? 'PENDING' : 'SCHEDULED',
              recipientName: meta.recipientName ?? null,
              recipientEmail:
                meta.deliveryMethod === 'PRINT_AT_HOME' ? meta.buyerEmail : (meta.recipientEmail ?? null),
              scheduledAt: scheduled,
            },
          });
          results.push({ card: created, secret });
        }
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            giftCardId: results[0]?.card.id ?? null,
            providerMeta: {
              ...meta,
              issuedGiftCardIds: results.map((r) => r.card.id),
            } as unknown as Prisma.InputJsonValue,
          },
        });
        return results;
      },
      {
        timeout: GIFT_CARD_TX_TIMEOUT_MS,
        maxWait: GIFT_CARD_TX_MAX_WAIT_MS,
      },
    );
    const deliveryStartedAt = Date.now();
    for (const { card, secret } of issued) {
      if (!secret) continue;
      if (
        opts.inlineDeliveryBudgetMs !== undefined
        && Date.now() - deliveryStartedAt >= opts.inlineDeliveryBudgetMs
      ) {
        // Round 42B: past the inline budget — hand this card to
        // the resend job (next tick, fresh secret) instead of
        // letting the drainer abandon the handler mid-loop.
        await this.deferDelivery(card);
        continue;
      }
      try {
        await this.deliverCard(card, secret, {
          maxAttempts: opts.emailMaxAttempts,
        });
      } catch (err) {
        // Card is issued and recorded; delivery failure is retried by
        // the resend job with a regenerated secret, not by re-issuing.
        this.logger.error(
          `Gift card ${card.code} delivery failed, resend queued: ${String(err)}`,
        );
      }
    }
    return { giftCardCodes: issued.map((i) => i.card.code) };
  }

  /**
   * Round 42B: mark a card's pending delivery deferred so the
   * resend job delivers it (fresh secret) on its next tick. If
   * the mark itself fails, the row stays PENDING and the resend
   * job's stale-PENDING window still recovers it after 15m.
   */
  private async deferDelivery(card: GiftCard): Promise<void> {
    try {
      const marked = await this.prisma.giftCardDelivery.updateMany({
        where: { giftCardId: card.id, status: 'PENDING' },
        data: { status: 'FAILED', error: DEFERRED_GIFT_DELIVERY_ERROR },
      });
      this.logger.warn(
        `Gift card ${card.code} delivery deferred to resend job ` +
          `(inline budget exceeded, marked=${marked.count}).`,
      );
    } catch (err) {
      this.logger.error(
        `Gift card ${card.code} delivery deferral failed, ` +
          `stale-PENDING resend will recover it: ${String(err)}`,
      );
    }
  }

  /** Email the full secret exactly once (delivery), update delivery record. */
  async deliverCard(
    card: GiftCard,
    secret: string,
    opts: { maxAttempts?: number } = {},
  ): Promise<void> {
    const delivery = await this.prisma.giftCardDelivery.findFirst({
      where: { giftCardId: card.id, status: { in: ['PENDING', 'SCHEDULED'] } },
      orderBy: { createdAt: 'asc' },
    });
    const to = delivery?.recipientEmail ?? card.recipientEmail ?? card.buyerEmail;
    if (!to) {
      // Round 15: silently returning left the delivery PENDING
      // forever (no job picks PENDING up) while callers counted it
      // delivered. Mark FAILED (visible, resend-bounded) and throw.
      if (delivery) {
        await this.prisma.giftCardDelivery.update({
          where: { id: delivery.id },
          data: { status: 'FAILED', error: 'No recipient email for delivery' },
        });
      }
      throw new Error(`Gift card ${card.code} delivery has no recipient email`);
    }
    // Round 19B: recipientName/senderName/message are buyer-
    // controlled and were interpolated verbatim — a name with
    // newlines injected extra paragraphs/links into mail from the
    // restaurant's own sender to the recipient (round-17B
    // greetingName hole). Names collapse like greetingName; the
    // message is intentional free text, so it keeps line breaks
    // but loses control/bidi chars, blank-line floods, and is
    // capped at composition (purchase caps at 500, corporate at
    // 2000; rows from any path stay bounded). Subject is fixed
    // text + brand, sanitized single-line regardless.
    const recipientName = card.recipientName
      ? sanitizeTemplateValue(card.recipientName) || 'there'
      : 'there';
    const senderName = card.senderName
      ? sanitizeTemplateValue(card.senderName) || 'Someone'
      : 'Someone';
    const message = card.message
      ? card.message
          .replace(/\r\n?/g, '\n')
          // eslint-disable-next-line no-control-regex -- intentional control-char stripping (keep \n)
          .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
          .slice(0, 2000)
      : '';
    try {
      const result = await this.email.send({
        to,
        subject: sanitizeSubject(
          `You received a gift card from ${restaurantName()}`,
        ),
        text: [
          `Hi ${recipientName},`,
          `${senderName} sent you a gift card from ${restaurantName()}.`,
          message ? `"${message}"` : '',
          `Amount: ${formatCents(card.initialAmountCents)}`,
          `Reference: ${card.code}`,
          `Redemption code (keep this private): ${secret}`,
          card.expiresAt ? `Expires: ${card.expiresAt.toISOString()}` : 'It never expires.',
          'Partial redemption is fine — the remaining balance stays on the card.',
        ].filter(Boolean).join('\n'),
      }, opts.maxAttempts !== undefined
        ? { maxAttempts: opts.maxAttempts }
        : undefined);
      if (delivery) {
        await this.prisma.giftCardDelivery.update({
          where: { id: delivery.id },
          data: {
            status: card.deliveryMethod === 'PRINT_AT_HOME' ? 'PRINTED' : 'SENT',
            sentAt: new Date(),
            providerRef: result.providerRef ?? (result.stubbed ? 'stub-log' : null),
          },
        });
      }
    } catch (err) {
      if (delivery) {
        await this.prisma.giftCardDelivery.update({
          where: { id: delivery.id },
          data: { status: 'FAILED', error: err instanceof Error ? err.message : String(err) },
        });
      }
      throw err;
    }
  }

  /**
   * Job hook: deliver scheduled cards whose time has come.
   * Round 43C: time-boxed to the stage cap (see
   * GIFT_CARD_JOB_SEND_BUDGET_MS); rows past the budget stay
   * SCHEDULED and oldest-first ordering picks them up next tick.
   */
  async deliverDue(now = new Date()): Promise<{ delivered: number }> {
    const startedAtMs = Date.now();
    // Round 52C: `now` may be the DB-anchored tick snapshot; per-row
    // decisions read it advanced by elapsed instance time (flush
    // nowAt pattern), never the raw instance clock — the nested
    // scheduled/expiry checks in deliverWithFreshSecret previously
    // re-read new Date(), so a skewed instance refused cards the
    // anchored selection had just deemed due (or emailed cards
    // already expired on the DB clock). Selection stays on the
    // snapshot: rows becoming due mid-run wait for the next tick.
    const nowAt = (): Date =>
      new Date(now.getTime() + (Date.now() - startedAtMs));
    const due = await this.prisma.giftCardDelivery.findMany({
      where: { status: 'SCHEDULED', scheduledAt: { lte: now } },
      include: { giftCard: true },
      // Round-10: oldest first — unordered take:100 could starve the
      // same deliveries on every run once >100 are due.
      orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'asc' }],
      take: 100,
    });
    let delivered = 0;
    for (const [index, delivery] of due.entries()) {
      if (Date.now() - startedAtMs >= GIFT_CARD_JOB_SEND_BUDGET_MS) {
        // Round 43C: budget spent — leave the rest SCHEDULED for
        // the next tick instead of outliving the stage cap.
        this.logger.warn(
          `Scheduled gift delivery budget reached; deferring ` +
            `${due.length - index} due deliver` +
            `${due.length - index === 1 ? 'y' : 'ies'} to the next tick.`,
        );
        break;
      }
      try {
        if (
          await this.deliverWithFreshSecret(delivery.giftCard.id, {
            now: nowAt(),
          })
        ) {
          delivered++;
        } else if (isTerminallyUndeliverable(delivery.giftCard, nowAt())) {
          // Round 15: an expired/disabled/empty card stayed SCHEDULED
          // forever and, oldest-first, 100 such poison rows starved
          // every later scheduled delivery. Terminal FAILED with a
          // marker the resend job excludes.
          await this.prisma.giftCardDelivery.updateMany({
            where: { id: delivery.id, status: 'SCHEDULED' },
            data: { status: 'FAILED', error: NOT_DELIVERABLE_ERROR },
          });
        } else {
          // Round 37C: not terminal but not delivered (e.g. card
          // scheduledAt ahead of the delivery row, or a delivery
          // already in flight) — was silent, so a stuck SCHEDULED
          // row had no trace. It stays SCHEDULED for the next tick.
          this.logger.warn(
            `Scheduled gift delivery ${delivery.id} not delivered ` +
              'this tick (in flight or card not yet due); will retry.',
          );
        }
      } catch (err) {
        this.logger.error(`Scheduled gift delivery ${delivery.id} failed: ${String(err)}`);
      }
    }
    return { delivered };
  }

  /**
   * (Re)deliver a card with a freshly generated secret: the old secret
   * (if any) is invalidated, so a failed/lost email can be resent
   * safely. Returns false when the card must not be delivered.
   */
  async deliverWithFreshSecret(
    giftCardId: string,
    opts: { maxAttempts?: number; now?: Date } = {},
  ): Promise<boolean> {
    // Round 52C: scheduled/expiry are business instants decided on
    // the caller's clock — the jobs pass their advancing anchored
    // now so the check matches the anchored selection; request-path
    // callers (admin resend) keep the instance-clock default.
    const decisionNow = opts.now ?? new Date();
    const prepared = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "GiftCard" WHERE id = ${giftCardId} FOR UPDATE`;
      const card = await tx.giftCard.findUnique({ where: { id: giftCardId } });
      if (!card || card.status === 'DISABLED' || card.balanceCents <= 0) return null;
      if (card.scheduledAt && card.scheduledAt > decisionNow) return null;
      // Round-10: never email a fresh secret for an expired card
      // (scheduled delivery landing after expiry, or admin resend of
      // a lapsed card) — the recipient gets an unspendable code.
      if (card.expiresAt && card.expiresAt <= decisionNow) return null;
      let delivery = await tx.giftCardDelivery.findFirst({
        where: { giftCardId: card.id, status: { in: ['PENDING', 'SCHEDULED', 'FAILED'] } },
        orderBy: { createdAt: 'asc' },
      });
      // Round 37C claim lease: a fresh PENDING delivery is already
      // being emailed (initial issuance, scheduled job, resend job
      // or admin resend). Rotating the secret here sent a second
      // email and invalidated the first one's code. The card row
      // lock serialises preparers, so the loser sees the winner's
      // fresh PENDING stamp. Stale PENDING (>15m, crashed sender)
      // is reclaimable — the resend job's window.
      // Clock (round 52C audit, deliberate): updatedAt is stamped by
      // the writer instance (Prisma @updatedAt), so the lease age is
      // read on the instance clock, NOT decisionNow — comparing an
      // anchored now against it could declare a fresh claim stale
      // by the skew and rotate a secret mid-send. The anchored
      // resend selection may surface the row early; this guard is
      // what refuses the steal.
      if (
        delivery?.status === 'PENDING'
        && delivery.updatedAt instanceof Date
        && Date.now() - delivery.updatedAt.getTime() < 15 * 60_000
      ) {
        return null;
      }
      const secret = generateGiftCardSecret();
      const updated = await tx.giftCard.update({
        where: { id: card.id },
        data: {
          codeHash: hashGiftCardSecret(normalizeGiftCardSecret(secret), this.context.hmacKey()),
          codeLast4: secret.slice(-4),
          version: { increment: 1 },
        },
      });
      if (!delivery) {
        delivery = await tx.giftCardDelivery.create({
          data: {
            giftCardId: card.id,
            method: card.deliveryMethod,
            status: 'PENDING',
            recipientName: card.recipientName,
            recipientEmail: card.recipientEmail ?? card.buyerEmail,
          },
        });
      } else {
        await tx.giftCardDelivery.update({
          where: { id: delivery.id },
          data: { status: 'PENDING', error: null },
        });
      }
      return { card: updated, secret };
    });
    if (!prepared) return false;
    // Round 43C: jobs pass no cap (full 3-attempt budget, they
    // are the durable retry); the synchronous admin resend
    // passes maxAttempts: 1 (see GIFT_CARD_ADMIN_DELIVERY_BUDGET_MS).
    await this.deliverCard(prepared.card, prepared.secret, {
      maxAttempts: opts.maxAttempts,
    });
    return true;
  }

  /** Admin resend after a delivery failure (secret regenerated). */
  async adminResendDelivery(id: string, actorId: string) {
    const card = await this.prisma.giftCard.findUnique({ where: { id } });
    if (!card) throw AppError.notFound('Gift card');
    if (card.status === 'DISABLED') {
      throw AppError.conflict('This gift card is disabled and cannot be delivered.');
    }
    // Round 43C: single attempt — the full budget's ~121s worst
    // case outlives the default 60s request timeout; a transient
    // failure marks the row FAILED for the resend job (and the
    // admin can retry immediately with a fresh secret).
    const sent = await this.deliverWithFreshSecret(id, { maxAttempts: 1 });
    await writeAudit(this.prisma, {
      actorId, action: 'gift_card.resend_delivery', entityType: 'GiftCard',
      entityId: id, after: { code: card.code, sent },
    });
    return { id, reference: card.code, sent };
  }

  /**
   * Job hook: retry failed deliveries with regenerated secrets.
   * Round 37C: the window is keyed to the last attempt
   * (updatedAt), not createdAt — a card scheduled months ahead
   * whose delivery failed on the day was excluded forever because
   * its delivery row was created at purchase. Attempts are capped
   * with exponential backoff (marker in `error`); previously a
   * permanently bad address was retried every 15 minutes for the
   * whole 7-day window (~672 sends).
   *
   * Round 42C missed-window audit: the old lower bound
   * (updatedAt >= now - 7d) silently dropped any delivery whose
   * last attempt was over 7 days ago — i.e. exactly the rows left
   * behind by an outage longer than a week: the paid card stayed
   * FAILED forever, recipient never emailed, nothing logged, only
   * a manual admin resend could recover it. The age bound bought
   * nothing the other bounds do not already provide: the attempt
   * cap (MAX_GIFT_DELIVERY_RESENDS, then a terminal marker),
   * exponential backoff, the not-deliverable exclusion, and the
   * card-state checks in deliverWithFreshSecret (disabled / empty
   * / expired cards are never emailed) are the real limits, and
   * each failed attempt bumps updatedAt so a live retry chain was
   * never age-excluded anyway. So there is deliberately NO lower
   * age bound: this job is state-based and self-healing — downtime
   * delays a resend, it cannot lose one. Sending late is better
   * than never for a still-valid paid card; the secret rotation in
   * deliverWithFreshSecret keeps a late resend safe. Note the
   * one-off consequence: the first runs after this change also
   * pick up deliveries that failed long ago and aged out under the
   * old bound (oldest first, take:50 per tick, then backoff/cap).
   */
  async resendFailedDeliveries(now = new Date()): Promise<{ resent: number }> {
    const startedAtMs = Date.now();
    // Round 52C: advancing anchored now for per-row decisions, as
    // in deliverDue; selection/backoff floor stay on the snapshot.
    // (updatedAt is writer-instance-stamped, so the floor/backoff
    // comparisons shift by at most the instance/DB skew — bounded,
    // and the PENDING lease guard in deliverWithFreshSecret is
    // read on the instance clock precisely to refuse early steals.)
    const nowAt = (): Date =>
      new Date(now.getTime() + (Date.now() - startedAtMs));
    const failed = await this.prisma.giftCardDelivery.findMany({
      where: {
        // Round 15: stale PENDING too — a crash between preparing a
        // fresh secret and sending left PENDING rows no job retried.
        // Terminally-undeliverable rows are excluded (null-safe OR).
        status: { in: ['FAILED', 'PENDING'] },
        OR: [
          { error: null },
          { error: { not: { startsWith: 'not-deliverable:' } } },
        ],
        // Round 42C: no lower age bound (see above) — only the
        // 15-minute floor since the last attempt. Round 42B:
        // deferred rows (inline-budget overflow, never attempted)
        // are exempt from that floor and eligible next tick.
        AND: [
          {
            OR: [
              {
                updatedAt: {
                  lte: new Date(now.getTime() - 15 * 60_000),
                },
              },
              {
                error: {
                  startsWith: DEFERRED_GIFT_DELIVERY_ERROR_PREFIX,
                },
              },
            ],
          },
        ],
      },
      select: {
        id: true, giftCardId: true, giftCard: true,
        error: true, updatedAt: true,
      },
      orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
      take: 50,
    });
    let resent = 0;
    for (const [index, delivery] of failed.entries()) {
      if (Date.now() - startedAtMs >= GIFT_CARD_JOB_SEND_BUDGET_MS) {
        // Round 43C: budget spent — leave the rest untouched
        // (status, error marker, updatedAt all preserved, so
        // eligibility and attempt counts survive to next tick)
        // instead of outliving the stage cap.
        this.logger.warn(
          `Gift delivery resend budget reached; deferring ` +
            `${failed.length - index} deliver` +
            `${failed.length - index === 1 ? 'y' : 'ies'} to the next tick.`,
        );
        break;
      }
      const attempts = parseGiftResendAttempts(delivery.error);
      if (attempts >= MAX_GIFT_DELIVERY_RESENDS) {
        await this.prisma.giftCardDelivery.updateMany({
          where: { id: delivery.id, status: { in: ['FAILED', 'PENDING'] } },
          data: {
            status: 'FAILED',
            error: 'not-deliverable: delivery retry limit reached',
          },
        });
        continue;
      }
      // Backoff beyond the 15-minute floor encoded in the query.
      // Round 42B: deferred rows never attempted a send, so no
      // backoff; a failed resend overwrites the marker with
      // resend-attempts:N and normal backoff applies from there.
      if (
        !isDeferredGiftDelivery(delivery.error)
        && delivery.updatedAt instanceof Date
        && now.getTime() - delivery.updatedAt.getTime()
          < giftResendBackoffMs(attempts)
      ) {
        continue;
      }
      try {
        if (
          await this.deliverWithFreshSecret(delivery.giftCardId, {
            now: nowAt(),
          })
        ) {
          resent++;
        } else if (isTerminallyUndeliverable(delivery.giftCard, nowAt())) {
          // Stop re-selecting it every tick (it also never bumped
          // updatedAt, so it could starve the take:50 window).
          await this.prisma.giftCardDelivery.updateMany({
            where: { id: delivery.id, status: { in: ['FAILED', 'PENDING'] } },
            data: { status: 'FAILED', error: NOT_DELIVERABLE_ERROR },
          });
        }
      } catch (err) {
        this.logger.error(`Gift delivery resend failed: ${String(err)}`);
        // Record the attempt so backoff/cap survive restarts.
        // deliverCard already marked the row FAILED with the raw
        // provider error; prefix the attempt marker onto it.
        await this.prisma.giftCardDelivery.updateMany({
          where: { id: delivery.id, status: { in: ['FAILED', 'PENDING'] } },
          data: {
            status: 'FAILED',
            error: `resend-attempts:${attempts + 1}:${
              err instanceof Error ? err.message : String(err)
            }`.slice(0, 500),
          },
        }).catch(() => undefined);
      }
    }
    return { resent };
  }

  /**
   * Round 18: atomic admin issuance. The whole batch (cards, ISSUE
   * ledger rows, delivery rows) commits in ONE transaction — a
   * mid-batch failure issues nothing, so a retry cannot duplicate the
   * cards that happened to land first (the previous card-by-card loop
   * with interleaved delivery did exactly that). Delivery email runs
   * after commit, best-effort (deliverBestEffort); the resend job owns
   * failures. `withinTx` lets the caller write its audit row and
   * complete its idempotency record in the same transaction, so
   * "cards exist" and "batch recorded" can never diverge.
   * Code allocation uses the same advisory lock + MAX suffix as
   * paid-order issuance (count-based allocation collided after
   * deletions and could not run inside a batch transaction).
   */
  async issueCardsBatch(
    items: Array<{
      amountCents: number;
      designId?: string;
      recipientName?: string;
      recipientEmail?: string;
      senderName?: string;
      message?: string;
      buyerEmail?: string;
      isCorporate?: boolean;
      note: string;
      delivery?: { recipientName?: string | null; recipientEmail: string };
    }>,
    withinTx?: (
      tx: Prisma.TransactionClient,
      issued: Array<{ card: GiftCard; secret: string }>,
    ) => Promise<void>,
  ): Promise<Array<{ card: GiftCard; secret: string; deliveryRequested: boolean }>> {
    const config = await this.context.getConfig();
    const secrets = items.map(() => generateGiftCardSecret());
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('code:gift'))`;
        const codeRows = await tx.$queryRaw<Array<{ next: number }>>`
          SELECT COALESCE(MAX(NULLIF(regexp_replace(code, '\\D', '', 'g'), '')::int), 999) + 1 AS next
          FROM "GiftCard" WHERE code LIKE ${`${codeRef('GIFT')}-%`}`;
        let next = codeRows[0]?.next ?? 1000;
        const issued: Array<{ card: GiftCard; secret: string; deliveryRequested: boolean }> = [];
        for (const [index, params] of items.entries()) {
          const secret = secrets[index]!;
          const code = `${codeRef('GIFT')}-${String(next++).padStart(4, '0')}`;
          const created = await tx.giftCard.create({
            data: {
              code,
              codeHash: hashGiftCardSecret(normalizeGiftCardSecret(secret), this.context.hmacKey()),
              codeLast4: secret.slice(-4),
              designId: params.designId ?? null,
              initialAmountCents: params.amountCents,
              balanceCents: params.amountCents,
              recipientName: params.recipientName ?? null,
              recipientEmail: params.recipientEmail ?? null,
              senderName: params.senderName ?? null,
              message: params.message ?? null,
              buyerEmail: params.buyerEmail ?? null,
              isCorporate: params.isCorporate ?? false,
              expiresAt: config.neverExpires
                ? null
                : giftCardExpiryDate(new Date(), config.expiryMonths ?? 60),
            },
          });
          await tx.giftCardTransaction.create({
            data: {
              giftCardId: created.id, type: 'ISSUE',
              amountCents: params.amountCents, balanceAfterCents: params.amountCents,
              note: params.note,
            },
          });
          if (params.delivery) {
            await tx.giftCardDelivery.create({
              data: {
                giftCardId: created.id, method: 'EMAIL_NOW', status: 'PENDING',
                recipientName: params.delivery.recipientName ?? null,
                recipientEmail: params.delivery.recipientEmail,
              },
            });
          }
          issued.push({
            card: created, secret,
            deliveryRequested: Boolean(params.delivery),
          });
        }
        if (withinTx) await withinTx(tx, issued);
        return issued;
      },
      // Corporate batches run to 500 cards; the default 5s interactive
      // transaction timeout would fail legitimate max-size batches.
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  async issueCard(params: {
    amountCents: number;
    designId?: string;
    recipientName?: string;
    recipientEmail?: string;
    senderName?: string;
    message?: string;
    buyerEmail?: string;
    isCorporate?: boolean;
    note: string;
  }): Promise<{ card: GiftCard; secret: string }> {
    const [issued] = await this.issueCardsBatch([params]);
    return { card: issued!.card, secret: issued!.secret };
  }

  /**
   * Post-commit delivery that never fails the issuance: the card and
   * its PENDING delivery row already exist, deliverCard marks the row
   * FAILED on error, and the resend job retries with a fresh secret.
   */
  async deliverBestEffort(
    card: GiftCard,
    secret: string,
    opts: { maxAttempts?: number } = {},
  ): Promise<boolean> {
    try {
      await this.deliverCard(card, secret, {
        maxAttempts: opts.maxAttempts,
      });
      return true;
    } catch (err) {
      this.logger.error(
        `Gift card ${card.code} delivery failed, resend queued: ${String(err)}`,
      );
      return false;
    }
  }

  /**
   * Round 43C: batch version of deferDelivery for the corporate
   * admin loop — one updateMany for every card past the inline
   * budget instead of a sequential mark per card (up to 500).
   * Same contract: marked rows are floor-exempt for the resend
   * job's next tick; if the mark itself fails, the rows stay
   * PENDING and stale-PENDING resend recovers them after 15m.
   * The secret generated at issuance was never emailed for
   * these cards, so the resend job's rotation is safe.
   */
  async deferDeliveries(cards: GiftCard[]): Promise<void> {
    if (cards.length === 0) return;
    try {
      const marked = await this.prisma.giftCardDelivery.updateMany({
        where: {
          giftCardId: { in: cards.map((card) => card.id) },
          status: 'PENDING',
        },
        data: { status: 'FAILED', error: DEFERRED_GIFT_DELIVERY_ERROR },
      });
      this.logger.warn(
        `Deferred ${cards.length} gift card deliver` +
          `${cards.length === 1 ? 'y' : 'ies'} to resend job ` +
          `(admin inline budget exceeded, marked=${marked.count}).`,
      );
    } catch (err) {
      this.logger.error(
        `Gift card delivery deferral failed for ${cards.length} ` +
          `card(s), stale-PENDING resend will recover them: ${String(err)}`,
      );
    }
  }
}
