/**
 * Reservations admin service — staff actions on bookings: notes, changes,
 * confirm/seat/complete/cancel/no-show and expiring old holds.
 */
import { HttpStatus, Logger } from '@nestjs/common';
import type { Prisma, ReservationStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { formatCents } from '../../common/utils/money.util';
import {
  RESERVATION_TRANSITIONS,
  assertTransition,
  assertVersion,
} from '../../common/utils/state-machine.util';
import { isPlausiblePhone } from './reservation-engine';
import { HTTP_INLINE_REFUND_BUDGET_MS } from '../payments/payments-shared';
import { writeAudit } from '../audit-logs/shared.util';
import {
  reservationNotificationPayload,
  serializeReservation,
  serializeReservationNote,
} from './reservation-presenter';
import type { ReservationContextService } from './reservation-context.service';
import {
  DEPOSIT_REFUND_INLINE_BUDGET_MS,
  type ReservationDepositService,
} from './reservation-deposit.service';
import type { ReservationsCommandsService } from './reservations-commands.service';
import {
  HOLD_MINUTES,
  type DepositRefundPayload,
} from './reservations.types';
import type {
  CreateReservationNoteDto,
  ReservationStatusDto,
  UpdateReservationDto,
} from './reservations.dto';

/**
 * Admin/lifecycle writes: internal staff notes, guest-detail update,
 * status transitions and unpaid-hold expiry. Internal collaborator
 * of ReservationsService; CANCELLED transitions delegate to the
 * shared cancel path in ReservationsCommandsService. Row locks, CAS
 * guards and outbox refund enqueueing are preserved exactly.
 */
export class ReservationsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly context: ReservationContextService,
    private readonly deposit: ReservationDepositService,
    private readonly commands: ReservationsCommandsService,
    private readonly logger: Logger,
  ) {}

  // ------------------------------------------------------- admin notes
  // ReservationNote rows are internal-only staff annotations. They are
  // reachable exclusively through these admin methods (permission-
  // gated in the controller); no public/guest/account serializer
  // includes them. Note bodies are never copied into the audit log,
  // so deleting a note actually removes its content.

  async addNote(
    reservationId: string,
    dto: CreateReservationNoteDto,
    actorId?: string,
  ) {
    const body = dto.body?.trim() ?? '';
    if (!body) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'body must not be empty.',
        HttpStatus.BAD_REQUEST,
        { field: 'body' },
      );
    }
    const note = await this.prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.findUnique({
        where: { id: reservationId },
        select: { id: true },
      });
      if (!reservation) throw AppError.notFound('Reservation');
      const created = await tx.reservationNote.create({
        data: {
          reservationId,
          authorId: actorId ?? null,
          body,
          // Internal-only, always: never client-controlled.
          isInternal: true,
        },
      });
      await writeAudit(tx, {
        actorId,
        action: 'reservation.note.create',
        entityType: 'Reservation',
        entityId: reservationId,
        after: { noteId: created.id, isInternal: true },
      });
      return created;
    });
    return serializeReservationNote(note);
  }

  async deleteNote(reservationId: string, noteId: string, actorId?: string) {
    await this.prisma.$transaction(async (tx) => {
      // Scoped by reservation: a note id from another reservation is
      // indistinguishable from a missing note (404, no oracle).
      const note = await tx.reservationNote.findFirst({
        where: { id: noteId, reservationId },
        select: { id: true, authorId: true },
      });
      if (!note) throw AppError.notFound('Reservation note');
      const deleted = await tx.reservationNote.deleteMany({
        where: { id: noteId, reservationId },
      });
      if (deleted.count !== 1) throw AppError.notFound('Reservation note');
      await writeAudit(tx, {
        actorId,
        action: 'reservation.note.delete',
        entityType: 'Reservation',
        entityId: reservationId,
        before: { noteId: note.id, authorId: note.authorId },
      });
    });
    return { deleted: true, id: noteId };
  }

  async update(id: string, dto: UpdateReservationDto, actorId?: string) {
    if (dto.guestPhone && !isPlausiblePhone(dto.guestPhone)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'guestPhone must contain 10 to 15 digits.',
        HttpStatus.BAD_REQUEST,
        { field: 'guestPhone' },
      );
    }
    const { updated, ctx } = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockReservationRow(tx, id))) throw AppError.notFound('Reservation');
      const r = await tx.reservation.findUnique({ where: { id } });
      if (!r) throw AppError.notFound('Reservation');
      assertVersion('Reservation', r.version, dto.version);
      const claimed = await tx.reservation.updateMany({
        where: { id, version: r.version },
        data: {
          guestName: dto.guestName?.trim(),
          guestPhone: dto.guestPhone?.trim(),
          guestEmail: dto.guestEmail?.trim(),
          occasion: dto.occasion,
          allergyNote: dto.allergyNote,
          guestNote: dto.guestNote,
          version: { increment: 1 },
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('This reservation changed just now. Please reload and try again.');
      }
      const row = await tx.reservation.findUniqueOrThrow({
        where: { id },
        include: { area: true, reservationTables: { include: { table: true } } },
      });
      if (actorId) {
        await writeAudit(tx, {
          actorId, action: 'reservation.update',
          entityType: 'Reservation', entityId: id,
          before: {
            guestName: r.guestName, guestPhone: r.guestPhone,
            guestEmail: r.guestEmail, occasion: r.occasion,
          },
          after: {
            guestName: row.guestName, guestPhone: row.guestPhone,
            guestEmail: row.guestEmail, occasion: row.occasion,
          },
        });
      }
      return { updated: row, ctx: await this.context.contextForReservation(tx, row) };
    });
    return serializeReservation(updated, ctx);
  }

  async changeStatus(id: string, dto: ReservationStatusDto, actorId?: string) {
    const to = dto.status as ReservationStatus;
    if (to === 'CANCELLED') {
      return this.commands.cancelReservation(id, {
        reason: dto.reason ?? 'Cancelled by restaurant',
        waiveForfeit: dto.waiveDepositForfeit === true,
        byGuest: false,
        actorId,
      });
    }
    const result = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockReservationRow(tx, id))) throw AppError.notFound('Reservation');
      const r = await tx.reservation.findUnique({ where: { id } });
      if (!r) throw AppError.notFound('Reservation');
      assertTransition('Reservation', RESERVATION_TRANSITIONS, r.status, to);
      const ctx = await this.context.contextForReservation(tx, r);
      const credit = await this.deposit.depositCreditCents(tx, id);
      const priorForfeit = await this.deposit.forfeitedCents(tx, id);
      const now = new Date();
      const data: Prisma.ReservationUpdateManyMutationInput = {
        status: to,
        version: { increment: 1 },
      };
      let forfeitCents = 0;
      let refundCents = 0;
      if (to === 'CONFIRMED' && r.status === 'PENDING') {
        const due = r.depositRequiredCents - credit;
        if (due > 0 && dto.waiveDeposit !== true) {
          throw new AppError(
            ErrorCodes.CONFLICT,
            `This hold still owes a ${formatCents(due)} deposit. Confirming without payment requires waiveDeposit=true (manager decision).`,
            HttpStatus.CONFLICT,
            { field: 'waiveDeposit', additionalDepositDueCents: due },
          );
        }
        if (due > 0 && dto.waiveDeposit === true) {
          data.depositRequiredCents = credit;
          data.depositStatus = credit > 0 ? 'DEPOSIT_HELD' : 'UNPAID';
        }
        data.holdExpiresAt = null;
      }
      if (to === 'SEATED') data.seatedAt = now;
      if (to === 'COMPLETED') {
        data.completedAt = now;
        // Round-10: deposit credit is applied to the bill on
        // completion — it must not sit at DEPOSIT_HELD forever
        // (reports/refund sweeps read that as money still owed back).
        if (credit > 0) data.depositStatus = 'PAID';
      }
      if (to === 'NO_SHOW') {
        const graceEnds = r.startsAt.getTime() + ctx.policy.graceMinutes * 60_000;
        if (now.getTime() < graceEnds && dto.managerOverride !== true) {
          throw new AppError(
            ErrorCodes.CONFLICT,
            `No-show can only be marked after the ${ctx.policy.graceMinutes}-minute grace period (from ${new Date(graceEnds).toISOString()}). Use managerOverride=true with a reason to override.`,
            HttpStatus.CONFLICT,
            { field: 'status', graceEndsAt: new Date(graceEnds).toISOString() },
          );
        }
        if (now.getTime() < graceEnds && !dto.reason?.trim()) {
          throw new AppError(
            ErrorCodes.VALIDATION_ERROR,
            'A reason is required when overriding the no-show grace period.',
            HttpStatus.BAD_REQUEST,
            { field: 'reason' },
          );
        }
        data.noShowAt = now;
        data.holdExpiresAt = null;
        // No-show fee caps the amount kept when configured; otherwise
        // the deposit forfeits if policy says so. Waiver refunds all.
        forfeitCents =
          dto.waiveDepositForfeit === true
            ? 0
            : Math.min(
                credit,
                ctx.noShowFeeCents > 0
                  ? ctx.noShowFeeCents
                  : ctx.noShowForfeitsDeposit
                    ? credit
                    : 0,
              );
        refundCents = credit - forfeitCents;
        data.depositStatus =
          credit === 0
            ? // Round-10: credit already consumed by an earlier
              // modify-forfeit is forfeited, not still "held".
              priorForfeit > 0
              ? 'DEPOSIT_FORFEITED'
              : r.depositStatus
            : refundCents > 0
              ? 'DEPOSIT_HELD' // until refund succeeds
              : 'DEPOSIT_FORFEITED';
      }
      const claimed = await tx.reservation.updateMany({
        where: { id, status: r.status, version: r.version },
        data,
      });
      if (claimed.count === 0) {
        throw AppError.conflict('This reservation changed just now. Please reload and try again.');
      }
      const row = await tx.reservation.findUniqueOrThrow({
        where: { id },
        include: { area: true, reservationTables: { include: { table: true } } },
      });
      if (to === 'COMPLETED' || to === 'NO_SHOW') {
        await tx.reservationTable.updateMany({
          where: { reservationId: id, blocking: true },
          data: { blocking: false, status: 'RELEASED' },
        });
        await tx.outboxEvent.deleteMany({
          where: { aggregateId: id, eventType: 'reservation.reminder', status: 'PENDING' },
        });
      }
      await tx.reservationStatusHistory.create({
        data: {
          reservationId: id, fromStatus: r.status, toStatus: to,
          changedById: actorId, reason: dto.reason,
        },
      });
      if (actorId) {
        await writeAudit(tx, {
          actorId, action: 'reservation.status_change',
          entityType: 'Reservation', entityId: id,
          before: { status: r.status, depositStatus: r.depositStatus },
          after: {
            status: to, depositStatus: row.depositStatus, reason: dto.reason,
            depositRefundCents: refundCents, depositForfeitCents: forfeitCents,
          },
        });
      }
      await this.deposit.enqueueForfeit(tx, id, forfeitCents);
      await this.outbox.enqueue(tx, {
        aggregateType: 'Reservation',
        aggregateId: id,
        eventType:
          to === 'CONFIRMED'
            ? 'reservation.confirmed'
            : to === 'NO_SHOW'
              ? 'reservation.no_show'
              : to === 'COMPLETED'
                ? 'reservation.completed'
                : 'reservation.status_changed',
        payload: {
          ...reservationNotificationPayload(row, ctx),
          fromStatus: r.status,
          toStatus: to,
          userId: row.userId,
          depositForfeitCents: forfeitCents,
          depositRefundCents: refundCents,
          noShowFeeCents: ctx.noShowFeeCents,
        },
      });
      if (to === 'COMPLETED' && row.userId) {
        // Round 51B: id only. Round 50B made the loyalty
        // handler DB-derive recipient + earn basis from the
        // reservation aggregate (payload unread), so userId /
        // depositCreditCents no longer ride in the payload.
        // Legacy in-flight payloads process identically.
        await this.outbox.enqueue(tx, {
          aggregateType: 'Reservation',
          aggregateId: id,
          eventType: 'loyalty.earn_reservation',
          payload: { reservationId: id },
        });
      }
      let refundEventId: string | null = null;
      let refundPayload: DepositRefundPayload | null = null;
      if (refundCents > 0) {
        // Round 48B: minimal payload — handler re-derives amount/
        // forfeit/reason from DB state; see DepositRefundPayload.
        refundPayload = {
          reservationId: id,
          actorId,
          idempotencyKey: `reservation-refund:${id}:no-show:v${r.version}`,
        };
        refundEventId = await this.deposit.enqueueDepositRefund(tx, refundPayload);
      }
      return { row, ctx, refundEventId, refundPayload, forfeitCents, refundCents };
    });
    // Round 44C: bound the inline slice loop (no-show refund);
    // the remainder defers to the enqueued outbox event and the
    // response reports depositRefundPending.
    const { refundPending } = result.refundPayload
      ? await this.deposit.attemptDepositRefund(
          result.refundEventId,
          result.refundPayload,
          { inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
        )
      : { refundPending: false };
    return {
      ...serializeReservation(result.row, result.ctx),
      depositForfeitCents: result.forfeitCents,
      depositRefundCents: result.refundCents,
      depositRefundPending: refundPending,
    };
  }

  // ----------------------------------------------------------------- jobs

  /**
   * Expire unpaid deposit holds keyed to holdExpiresAt (set on create
   * and on modify that creates/increases a deposit; legacy rows without
   * it fall back to createdAt + HOLD_MINUTES). The CAS update repeats
   * the full staleness predicate so a hold extended/paid after the
   * candidate scan is never expired.
   *
   * A hold can still carry partial deposit credit (modify raised the
   * deposit and the additional amount was never paid): that paid part
   * is refunded via the deposit-refund outbox event, never stranded.
   * Credit is read after the CAS claim inside the same transaction;
   * a payment landing after the claim sees a CANCELLED reservation
   * and is auto-refunded by the payments module.
   */
  async expireHolds(now = new Date()): Promise<{ expired: number }> {
    const legacyCutoff = new Date(now.getTime() - HOLD_MINUTES * 60_000);
    const staleWhere: Prisma.ReservationWhereInput = {
      status: 'PENDING',
      depositRequiredCents: { gt: 0 },
      depositStatus: { in: ['PENDING', 'UNPAID', 'FAILED'] },
      OR: [
        { holdExpiresAt: { lte: now } },
        { holdExpiresAt: null, createdAt: { lt: legacyCutoff } },
      ],
    };
    const stale = await this.prisma.reservation.findMany({
      where: staleWhere,
      select: { id: true, version: true },
      // Round 37C: oldest first (unordered take could starve).
      orderBy: [{ holdExpiresAt: 'asc' }, { createdAt: 'asc' }],
      take: 200,
    });
    let expired = 0;
    // Round 43B: inline refund attempts in this sweep are
    // time-boxed as a whole. Each attempt is a synchronous Stripe
    // refund loop; unbounded, a 200-candidate sweep could hold
    // the job (and outlive its 5m stage cap / the tick lock)
    // for 200 x slice-loop worst cases. Attempts only start
    // inside the budget, each with the remaining budget as its
    // slice-loop bound (one in-flight slice may overshoot it);
    // past the budget the already-enqueued refund event is left
    // for the outbox drainer, which is the backstop either way.
    const sweepStartedAt = Date.now();
    for (const candidate of stale) {
     try {
      const result = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.reservation.updateMany({
          where: { id: candidate.id, ...staleWhere },
          data: {
            status: 'CANCELLED',
            cancelledAt: now,
            cancelReason: 'Deposit hold expired unpaid',
            depositStatus: 'UNPAID',
            holdExpiresAt: null,
            version: { increment: 1 },
          },
        });
        if (claimed.count === 0) {
          return { didExpire: false, refundEventId: null, refundPayload: null };
        }
        await tx.reservationTable.updateMany({
          where: { reservationId: candidate.id, blocking: true },
          data: { blocking: false, status: 'RELEASED' },
        });
        await tx.reservationStatusHistory.create({
          data: {
            reservationId: candidate.id,
            fromStatus: 'PENDING',
            toStatus: 'CANCELLED',
            reason: `Deposit hold expired after ${HOLD_MINUTES} minutes unpaid`,
          },
        });
        await tx.outboxEvent.deleteMany({
          where: {
            aggregateId: candidate.id,
            eventType: 'reservation.reminder',
            status: 'PENDING',
          },
        });
        await this.outbox.enqueue(tx, {
          aggregateType: 'Reservation',
          aggregateId: candidate.id,
          eventType: 'reservation.hold_expired',
          // Round 49B: id only — handler derives recipient/code
          // from the DB row (guest code is a credential).
          payload: { reservationId: candidate.id },
        });
        const credit = await this.deposit.depositCreditCents(tx, candidate.id);
        let refundEventId: string | null = null;
        let refundPayload: DepositRefundPayload | null = null;
        if (credit > 0) {
          // Money is still held until the refund handler confirms;
          // UNPAID would falsely claim nothing was ever paid.
          await tx.reservation.updateMany({
            where: { id: candidate.id, status: 'CANCELLED' },
            data: { depositStatus: 'DEPOSIT_HELD' },
          });
          // Round 48B: minimal payload — handler re-derives the
          // credit/forfeit from DB state.
          refundPayload = {
            reservationId: candidate.id,
            idempotencyKey: `reservation-refund:${candidate.id}:hold-expired:v${candidate.version}`,
          };
          refundEventId = await this.deposit.enqueueDepositRefund(tx, refundPayload);
        }
        return { didExpire: true, refundEventId, refundPayload };
      });
      if (result.didExpire) expired++;
      if (result.refundPayload) {
        const inlineElapsedMs = Date.now() - sweepStartedAt;
        if (inlineElapsedMs < DEPOSIT_REFUND_INLINE_BUDGET_MS) {
          await this.deposit.attemptDepositRefund(
            result.refundEventId,
            result.refundPayload,
            {
              inlineBudgetMs:
                DEPOSIT_REFUND_INLINE_BUDGET_MS - inlineElapsedMs,
            },
          );
        }
      }
     } catch (err) {
      // Round 37C: one poison candidate must not block the rest
      // of the sweep (it retries next tick, oldest first).
      this.logger.error(
        `Expire hold ${candidate.id} failed: ${String(err)}`,
      );
     }
    }
    if (expired > 0) this.logger.log(`Expired ${expired} unpaid reservation hold(s).`);
    return { expired };
  }
}
