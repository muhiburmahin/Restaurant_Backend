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
