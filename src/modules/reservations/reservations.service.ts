/**
 * Reservations service — the single front door other code calls for
 * bookings; it passes each job to the commands, queries, admin, context or
 * deposit service.
 */
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ReservationStatus } from '@prisma/client';
import type { Env } from '../../config/env.schema';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { JobsService } from '../../common/jobs/jobs.service';
import type { PaginatedResult, PaginationDto } from '../../common/dto/pagination.dto';
import { PaymentsService } from '../payments/payments.service';
import { ReservationContextService } from './reservation-context.service';
import {
  DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS,
  DEPOSIT_INTENT_HANDLER_TIMEOUT_MS,
  DEPOSIT_REFUND_HANDLER_TIMEOUT_MS,
  DEPOSIT_REFUND_INLINE_BUDGET_MS,
  ReservationDepositService,
} from './reservation-deposit.service';
import { ReservationsQueriesService } from './reservations-queries.service';
import { ReservationsCommandsService } from './reservations-commands.service';
import { ReservationsAdminService } from './reservations-admin.service';
import {
  DEPOSIT_FORFEIT_EVENT,
  DEPOSIT_INTENT_EVENT,
  DEPOSIT_REFUND_EVENT,
  type DepositIntentPayload,
  type DepositRefundPayload,
} from './reservations.types';
import type {
  AdminCreateReservationDto,
  AvailabilityDto,
  CancelReservationDto,
  CreateReservationDto,
  CreateReservationNoteDto,
  ModifyReservationDto,
  ReservationListQueryDto,
  ReservationStatusDto,
  UpdateReservationDto,
} from './reservations.dto';

// Public names that lived in this file before the round-9 split;
// re-exported so existing imports (controllers, specs, account
// module) are unchanged.
export {
  DEPOSIT_FORFEIT_EVENT,
  DEPOSIT_INTENT_EVENT,
  DEPOSIT_REFUND_EVENT,
  HOLD_MINUTES,
  MAX_ACTIVE_PER_PHONE_PER_SLOT,
  RESERVATION_STATUSES,
  reservationLinkCandidate,
} from './reservations.types';

/**
 * ReservationsService — facade over the split collaborators:
 * - ReservationContextService: location/policy context, windows,
 *   slot resolution, occupancy, locks, guest code verification.
 * - ReservationDepositService: deposit intents/refunds/forfeits.
 * - ReservationsQueriesService: availability, guest lookup, admin
 *   list/detail, note listing.
 * - ReservationsCommandsService: create / cancel / modify.
 * - ReservationsAdminService: notes, update, status, hold expiry.
 * - reservation-presenter.ts: pure serialization.
 *
 * The public API, constructor signature and lifecycle behaviour are
 * identical to the pre-split service; collaborators are composed
 * here (not Nest providers) so manual construction in specs and the
 * module wiring stay unchanged. All collaborators share the same
 * Prisma/Outbox instances, so transaction and lock semantics are
 * preserved exactly.
 */
@Injectable()
export class ReservationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReservationsService.name);
  private readonly outbox: OutboxService;
  private readonly context: ReservationContextService;
  private readonly deposit: ReservationDepositService;
  private readonly queries: ReservationsQueriesService;
  private readonly commands: ReservationsCommandsService;
  private readonly admin: ReservationsAdminService;
  private fallbackTimer: NodeJS.Timeout | null = null;
  private fallbackRunning = false;

  // Compatibility seam: existing specs stub these two private
  // methods on the service instance (loadContext /
  // contextForReservation). The accessors installed in the
  // constructor forward reads/writes to the shared context
  // collaborator, so a stub installed on the facade is the one the
  // query/command/admin collaborators actually call.
  private declare loadContext: ReservationContextService['loadContext'];
  private declare contextForReservation: ReservationContextService['contextForReservation'];

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    @Optional() outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
    @Optional() private readonly config?: ConfigService<Env, true>,
  ) {
    this.outbox = outbox ?? new OutboxService(prisma);
    this.context = new ReservationContextService(prisma);
    this.deposit = new ReservationDepositService(
      prisma, payments, this.context, this.logger,
    );
    this.queries = new ReservationsQueriesService(
      prisma, this.context, this.deposit,
    );
    this.commands = new ReservationsCommandsService(
      prisma, this.outbox, config, this.context, this.deposit, this.logger,
    );
    this.admin = new ReservationsAdminService(
      prisma, this.outbox, this.context, this.deposit, this.commands,
      this.logger,
    );
    Object.defineProperties(this, {
      loadContext: {
        configurable: true,
        enumerable: true,
        get: () => this.context.loadContext.bind(this.context),
        set: (fn: ReservationContextService['loadContext']) => {
          this.context.loadContext = fn;
        },
      },
      contextForReservation: {
        configurable: true,
        enumerable: true,
        get: () =>
          this.context.contextForReservation.bind(this.context),
        set: (fn: ReservationContextService['contextForReservation']) => {
          this.context.contextForReservation = fn;
        },
      },
    });
  }

  // Round 37C: re-init guard. Jobs register by name (overwrite),
  // but outbox handlers are fresh closures each init and dedupe
  // only by identity — a second init double-delivered every event.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    // Deposit money movement is outbox-driven: the business transaction
    // enqueues the request, this handler performs it with idempotency
    // keys, and the drainer retries with backoff on provider failure.
    // Round 43B: explicit timeouts derived from the Stripe call
    // worst case (see reservation-deposit.service) instead of the
    // 30s default a single provider call already outlives; the
    // refund handler additionally time-boxes its slice loop and
    // defers the remainder to a fresh event.
    // Round 54C: the event aggregate is the reservation the
    // enqueueing transaction acted on; a payload reservationId
    // naming a different guest's row must never redirect the
    // money movement. Every creation site sets aggregateId =
    // payload reservationId, so overriding with the aggregate is
    // a no-op for honest rows and pins poisoned ones to their
    // own aggregate (the refund idempotency-key validation then
    // also rejects a key scoped to the other reservation).
    const scoped = (event: { aggregateId: string; payload: unknown }) => ({
      ...(event.payload && typeof event.payload === 'object'
        ? (event.payload as Record<string, unknown>)
        : {}),
      reservationId: event.aggregateId,
    });
    this.outbox.registerHandler(DEPOSIT_REFUND_EVENT, async (event) => {
      await this.deposit.processDepositRefund(
        scoped(event) as DepositRefundPayload,
        { inlineBudgetMs: DEPOSIT_REFUND_INLINE_BUDGET_MS },
      );
    }, { timeoutMs: DEPOSIT_REFUND_HANDLER_TIMEOUT_MS });
    this.outbox.registerHandler(DEPOSIT_INTENT_EVENT, async (event) => {
      await this.processDepositIntent(scoped(event) as DepositIntentPayload);
    }, { timeoutMs: DEPOSIT_INTENT_HANDLER_TIMEOUT_MS });
    this.outbox.registerHandler(DEPOSIT_FORFEIT_EVENT, async (event) => {
      await this.deposit.processDepositForfeit(
        scoped(event) as { reservationId: string; amountCents: number },
      );
    }, { timeoutMs: DEPOSIT_FORFEIT_HANDLER_TIMEOUT_MS });
    if (this.jobs) {
      this.jobs.register('reservations.expire-holds', async (now) => {
        await this.expireHolds(now);
      });
    } else {
      // Shell has not exported JobsService: run our own idempotent sweep
      // so unpaid holds still release their tables.
      this.fallbackTimer = setInterval(() => {
        // Round 37C: a sweep slower than the interval must not
        // overlap itself (no advisory lock on this fallback path).
        if (this.fallbackRunning) return;
        this.fallbackRunning = true;
        void this.expireHolds()
          .catch((err: unknown) =>
            this.logger.warn(`Hold expiry sweep failed: ${String(err)}`),
          )
          .finally(() => {
            this.fallbackRunning = false;
          });
      }, 60_000);
      this.fallbackTimer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.fallbackTimer) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    // jobsInitialized stays set: outbox handlers cannot be
    // unregistered, so re-init must not register them twice.
  }

  // ---------------------------------------------------------- availability

  availability(dto: AvailabilityDto) {
    return this.queries.availability(dto);
  }

  // ---------------------------------------------------------------- create

  create(dto: CreateReservationDto | AdminCreateReservationDto, opts: { admin: boolean; actorId?: string; authorization?: string }) {
    return this.commands.create(dto, opts);
  }

  processDepositIntent(payload: DepositIntentPayload) {
    return this.deposit.processDepositIntent(payload);
  }

  /** Guest resume-payment for a PENDING hold whose intent never landed. */
  resumePayment(code: string, phone: string) {
    return this.deposit.resumePayment(code, phone);
  }

  processDepositRefund(payload: DepositRefundPayload) {
    return this.deposit.processDepositRefund(payload);
  }

  // ------------------------------------------------------- guest access

  getByCode(code: string, phone: string) {
    return this.queries.getByCode(code, phone);
  }

  cancelByCode(code: string, dto: CancelReservationDto) {
    return this.commands.cancelByCode(code, dto);
  }

  /**
   * Shared cancel path (guest + admin). See
   * ReservationsCommandsService.cancelReservation for the
   * row-lock / deposit-credit / refund semantics.
   */
  cancelReservation(
    id: string,
    opts: { reason: string; waiveForfeit: boolean; byGuest: boolean; actorId?: string },
  ) {
    return this.commands.cancelReservation(id, opts);
  }

  modifyByCode(code: string, dto: ModifyReservationDto) {
    return this.commands.modifyByCode(code, dto);
  }

  // ---------------------------------------------------------------- admin

  list(
    query: ReservationListQueryDto,
  ): Promise<
    PaginatedResult<unknown> & {
      statusCounts: Record<ReservationStatus, number>;
      coversByStatus: Record<ReservationStatus, number>;
    }
  > {
    return this.queries.list(query);
  }

  getAdmin(id: string) {
    return this.queries.getAdmin(id);
  }

  listNotes(reservationId: string, q: PaginationDto) {
    return this.queries.listNotes(reservationId, q);
  }

  addNote(
    reservationId: string,
    dto: CreateReservationNoteDto,
    actorId?: string,
  ) {
    return this.admin.addNote(reservationId, dto, actorId);
  }

  deleteNote(reservationId: string, noteId: string, actorId?: string) {
    return this.admin.deleteNote(reservationId, noteId, actorId);
  }

  update(id: string, dto: UpdateReservationDto, actorId?: string) {
    return this.admin.update(id, dto, actorId);
  }

  changeStatus(id: string, dto: ReservationStatusDto, actorId?: string) {
    return this.admin.changeStatus(id, dto, actorId);
  }

  // ----------------------------------------------------------------- jobs

  /**
   * Expire unpaid deposit holds. See
   * ReservationsAdminService.expireHolds for the CAS/staleness
   * semantics.
   */
  expireHolds(now = new Date()): Promise<{ expired: number }> {
    return this.admin.expireHolds(now);
  }
}
