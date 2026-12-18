/**
 * Staff service — the single front door other code calls for staff; it
 * passes each job to the admin, invites or context service.
 */
import {
  Injectable, Logger, OnModuleInit, Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { OutboxService } from '../../common/outbox/outbox.service';
import type { Env } from '../../config/env.schema';
import { PrismaService } from '../../database/prisma.service';
import { EmailService } from '../../integrations/email/email.service';
import type {
  AcceptStaffInviteDto, InviteStaffDto, StaffListQueryDto,
  StaffRoleName, UpdateStaffDto,
} from './staff.dto';
import { STAFF_INVITED_EVENT } from './staff-roles';
import { StaffAdminService } from './staff-admin.service';
import { StaffContextService } from './staff-context.service';
import {
  STAFF_INVITE_HANDLER_TIMEOUT_MS, StaffInvitesService,
} from './staff-invites.service';

export { STAFF_INVITE_HANDLER_TIMEOUT_MS };

// Public names that lived in this file before the round-10 split;
// re-exported so existing imports (controller, module, specs) are
// unchanged.
export {
  STAFF_INVITED_EVENT, STAFF_INVITE_TTL_MS, assertDeactivateAllowed,
  assertGrantOwnerAllowed, assertReactivateAllowed, assertRoleChangeAllowed,
  effectiveRoles,
  isStaffRoles, primaryRole,
} from './staff-roles';

/**
 * StaffService — facade over the split collaborators:
 * - StaffInvitesService: invite/resend/validate/accept and the
 *   outbox invite-mail delivery.
 * - StaffAdminService: list/detail, profile + role edits,
 *   deactivate/reactivate, roles/permissions catalogue.
 * - StaffContextService: shared row loading, owner guard, role
 *   provisioning, presentation and error mapping.
 * - staff-roles.ts: invite constants, role helpers, pure guards.
 *
 * The public API, constructor signature and lifecycle behaviour are
 * identical to the pre-split service; collaborators are composed
 * here (not Nest providers) so manual construction in specs and the
 * module wiring stay unchanged.
 */
@Injectable()
export class StaffService implements OnModuleInit {
  private readonly logger = new Logger(StaffService.name);
  private readonly outbox: OutboxService;
  private readonly invites: StaffInvitesService;
  private readonly admin: StaffAdminService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly config: ConfigService<Env, true>,
    @Optional() outbox?: OutboxService,
  ) {
    this.outbox = outbox ?? new OutboxService(prisma);
    const context = new StaffContextService();
    this.invites = new StaffInvitesService(
      prisma, email, config, this.outbox, context, this.logger,
    );
    this.admin = new StaffAdminService(prisma, context);
  }

  // Round 37C: re-init guard. Jobs register by name (overwrite),
  // but outbox handlers are fresh closures each init and dedupe
  // only by identity — a second init double-delivered every event.
  private jobsInitialized = false;

  onModuleInit(): void {
    if (this.jobsInitialized) return;
    this.jobsInitialized = true;
    // Round 42B: explicit timeout covering the full 3-attempt
    // SMTP worst case + DB margin (see staff-invites.service);
    // at the 30s default the drainer abandoned invite sends
    // mid-flight and burned outbox attempts on redelivery.
    this.outbox.registerHandler(STAFF_INVITED_EVENT, async (event) => {
      // Round 54B: forward the drain's DB-anchored nowAt for
      // the invite-expiry predicate (round 53B contract).
      // Round 55B: aggregate User is the authority (see
      // deliverInvite) — payload identity cannot redirect the
      // set-password token.
      await this.invites.deliverInvite(
        event.id, event.payload, event.nowAt, event.aggregateId,
      );
    }, { timeoutMs: STAFF_INVITE_HANDLER_TIMEOUT_MS });
  }

  list(q: StaffListQueryDto) {
    return this.admin.list(q);
  }

  detail(id: string) {
    return this.admin.detail(id);
  }

  invite(actor: AuthenticatedUser, dto: InviteStaffDto, ip?: string) {
    return this.invites.invite(actor, dto, ip);
  }

  resendInvite(actor: AuthenticatedUser, id: string, ip?: string) {
    return this.invites.resendInvite(actor, id, ip);
  }

  validateInvite(token: string) {
    return this.invites.validateInvite(token);
  }

  acceptInvite(dto: AcceptStaffInviteDto, ip?: string) {
    return this.invites.acceptInvite(dto, ip);
  }

  update(actor: AuthenticatedUser, id: string, dto: UpdateStaffDto, ip?: string) {
    return this.admin.update(actor, id, dto, ip);
  }

  updateRoles(
    actor: AuthenticatedUser,
    id: string,
    rolesInput: StaffRoleName[],
    ip?: string,
  ) {
    return this.admin.updateRoles(actor, id, rolesInput, ip);
  }

  deactivate(actor: AuthenticatedUser, id: string, ip?: string) {
    return this.admin.deactivate(actor, id, ip);
  }

  reactivate(actor: AuthenticatedUser, id: string, ip?: string) {
    return this.admin.reactivate(actor, id, ip);
  }

  rolesCatalogue() {
    return this.admin.rolesCatalogue();
  }

  permissionsCatalogue() {
    return this.admin.permissionsCatalogue();
  }
}
