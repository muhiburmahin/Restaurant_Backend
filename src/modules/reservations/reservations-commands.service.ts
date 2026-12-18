/**
 * Reservations commands service — creates, changes and cancels bookings for
 * guests and staff, applying the cancellation policy.
 */
import { HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'crypto';
import type { Prisma, ReservationStatus } from '@prisma/client';
import type { Env } from '../../config/env.schema';
import { resolveOptionalAuthUserId } from '../orders/optional-auth';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { formatCents } from '../../common/utils/money.util';
import {
  RESERVATION_TRANSITIONS,
  assertTransition,
} from '../../common/utils/state-machine.util';
import type { PaymentsService } from '../payments/payments.service';
import { HTTP_INLINE_REFUND_BUDGET_MS } from '../payments/payments-shared';
import {
  addDays,
  depositForParty,
  evaluateCancellation,
  evaluateModifyCancellation,
  formatReservationCode,
  holdDeadline,
  isPlausiblePhone,
  isValidDateString,
  phonesMatch,
  randomCodeSuffix,
} from './reservation-engine';
import { writeAudit } from '../audit-logs/shared.util';
import { codeRef } from '../../config/brand';
import {
  reservationNotificationPayload,
  serializeReservation,
} from './reservation-presenter';
import type { ReservationContextService } from './reservation-context.service';
import type { ReservationDepositService } from './reservation-deposit.service';
import {
  DEPOSIT_INTENT_EVENT,
  HOLD_MINUTES,
  reservationLinkCandidate,
  type DepositIntentPayload,
  type DepositRefundPayload,
} from './reservations.types';
import type {
  AdminCreateReservationDto,
  CancelReservationDto,
  CreateReservationDto,
  ModifyReservationDto,
} from './reservations.dto';

/**
 * Guest/admin booking writes: create, cancel (guest + shared admin
 * path) and modify. Internal collaborator of ReservationsService.
 * Transaction boundaries, advisory/row lock ordering and CAS guards
 * are exactly as they were in the pre-split service: date locks are
 * taken before config load, deposit money moves via outbox rows
 * enqueued in the same transaction and attempted after commit.
 */
export class ReservationsCommandsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<Env, true> | undefined,
    private readonly context: ReservationContextService,
    private readonly deposit: ReservationDepositService,
    private readonly logger: Logger,
  ) {}

  // ---------------------------------------------------------------- create

  async create(dto: CreateReservationDto | AdminCreateReservationDto, opts: { admin: boolean; actorId?: string; authorization?: string }) {
    if (!isPlausiblePhone(dto.guestPhone)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'guestPhone must contain 10 to 15 digits (country code optional).',
        HttpStatus.BAD_REQUEST,
        { field: 'guestPhone' },
      );
    }
    if (!isValidDateString(dto.date)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'date must be a real calendar date in YYYY-MM-DD format.',
        HttpStatus.BAD_REQUEST,
        { field: 'date' },
      );
    }
    const waiveDeposit = opts.admin && 'waiveDeposit' in dto && dto.waiveDeposit === true;
    const source = opts.admin && 'source' in dto && dto.source ? dto.source : 'DIRECT_WEB';
    // Resolve only the id up front so date locks are taken BEFORE the
    // full config load; policy/areas cannot change under us mid-check.
    const locationId = await this.context.resolveLocationId(this.prisma, dto.locationSlug);

    const created = await this.prisma
      .$transaction(
        async (tx) => {
          // Lock every local date the seating window can touch (service
          // date, previous-day spill, past-midnight end), sorted.
          await this.context.lockDates(tx, locationId, [
            addDays(dto.date, -1), dto.date, addDays(dto.date, 1),
          ]);
          const ctx = await this.context.loadContext(tx, undefined, locationId);
          if (!opts.admin) this.context.assertGuestBookingOpen(ctx);
          if (dto.areaSlug && !ctx.areas.some((a) => a.slug === dto.areaSlug)) {
            throw new AppError(
              ErrorCodes.VALIDATION_ERROR,
              `areaSlug "${dto.areaSlug}" is not a dining area. Choose one of: ${ctx.areas.map((a) => a.slug).join(', ')}.`,
              HttpStatus.BAD_REQUEST,
              { field: 'areaSlug' },
            );
          }
          const { serviceDate, slot } = await this.context.resolveRequestedSlot(tx, ctx, dto.date, dto.time);
          const startsAt = slot.startsAt;
          const endsAt = slot.endsAt;
          this.context.assertBookableDate(ctx, serviceDate, dto.partySize, { ...opts, startsAt });
          if (!opts.admin) {
            const earliest = Date.now() + ctx.policy.minAdvanceMinutes * 60_000;
            if (startsAt.getTime() < earliest) {
              throw new AppError(
                ErrorCodes.VALIDATION_ERROR,
                `That seating is too soon: online bookings need at least ${ctx.policy.minAdvanceMinutes} minutes' notice. Please choose a later time or join the waitlist.`,
                HttpStatus.BAD_REQUEST,
                { field: 'time' },
              );
            }
            await this.context.assertPhoneSlotCap(tx, ctx, dto.guestPhone, startsAt, endsAt);
          }
          const occ = await this.context.occupancy(tx, ctx.location.id, startsAt, endsAt);
          if (
            slot.maxCoversPerSlot !== null &&
            occ.totalCovers + dto.partySize > slot.maxCoversPerSlot
          ) {
            throw AppError.conflict(
              `The ${dto.time} seating on ${dto.date} just filled. Please choose another time or join the waitlist.`,
              { field: 'time', waitlistOffered: true },
            );
          }
          const assignment = this.context.assignmentFor(
            ctx, dto.partySize, dto.areaSlug, occ.busyTableIds, occ.coversByArea,
          );
          if (!assignment) {
            throw AppError.conflict(
              `No table for ${dto.partySize} is free at ${dto.time} on ${dto.date}${dto.areaSlug ? ` in that area` : ''}. Please choose another time or join the waitlist.`,
              { field: 'time', waitlistOffered: true },
            );
          }
          const area = ctx.areas.find((a) => a.id === assignment.areaId)!;
          const depositCents = waiveDeposit
            ? 0
            : depositForParty(dto.partySize, assignment.areaSlug, area.requiresDeposit, ctx.policy);
          if (depositCents > 0 && !opts.admin && dto.policyAccepted !== true) {
            throw new AppError(
              ErrorCodes.VALIDATION_ERROR,
              `A deposit of ${formatCents(depositCents)} applies to this booking; please accept the deposit and cancellation policy (policyAccepted) to continue.`,
              HttpStatus.BAD_REQUEST,
              { field: 'policyAccepted', depositRequiredCents: depositCents },
            );
          }

          // Account linking (My Account): a signed-in guest's booking
          // links via the optional Bearer token, exactly like orders
          // (orders/optional-auth.ts). The client-supplied dto.userId
          // is ignored on the public path — mismatch or not — and an
          // invalid/expired/deleted-account token simply books as a
          // guest. Only admin create may claim a customer by userId,
          // phone-matched as before.
          let userId: string | undefined;
          // Full optional-auth resolution (round 18): signature/expiry
          // alone let pre-password-change and INVITED-account tokens
          // link bookings; resolveOptionalAuthUserId mirrors AuthGuard
          // (pwdAt, INVITED/SUSPENDED/DEACTIVATED, deletion).
          const authUserId = opts.admin
            ? null
            : await resolveOptionalAuthUserId(
                opts.authorization,
                this.config?.get('JWT_ACCESS_SECRET', { infer: true }),
                (id) => tx.user.findFirst({
                  where: { id },
                  select: {
                    status: true, suspendedAt: true,
                    deletedAt: true, passwordChangedAt: true,
                  },
                }),
              );
          const link = reservationLinkCandidate({
            admin: opts.admin,
            dtoUserId: dto.userId,
            authUserId,
          });
          if (link.kind === 'account' && link.userId) {
            userId = link.userId;
          } else if (link.kind === 'admin-claim' && link.userId) {
            const user = await tx.user.findFirst({
              where: { id: link.userId, deletedAt: null },
              select: { id: true, phone: true },
            });
            if (!user || !user.phone || !phonesMatch(user.phone, dto.guestPhone)) {
              throw new AppError(
                ErrorCodes.VALIDATION_ERROR,
                'userId does not match the booking phone number; book as a guest or use the account phone.',
                HttpStatus.BAD_REQUEST,
                { field: 'userId' },
              );
            }
            userId = user.id;
          }

          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('code:reservation'))`;
          const codeRows = await tx.$queryRaw<Array<{ next: number }>>`
            SELECT COALESCE(MAX(substring(code from ${`^${codeRef('RES')}-([0-9]+)`})::int), 999) + 1 AS next
            FROM "Reservation" WHERE code LIKE ${`${codeRef('RES')}-%`}`;
          // Human reference + random suffix: the code alone is not an
          // enumerable secret (phone is still required as well).
          const code = formatReservationCode(
            codeRows[0]?.next ?? 1000,
            randomCodeSuffix(() => randomInt(0, 1_000_000) / 1_000_000),
          );

          const status: ReservationStatus = depositCents > 0 ? 'PENDING' : 'CONFIRMED';
          const holdExpiresAt = depositCents > 0 ? holdDeadline(new Date(), HOLD_MINUTES) : null;
          const reservation = await tx.reservation.create({
            data: {
              code,
              locationId: ctx.location.id,
              areaId: assignment.areaId,
              tableId: assignment.tableIds[0],
              userId,
              guestName: dto.guestName.trim(),
              guestPhone: dto.guestPhone.trim(),
              guestEmail: dto.guestEmail?.trim() || null,
              partySize: dto.partySize,
              date: new Date(`${serviceDate}T00:00:00.000Z`),
              time: dto.time,
              startsAt,
              endsAt,
              durationMinutes: slot.durationMinutes,
              occasion: dto.occasion,
              allergyNote: dto.allergyNote,
              guestNote: dto.guestNote,
              status,
              source: source as never,
              depositRequiredCents: depositCents,
              depositStatus: depositCents > 0 ? 'PENDING' : 'UNPAID',
              holdExpiresAt,
              policyAcceptedAt: dto.policyAccepted ? new Date() : null,
              reservationTables: {
                create: assignment.tableIds.map((tableId) => ({
                  tableId, startAt: startsAt, endAt: endsAt, blocking: true, status: 'ACTIVE' as const,
                })),
              },
              reservationGuests: {
                create: {
                  userId,
                  name: dto.guestName.trim(),
                  phone: dto.guestPhone.trim(),
                  email: dto.guestEmail?.trim() || null,
                  isLeadGuest: true,
                },
              },
              statusHistory: {
                create: {
                  fromStatus: null,
                  toStatus: status,
                  changedById: opts.actorId,
                  reason: depositCents > 0 ? 'Created; awaiting deposit' : 'Created',
                },
              },
            },
            include: { area: true, reservationTables: { include: { table: true } } },
          });

          // Round-6 audit invariant: admin-created bookings are audited
          // in the same transaction (guest bookings have no actor).
          if (opts.admin && opts.actorId) {
            await writeAudit(tx, {
              actorId: opts.actorId, action: 'reservation.create',
              entityType: 'Reservation', entityId: reservation.id,
              after: {
                code: reservation.code, status: reservation.status,
                partySize: reservation.partySize,
                startsAt: reservation.startsAt.toISOString(),
              },
            });
          }
          await this.outbox.enqueue(tx, {
            aggregateType: 'Reservation',
            aggregateId: reservation.id,
            eventType: depositCents > 0 ? 'reservation.hold_created' : 'reservation.confirmed',
            payload: reservationNotificationPayload(reservation, ctx),
          });
          let intentEventId: string | null = null;
          if (depositCents > 0) {
            const event = await tx.outboxEvent.create({
              data: {
                aggregateType: 'Reservation',
                aggregateId: reservation.id,
                eventType: DEPOSIT_INTENT_EVENT,
                // Round 49B: minimal payload — handler re-derives
                // amount/code/idempotency key from the DB row.
                payload: {
                  reservationId: reservation.id,
                } as Prisma.InputJsonValue,
              },
            });
            intentEventId = event.id;
          }
          await this.context.scheduleReminder(tx, reservation, ctx);
          return { reservation, ctx, depositCents, intentEventId };
        },
        { timeout: 20_000, maxWait: 10_000 },
      )
      .catch((err: unknown) => {
        if (this.isExclusionViolation(err)) {
          throw AppError.conflict(
            'That table was just booked by another guest. Please choose another time or join the waitlist.',
            { field: 'time', waitlistOffered: true },
          );
        }
        throw err;
      });

    // Attempt the intent now so the guest can pay immediately; on
    // provider failure the outbox row remains for the drainer and the
    // guest can resume payment — the hold is never stranded silently.
    let payment: Awaited<ReturnType<PaymentsService['createIntent']>> | null = null;
    let paymentPending = false;
    if (created.depositCents > 0) {
      try {
        payment = await this.deposit.processDepositIntent({
          reservationId: created.reservation.id,
        });
        if (created.intentEventId) await this.deposit.markOutboxSent(created.intentEventId);
      } catch (err) {
        paymentPending = true;
        this.logger.warn(
          `Deposit intent for reservation ${created.reservation.id} deferred to outbox: ${String(err)}`,
        );
      }
    }
    return {
      ...serializeReservation(created.reservation, created.ctx),
      payment,
      paymentPending,
    };
  }

  async cancelByCode(code: string, dto: CancelReservationDto) {
    const reservation = await this.context.findByCodeVerified(code, dto.phone);
    return this.cancelReservation(reservation.id, {
      reason: dto.reason ?? 'Cancelled by guest',
      waiveForfeit: false,
      byGuest: true,
    });
  }

  /**
   * Shared cancel path (guest + admin). Row-locked re-read inside the
   * transaction, deposit credit read under the same lock, CAS-guarded
   * update. Refund is outbox-queued in the transaction and attempted
   * immediately; depositStatus only becomes REFUNDED on success.
   * Late-cancel fee: when configured (>0) it caps the amount kept from
   * the deposit inside the window; otherwise the deposit is forfeited.
   */
  async cancelReservation(
    id: string,
    opts: { reason: string; waiveForfeit: boolean; byGuest: boolean; actorId?: string },
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      if (!(await this.context.lockReservationRow(tx, id))) throw AppError.notFound('Reservation');
      const r = await tx.reservation.findUnique({
        where: { id },
        include: { area: true, reservationTables: { include: { table: true } } },
      });
      if (!r) throw AppError.notFound('Reservation');
      assertTransition('Reservation', RESERVATION_TRANSITIONS, r.status, 'CANCELLED');
      const ctx = await this.context.contextForReservation(tx, r);
      const credit = await this.deposit.depositCreditCents(tx, id);
      const evaluation = evaluateCancellation({
        now: new Date(),
        startsAt: r.startsAt,
        freeCancelHours: ctx.freeCancelHours,
        depositPaidCents: credit,
      });
      const forfeitCents = opts.waiveForfeit || evaluation.freeCancellation
        ? 0
        : Math.min(credit, ctx.lateCancelFeeCents > 0 ? ctx.lateCancelFeeCents : credit);
      const refundCents = credit - forfeitCents;
      const claimed = await tx.reservation.updateMany({
        where: { id, status: r.status, version: r.version },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: opts.reason,
          holdExpiresAt: null,
          // Truthful until money moves: REFUNDED only after the refund
          // handler succeeds; pure forfeit is final immediately.
          depositStatus:
            credit === 0
              ? r.depositStatus === 'PENDING' || r.depositStatus === 'FAILED'
                ? 'UNPAID'
                : r.depositStatus
              : refundCents > 0
                ? r.depositStatus === 'PARTIALLY_REFUNDED'
                  ? 'PARTIALLY_REFUNDED'
                  : 'DEPOSIT_HELD'
                : 'DEPOSIT_FORFEITED',
          version: { increment: 1 },
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('This reservation changed just now. Please reload and try again.', {
          field: 'status',
        });
      }
      const updated = await tx.reservation.findUniqueOrThrow({
        where: { id },
        include: { area: true, reservationTables: { include: { table: true } } },
      });
      await tx.reservationTable.updateMany({
        where: { reservationId: id, blocking: true },
        data: { blocking: false, status: 'CANCELLED' },
      });
      await tx.reservationStatusHistory.create({
        data: {
          reservationId: id, fromStatus: r.status, toStatus: 'CANCELLED',
          changedById: opts.actorId, reason: opts.reason,
        },
      });
      if (opts.actorId) {
        await writeAudit(tx, {
          actorId: opts.actorId, action: 'reservation.cancel',
          entityType: 'Reservation', entityId: id,
          before: { status: r.status, depositStatus: r.depositStatus },
          after: {
            status: 'CANCELLED', reason: opts.reason,
            depositRefundCents: refundCents, depositForfeitCents: forfeitCents,
          },
        });
      }
      await tx.outboxEvent.deleteMany({
        where: { aggregateId: id, eventType: 'reservation.reminder', status: 'PENDING' },
      });
      await this.deposit.enqueueForfeit(tx, id, forfeitCents);
      await this.outbox.enqueue(tx, {
        aggregateType: 'Reservation',
        aggregateId: id,
        eventType: 'reservation.cancelled',
        payload: {
          ...reservationNotificationPayload(updated, ctx),
          // Round 49B: no free-text reason in the payload (guest
          // words, possible PII — anonymize scan could dead-letter
          // the notification). It is persisted as cancelReason in
          // this transaction; the handler derives {reason} from
          // the row at send time for templates that use it.
          byGuest: opts.byGuest,
          depositRefundCents: refundCents,
          depositForfeitCents: forfeitCents,
        },
      });
      let refundEventId: string | null = null;
      let refundPayload: DepositRefundPayload | null = null;
      if (refundCents > 0) {
        // Round 48B: minimal payload — amount/forfeit/reason are
        // re-derived by the handler from DB state (forfeit ledger
        // row above, status, cancelReason); see DepositRefundPayload.
        refundPayload = {
          reservationId: id,
          actorId: opts.actorId,
          idempotencyKey: `reservation-refund:${id}:cancel:v${r.version}`,
        };
        refundEventId = await this.deposit.enqueueDepositRefund(tx, refundPayload);
      }
      return { updated, ctx, refundCents, forfeitCents, evaluation, refundEventId, refundPayload };
    });

    // Round 44C: bound the inline slice loop; slices past the
    // budget defer to the outbox event enqueued above and the
    // response reports depositRefundPending instead of holding
    // the request for N x 61s of provider calls.
    const { refunds, refundPending } = result.refundPayload
      ? await this.deposit.attemptDepositRefund(
          result.refundEventId,
          result.refundPayload,
          { inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
        )
      : { refunds: [], refundPending: false };
    const ctx = result.ctx;
    return {
      ...serializeReservation(result.updated, ctx),
      depositRefundCents: result.refundCents,
      depositForfeitCents: result.forfeitCents,
      depositRefundPending: refundPending,
      freeCancellation: result.evaluation.freeCancellation,
      message:
        result.forfeitCents > 0
          ? `Reservation cancelled. Because this is inside the ${ctx.freeCancelHours}-hour free-cancellation window, ${formatCents(result.forfeitCents)} of the deposit is forfeited${result.refundCents > 0 ? ` and ${formatCents(result.refundCents)} will be refunded` : ''}.`
          : result.refundCents > 0
            ? `Reservation cancelled and the ${formatCents(result.refundCents)} deposit will be refunded to the original payment method.`
            : 'Reservation cancelled.',
      refunds,
    };
  }

  async modifyByCode(code: string, dto: ModifyReservationDto) {
    const existing = await this.context.findByCodeVerified(code, dto.phone);
    const modified = await this.prisma
      .$transaction(
        async (tx) => {
          // Re-read under row lock: a concurrent cancel/seat/no-show
          // must not be resurrected by a stale pre-transaction read.
          if (!(await this.context.lockReservationRow(tx, existing.id))) {
            throw AppError.notFound('Reservation');
          }
          const current = await tx.reservation.findUnique({
            where: { id: existing.id },
            include: { area: true },
          });
          if (!current || !phonesMatch(current.guestPhone, dto.phone)) {
            throw new AppError(
              ErrorCodes.NOT_FOUND,
              'No reservation matches that code and phone number. Check both and try again.',
              HttpStatus.NOT_FOUND,
              { field: 'code' },
            );
          }
          if (current.status !== 'PENDING' && current.status !== 'CONFIRMED') {
            throw new AppError(
              ErrorCodes.INVALID_STATE_TRANSITION,
              `A ${current.status.toLowerCase().replace('_', ' ')} reservation can no longer be modified. Please call the restaurant.`,
              HttpStatus.CONFLICT,
              { field: 'status', status: current.status },
            );
          }
          const date = dto.date ?? current.date.toISOString().slice(0, 10);
          const time = dto.time ?? current.time;
          const partySize = dto.partySize ?? current.partySize;
          const noteOnly =
            date === current.date.toISOString().slice(0, 10) &&
            time === current.time &&
            partySize === current.partySize &&
            (dto.areaSlug === undefined || dto.areaSlug === current.area.slug);
          if (!noteOnly && current.startsAt.getTime() <= Date.now()) {
            throw new AppError(
              ErrorCodes.VALIDATION_ERROR,
              'This reservation time has already passed and can no longer be modified online.',
              HttpStatus.BAD_REQUEST,
              { field: 'time' },
            );
          }
          const locationId = current.locationId ?? (await this.context.resolveLocationId(tx));
          // Lock all local dates old+new windows can touch, sorted,
          // before loading config.
          const oldDate = current.date.toISOString().slice(0, 10);
          await this.context.lockDates(tx, locationId, [
            addDays(oldDate, -1), oldDate, addDays(oldDate, 1),
            addDays(date, -1), date, addDays(date, 1),
          ]);
          const ctx = await this.context.loadContext(tx, undefined, locationId);
          this.context.assertGuestBookingOpen(ctx);
          const creditBefore = await this.deposit.depositCreditCents(tx, current.id);

          if (noteOnly) {
            // Note-only edits skip min-advance / slot / capacity checks.
            const claimed = await tx.reservation.updateMany({
              where: { id: current.id, status: current.status, version: current.version },
              data: {
                occasion: dto.occasion ?? current.occasion,
                allergyNote: dto.allergyNote ?? current.allergyNote,
                guestNote: dto.guestNote ?? current.guestNote,
                version: { increment: 1 },
              },
            });
            if (claimed.count === 0) {
              throw AppError.conflict('This reservation changed just now. Please reload and try again.');
            }
            const updated = await tx.reservation.findUniqueOrThrow({
              where: { id: current.id },
              include: { area: true, reservationTables: { include: { table: true } } },
            });
            await this.outbox.enqueue(tx, {
              aggregateType: 'Reservation',
              aggregateId: current.id,
              eventType: 'reservation.modified',
              payload: reservationNotificationPayload(updated, ctx),
            });
            return {
              updated, ctx, depositCents: current.depositRequiredCents,
              additionalDue: 0, refundCents: 0, forfeitCents: 0,
              intentEventId: null, refundEventId: null, refundPayload: null,
              intentPayload: null,
            };
          }

          const areaSlug = dto.areaSlug ?? current.area.slug;
          if (!ctx.areas.some((a) => a.slug === areaSlug)) {
            throw new AppError(
              ErrorCodes.VALIDATION_ERROR,
              `areaSlug "${areaSlug}" is not a dining area.`,
              HttpStatus.BAD_REQUEST,
              { field: 'areaSlug' },
            );
          }
          const { serviceDate, slot } = await this.context.resolveRequestedSlot(tx, ctx, date, time);
          const startsAt = slot.startsAt;
          this.context.assertBookableDate(ctx, serviceDate, partySize, { admin: false, startsAt });
          if (startsAt.getTime() < Date.now() + ctx.policy.minAdvanceMinutes * 60_000) {
            throw new AppError(
              ErrorCodes.VALIDATION_ERROR,
              `The new seating needs at least ${ctx.policy.minAdvanceMinutes} minutes' notice. Please choose a later time.`,
              HttpStatus.BAD_REQUEST,
              { field: 'time' },
            );
          }
          await this.context.assertPhoneSlotCap(tx, ctx, current.guestPhone, startsAt, slot.endsAt, current.id);
          const occ = await this.context.occupancy(tx, ctx.location.id, startsAt, slot.endsAt, current.id);
          if (
            slot.maxCoversPerSlot !== null &&
            occ.totalCovers + partySize > slot.maxCoversPerSlot
          ) {
            throw AppError.conflict(
              `The ${time} seating on ${date} is full. Your original reservation is unchanged.`,
              { field: 'time', waitlistOffered: true },
            );
          }
          const assignment = this.context.assignmentFor(
            ctx, partySize, areaSlug, occ.busyTableIds, occ.coversByArea,
          );
          if (!assignment) {
            throw AppError.conflict(
              `No table for ${partySize} is free at ${time} on ${date}. Your original reservation is unchanged.`,
              { field: 'time', waitlistOffered: true },
            );
          }
          const area = ctx.areas.find((a) => a.id === assignment.areaId)!;
          const depositCents = depositForParty(
            partySize, assignment.areaSlug, area.requiresDeposit, ctx.policy,
          );
          // Cancellation-policy evaluation against the ORIGINAL start:
          // moving/reducing inside the window forfeits (anti-evasion).
          const modifyEval = evaluateModifyCancellation({
            now: new Date(),
            originalStartsAt: current.startsAt,
            newStartsAt: startsAt,
            originalPartySize: current.partySize,
            newPartySize: partySize,
            freeCancelHours: ctx.freeCancelHours,
            depositPaidCents: creditBefore,
          });
          const creditAfterForfeit = modifyEval.creditCents;
          const additionalDue = Math.max(0, depositCents - creditAfterForfeit);
          const refundCents = Math.max(0, creditAfterForfeit - depositCents);
          const newStatus: ReservationStatus =
            additionalDue > 0 ? 'PENDING' : 'CONFIRMED';
          const holdExpiresAt = additionalDue > 0 ? holdDeadline(new Date(), HOLD_MINUTES) : null;

          await tx.reservationTable.updateMany({
            where: { reservationId: current.id, blocking: true },
            data: { blocking: false, status: 'RELEASED' },
          });
          const claimed = await tx.reservation.updateMany({
            where: { id: current.id, status: current.status, version: current.version },
            data: {
              areaId: assignment.areaId,
              tableId: assignment.tableIds[0],
              partySize,
              date: new Date(`${serviceDate}T00:00:00.000Z`),
              time,
              startsAt,
              endsAt: slot.endsAt,
              durationMinutes: slot.durationMinutes,
              occasion: dto.occasion ?? current.occasion,
              allergyNote: dto.allergyNote ?? current.allergyNote,
              guestNote: dto.guestNote ?? current.guestNote,
              depositRequiredCents: depositCents,
              depositStatus:
                additionalDue > 0
                  ? 'PENDING'
                  : depositCents > 0
                    ? 'DEPOSIT_HELD'
                    : refundCents > 0
                      ? 'DEPOSIT_HELD' // until refund succeeds
                      : creditBefore > 0 && modifyEval.forfeitCents >= creditBefore
                        ? 'DEPOSIT_FORFEITED'
                        : 'UNPAID',
              status: newStatus,
              holdExpiresAt,
              version: { increment: 1 },
            },
          });
          if (claimed.count === 0) {
            throw AppError.conflict('This reservation changed just now. Please reload and try again.');
          }
          await tx.reservationTable.createMany({
            data: assignment.tableIds.map((tableId) => ({
              reservationId: current.id,
              tableId, startAt: startsAt, endAt: slot.endsAt,
              blocking: true, status: 'ACTIVE' as const,
            })),
          });
          const updated = await tx.reservation.findUniqueOrThrow({
            where: { id: current.id },
            include: { area: true, reservationTables: { include: { table: true } } },
          });
          if (newStatus !== current.status) {
            await tx.reservationStatusHistory.create({
              data: {
                reservationId: current.id,
                fromStatus: current.status,
                toStatus: newStatus,
                reason:
                  additionalDue > 0
                    ? 'Modified; additional deposit due'
                    : 'Modified; deposit covered',
              },
            });
          }
          await this.deposit.enqueueForfeit(tx, current.id, modifyEval.forfeitCents);
          await this.outbox.enqueue(tx, {
            aggregateType: 'Reservation',
            aggregateId: current.id,
            eventType: 'reservation.modified',
            payload: {
              ...reservationNotificationPayload(updated, ctx),
              depositForfeitCents: modifyEval.forfeitCents,
              additionalDepositDueCents: additionalDue,
            },
          });
          // Reminder follows the new seating.
          await tx.outboxEvent.deleteMany({
            where: { aggregateId: current.id, eventType: 'reservation.reminder', status: 'PENDING' },
          });
          await this.context.scheduleReminder(tx, updated, ctx);

          let intentEventId: string | null = null;
          let intentPayload: DepositIntentPayload | null = null;
          if (additionalDue > 0) {
            // Round 49B: minimal payload (see create path).
            intentPayload = {
              reservationId: current.id,
            };
            const event = await tx.outboxEvent.create({
              data: {
                aggregateType: 'Reservation',
                aggregateId: current.id,
                eventType: DEPOSIT_INTENT_EVENT,
                payload: intentPayload as unknown as Prisma.InputJsonValue,
              },
            });
            intentEventId = event.id;
          }
          let refundEventId: string | null = null;
          let refundPayload: DepositRefundPayload | null = null;
          if (refundCents > 0) {
            // Round 48B: minimal payload (held amount is the
            // depositRequiredCents persisted above).
            refundPayload = {
              reservationId: current.id,
              idempotencyKey: `reservation-refund:${current.id}:modify:v${updated.version}`,
            };
            refundEventId = await this.deposit.enqueueDepositRefund(tx, refundPayload);
          }
          return {
            updated, ctx, depositCents, additionalDue, refundCents,
            forfeitCents: modifyEval.forfeitCents,
            intentEventId, refundEventId, refundPayload, intentPayload,
          };
        },
        { timeout: 20_000, maxWait: 10_000 },
      )
      .catch((err: unknown) => {
        if (this.isExclusionViolation(err)) {
          throw AppError.conflict(
            'That table was just booked by another guest. Your original reservation is unchanged.',
            { field: 'time', waitlistOffered: true },
          );
        }
        throw err;
      });

    let payment: Awaited<ReturnType<PaymentsService['createIntent']>> | null = null;
    let paymentPending = false;
    if (modified.intentPayload) {
      try {
        payment = await this.deposit.processDepositIntent(modified.intentPayload);
        if (modified.intentEventId) await this.deposit.markOutboxSent(modified.intentEventId);
      } catch (err) {
        paymentPending = true;
        this.logger.warn(`Modified deposit intent deferred to outbox: ${String(err)}`);
      }
    }
    // Round 44C: same HTTP inline bound as cancel (above).
    const { refundPending } = modified.refundPayload
      ? await this.deposit.attemptDepositRefund(
          modified.refundEventId,
          modified.refundPayload,
          { inlineBudgetMs: HTTP_INLINE_REFUND_BUDGET_MS },
        )
      : { refundPending: false };
    return {
      ...serializeReservation(modified.updated, modified.ctx),
      additionalDepositDueCents: modified.additionalDue,
      depositRefundCents: modified.refundCents,
      depositForfeitCents: modified.forfeitCents,
      depositRefundPending: refundPending,
      paymentPending,
      payment,
    };
  }

  isExclusionViolation(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err);
    return (
      message.includes('ReservationTable_no_overlapping_blocking') ||
      message.includes('exclusion constraint')
    );
  }
}
