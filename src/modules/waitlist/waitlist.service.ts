/**
 * Waitlist service — the front door for the waitlist: guests join, claim a
 * freed table, extend or leave; staff manage the list.
 */
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { JobsService } from '../../common/jobs/jobs.service';
import type { PaginatedResult } from '../../common/dto/pagination.dto';
import type { JoinWaitlistDto, WaitlistListQueryDto } from './waitlist.dto';
import { WaitlistContext } from './waitlist-context';
import { WaitlistGuest } from './waitlist-guest';
import { WaitlistAdmin } from './waitlist-admin';

export { WAITLIST_STALE_HOURS, quotedWait } from './waitlist-context';

/**
 * WaitlistService — facade over the round-11 split collaborators:
 * - WaitlistContext: location/policy, position, serialization,
 *   guest verification, row-locked transitions.
 * - WaitlistGuest: join / lookup / claim / extend / leave.
 * - WaitlistAdmin: list / notify / seat / remove / expire(+sweep).
 *
 * Queue semantics (see WaitlistContext): position from joinedAt order
 * among active, non-stale entries; guest endpoints require the joining
 * phone; notify binds a fitting free table under a per-location lock.
 * Public API, constructor and lifecycle are identical to the pre-split
 * service; collaborators share the same Prisma/Outbox instances and
 * logger, so transaction/lock behaviour is preserved exactly.
 */
@Injectable()
export class WaitlistService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WaitlistService.name);
  private readonly outbox: OutboxService;
  private readonly guest: WaitlistGuest;
  private readonly admin: WaitlistAdmin;
  private fallbackTimer: NodeJS.Timeout | null = null;
  private fallbackRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() outbox?: OutboxService,
    @Optional() private readonly jobs?: JobsService,
  ) {
    this.outbox = outbox ?? new OutboxService(prisma);
    const context = new WaitlistContext(prisma);
    this.guest = new WaitlistGuest(prisma, context);
    this.admin = new WaitlistAdmin(prisma, this.outbox, context, this.logger);
  }

  // Round 37C: re-init guard. Jobs register by name (overwrite),
  // but outbox handlers are fresh closures each init and dedupe
  // only by identity — a second init double-delivered every event.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    if (this.jobs) {
      this.jobs.register('waitlist.expire', async (now) => {
        await this.expireStale(now);
      });
    } else {
      this.fallbackTimer = setInterval(() => {
        // Round 37C: a sweep slower than the interval must not
        // overlap itself (no advisory lock on this fallback path).
        if (this.fallbackRunning) return;
        this.fallbackRunning = true;
        void this.expireStale()
          .catch((err: unknown) =>
            this.logger.warn(`Waitlist expiry sweep failed: ${String(err)}`),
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
    // Allow a destroy -> init cycle to register again.
    this.jobsInitialized = false;
  }

  // Delegates: public API unchanged; implementation lives in the
  // guest / admin collaborators wired above.

  async join(dto: JoinWaitlistDto) {
    return this.guest.join(dto);
  }

  async getByCode(code: string, phone: string) {
    return this.guest.getByCode(code, phone);
  }

  async claim(code: string, phone: string) {
    return this.guest.claim(code, phone);
  }

  async extend(code: string, phone: string) {
    return this.guest.extend(code, phone);
  }

  async leave(code: string, phone: string) {
    return this.guest.leave(code, phone);
  }

  async list(query: WaitlistListQueryDto): Promise<PaginatedResult<unknown>> {
    return this.admin.list(query);
  }

  async notify(id: string, tableId?: string, actorId?: string) {
    return this.admin.notify(id, tableId, actorId);
  }

  async seat(id: string, tableId?: string, actorId?: string) {
    return this.admin.seat(id, tableId, actorId);
  }

  async remove(id: string, reason?: string, actorId?: string) {
    return this.admin.remove(id, reason, actorId);
  }

  async expire(id: string, actorId?: string) {
    return this.admin.expire(id, actorId);
  }

  async expireStale(now = new Date()): Promise<{ expired: number }> {
    return this.admin.expireStale(now);
  }
}
