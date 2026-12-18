/**
 * Staff invites service — invites new staff by email and lets them accept
 * the invite and set up their account.
 */
import { HttpStatus, type Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { restaurantName } from '../../config/brand';
import type { Env } from '../../config/env.schema';
import { AppError, ErrorCodes } from '../../common/errors/app-error';
import { OutboxService } from '../../common/outbox/outbox.service';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { PrismaService } from '../../database/prisma.service';
import {
  EMAIL_SEND_WORST_CASE_MS, EmailService,
} from '../../integrations/email/email.service';
import { validationError, writeAudit } from '../audit-logs/shared.util';
import { greetingName } from '../auth/auth-email-tokens';
import { hashPassword } from '../auth/password.util';
import { generateOpaqueToken, hashToken } from '../auth/token.util';
import {
  requestedRoles,
  type AcceptStaffInviteDto, type InviteStaffDto, type StaffRoleName,
} from './staff.dto';
import {
  STAFF_INVITED_EVENT, STAFF_INVITE_TTL_MS, assertGrantOwnerAllowed,
  effectiveRoles, isStaffRoles, primaryRole,
} from './staff-roles';
import { StaffContextService } from './staff-context.service';

/**
 * Round 42B handler-timeout alignment. Unlike notifications
 * (round 41B) and gift cards, a failed invite mail creates NO
 * flush/resend retry row: the only durable retry is the outbox
 * event itself (5 attempts, 1m/2m/4m/8m backoff, token retained
 * in the payload until stripInviteToken runs after a successful
 * send). Capping the handler path to one SMTP attempt would cut
 * total tries from 15 to 5 and shorten SMTP-outage tolerance
 * for no benefit — a single email's full 3-attempt worst case
 * fits every budget once the handler timeout covers it:
 * EMAIL_SEND_WORST_CASE_MS (~121s) + 30s DB margin (pending
 * lookup + token strip) = ~151s, inside the outbox deliver
 * budget (claim stale 10m - 1m), with the 5m outbox stage cap
 * + 151s overshoot still inside the 8m tick budget, and far
 * inside the 10m claim stale window so the drainer no longer
 * abandons the handler mid-send at the default 30s and
 * redelivers alongside the still-running original. (That
 * duplicate was benign — same token, pending check, strip on
 * success — but it burned outbox attempts.) So: keep the full
 * attempt budget, register the explicit timeout.
 */
export const STAFF_INVITE_HANDLER_TIMEOUT_MS =
  EMAIL_SEND_WORST_CASE_MS + 30_000;

/**
 * Staff invitations: invite/resend/validate/accept and the outbox
 * invite-mail delivery. Composed by StaffService.
 */
export class StaffInvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly config: ConfigService<Env, true>,
    private readonly outbox: OutboxService,
    private readonly context: StaffContextService,
    private readonly logger: Logger,
  ) {}

  /**
   * Round 56B: DB-clock authority for the invite lifecycle.
   * expiresAt was stamped on the inviting instance's clock,
   * judged at delivery/expiry-job time on the DB-anchored clock
   * (54B), and judged again at validate/accept on the accepting
   * instance's clock — three estimates of one instant. Skew
   * could therefore accept an invite already past expiry in
   * the DB domain (instance behind, expiry job not yet ticked)
   * or reject one still live there (instance ahead). Creation,
   * validate and the accept CAS now all read DB now() — inside
   * the transaction where one exists, so PG now() is the
   * transaction timestamp the writes commit under. A missing
   * $queryRaw / invalid dbNow is a spec double only (the Prisma
   * client always provides it; same fallback as the jobs tick);
   * a query failure propagates and fails closed.
   */
  private async dbNow(client: {
    $queryRaw?: unknown;
  }): Promise<Date> {
    if (typeof client.$queryRaw !== 'function') return new Date();
    const rows = await (client.$queryRaw as (
      strings: TemplateStringsArray,
    ) => Promise<Array<{ dbNow?: Date | string }>>)`SELECT now() AS "dbNow"`;
    const raw = rows[0]?.dbNow;
    const parsed = raw instanceof Date
      ? raw
      : typeof raw === 'string'
        ? new Date(raw)
        : null;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date();
  }

  // ------------------------------------------------------------ invite mail
  /**
   * Outbox handler: the ONLY place the plaintext set-password token is
   * read back. It goes into the email body and is then stripped from the
   * stored outbox payload, so a delivered invite leaves no usable token
   * at rest. Never logged here (EmailService stub-logs bodies only
   * outside production, same as password-reset mail).
   */
  async deliverInvite(
    eventId: string,
    payload: unknown,
    // Round 54B: advancing DB-anchored now from the outbox
    // handler context (OutboxHandler.nowAt, round 53B); the
    // pending-invite expiry predicate below reads it. Direct
    // callers (specs) omit it and keep the instance clock.
    nowAt?: () => Date,
    // Round 55B: the drain passes the event aggregate (the User
    // the invite transaction created/promoted; both creation
    // sites set aggregateId = userId). When present it is the
    // authority: payload userId/email/firstName are ignored, so
    // a poisoned payload cannot redirect the set-password token
    // — a staff-account credential — to another mailbox, and the
    // pending Invitation must belong to that user's email.
    // Direct callers (specs) omit it and keep the legacy payload
    // contract below.
    aggregateUserId?: string,
  ): Promise<void> {
    const p = (payload ?? {}) as Record<string, unknown>;
    const token = typeof p.token === 'string' ? p.token : '';
    // Round 53C: creation payloads no longer carry email/firstName;
    // derive them from the User row. The token cannot derive:
    // Invitation stores only its hash, so it stays payload
    // linkage by design, bound to the aggregate user here.
    let to = aggregateUserId
      ? ''
      : typeof p.email === 'string' ? p.email : '';
    let firstNameRaw = aggregateUserId
      ? ''
      : typeof p.firstName === 'string' ? p.firstName : '';
    const userId = aggregateUserId
      ?? (typeof p.userId === 'string' ? p.userId : undefined);
    if ((!to || !firstNameRaw) && userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, firstName: true, deletedAt: true },
      });
      if (user && !user.deletedAt) {
        to = to || user.email;
        firstNameRaw = firstNameRaw || user.firstName;
      }
    }
    if (!to || !token) {
      // Nothing deliverable (e.g. token already stripped, or the
      // invitee row is gone/anonymized); do not retry. Strip any
      // surviving plaintext token so it does not sit at rest.
      this.logger.warn(`Staff invite event ${eventId} has no recipient/token; skipping.`);
      if (token) await this.stripInviteToken(eventId, p);
      return;
    }
    // Round 37C: a late drain must not mail a revoked/expired/
    // already-accepted invite (resend revokes the old token; the
    // old event may still be queued). Strip the token and ack.
    // Round 54B: expiry judged on the anchored nowAt when the
    // drain supplied one — expiresAt was stamped by the inviting
    // instance, but the 72h window is a business instant: an
    // instance ahead of the DB refused (and stripped the token
    // of) an invite still live on the DB clock, and one behind
    // mailed a set-password link already dead there, which then
    // failed at accept. Read at the predicate, not entry, so
    // elapsed handler time counts (advancing anchor).
    const invitation = await this.prisma.invitation.findFirst({
      where: {
        tokenHash: hashToken(token),
        status: 'PENDING',
        expiresAt: { gt: nowAt?.() ?? new Date() },
      },
      select: { id: true, email: true },
    });
    // Round 55B: the token must be the aggregate user's own
    // pending invitation — a token minted for another invitee
    // (payload swapped between events) is stripped, never mailed
    // to this user, and this user's token is never mailed under
    // another aggregate. (email is always selected in prod; the
    // typeof guard keeps pre-55B spec doubles working.)
    if (
      invitation && aggregateUserId
      && typeof invitation.email === 'string'
      && invitation.email !== to
    ) {
      this.logger.warn(
        `Staff invite event ${eventId} token does not belong to the aggregate user; skipping mail.`,
      );
      await this.stripInviteToken(eventId, p);
      return;
    }
    if (!invitation) {
      this.logger.warn(
        `Staff invite event ${eventId} is no longer pending; skipping mail.`,
      );
      await this.stripInviteToken(eventId, p);
      return;
    }
    // Round 17B: greeting sanitised like auth mail (no line injection).
    const firstName = firstNameRaw ? greetingName(firstNameRaw) : 'there';
    const base = this.config.get('FRONTEND_URL', { infer: true }) ?? '';
    // Round 42B: deliberately NO maxAttempts cap (see
    // STAFF_INVITE_HANDLER_TIMEOUT_MS) — no retry row exists
    // behind this send, and the registered handler timeout
    // covers the full 3-attempt worst case. A throw leaves the
    // token unstripped so outbox redelivery can resend.
    await this.email.send({
      to,
      subject: `You have been invited to the ${restaurantName()} team`,
      text:
        `Hi ${firstName},\n\n` +
        `You have been invited to join the ${restaurantName()} team. ` +
        'Set your password within 72 hours to activate your staff account:\n' +
        `${base}/staff/accept-invite?token=${token}\n\n` +
        'If you were not expecting this invitation, ignore this email.',
    });
    await this.stripInviteToken(eventId, p);
  }

  /**
   * Strip the plaintext token from the stored payload WITHOUT
   * bumping `updatedAt` (round 37C): the drainer's claim fence is
   * (id, PROCESSING, updatedAt = claim stamp), and a Prisma update
   * here moved updatedAt, so every invite delivery failed its
   * completion CAS, sat PROCESSING for the 10-minute stale window,
   * then redelivered as a token-less skip. Raw SQL does not touch
   * the @updatedAt column.
   */
  private async stripInviteToken(
    eventId: string,
    p: Record<string, unknown>,
  ): Promise<void> {
    const { token: _stripped, ...rest } = p;
    const payload = JSON.stringify({ ...rest, tokenDelivered: true });
    await this.prisma.$executeRaw`
      UPDATE "OutboxEvent"
      SET "payload" = ${payload}::jsonb
      WHERE "id" = ${eventId}`;
  }

  // ----------------------------------------------------------------- invite
  async invite(actor: AuthenticatedUser, dto: InviteStaffDto, ip?: string) {
    const roles = requestedRoles(dto);
    if (roles.length === 0) {
      throw validationError('roles is required: provide at least one staff role.', 'roles');
    }
    assertGrantOwnerAllowed(actor.roles, roles);
    const email = dto.email.trim().toLowerCase();
    // Unusable random password until the invitee sets their own via the
    // emailed token; the plaintext is generated and discarded here.
    const scrambledHash = await hashPassword(generateOpaqueToken());
    const token = generateOpaqueToken();

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // Round 56B: expiry stamped in the DB clock domain the
        // delivery handler, expiry job and accept check judge.
        const expiresAt = new Date(
          (await this.dbNow(tx)).getTime() + STAFF_INVITE_TTL_MS,
        );
        if (dto.locationId) {
          const location = await tx.location.findFirst({
            where: { id: dto.locationId, deletedAt: null },
            select: { id: true },
          });
          if (!location) {
            throw validationError('locationId does not match an existing location.', 'locationId');
          }
        }
        const existing = await tx.user.findUnique({
          where: { email },
          include: { userRoles: { include: { role: { select: { name: true } } } } },
        });
        if (existing?.deletedAt) {
          throw AppError.conflict(
            'An account with this email was deleted. Use a different email or restore the account first.',
          );
        }
        if (existing && existing.status === 'DEACTIVATED') {
          // Round-11: promotion would resurrect a deactivated account
          // (INVITED -> ACTIVE on accept) without a reactivation step.
          throw AppError.conflict(
            'This account is deactivated. Reactivate it before inviting it to the team.',
          );
        }
        if (existing && (existing.status === 'SUSPENDED' || existing.suspendedAt)) {
          throw AppError.conflict(
            'This account is suspended. Lift the suspension before inviting it to the team.',
          );
        }
        if (existing && isStaffRoles(effectiveRoles(existing))) {
          throw AppError.conflict(
            `This email already belongs to a staff member (${effectiveRoles(existing).join(', ')}, status ${existing.status}). Edit their roles instead of inviting again.`,
          );
        }
        if (dto.phone) {
          const phoneOwner = await tx.user.findUnique({
            where: { phone: dto.phone },
            select: { id: true },
          });
          if (phoneOwner && phoneOwner.id !== existing?.id) {
            throw AppError.conflict('An account with this phone number already exists.');
          }
        }
        if (dto.employeeCode) {
          const codeOwner = await tx.staffProfile.findUnique({
            where: { employeeCode: dto.employeeCode },
            select: { userId: true },
          });
          if (codeOwner && codeOwner.userId !== existing?.id) {
            throw AppError.conflict('employeeCode is already assigned to another staff member.');
          }
        }

        const roleIds = await this.context.ensureRoles(tx, roles);
        const primary = primaryRole(roles);
        const profileData = {
          jobTitle: dto.jobTitle ?? null,
          department: dto.department ?? null,
          locationId: dto.locationId ?? null,
          employeeCode: dto.employeeCode ?? null,
          isActive: true,
        };

        let userId: string;
        const promoted = Boolean(existing);
        if (existing) {
          // Promoting a customer: scramble the known password and park the
          // account in INVITED so staff access only becomes usable once
          // the mailbox owner accepts and sets a new password.
          userId = existing.id;
          await tx.user.update({
            where: { id: userId },
            data: {
              firstName: dto.firstName.trim(),
              lastName: dto.lastName?.trim() ?? existing.lastName,
              phone: dto.phone ?? existing.phone,
              passwordHash: scrambledHash,
              passwordChangedAt: new Date(),
              role: primary,
              status: 'INVITED',
              failedLoginCount: 0,
              lockedUntil: null,
            },
          });
          await tx.userRole.deleteMany({ where: { userId } });
          await tx.authSession.updateMany({
            where: { userId, revokedAt: null },
            data: { revokedAt: new Date(), revokedReason: 'staff-invite-promotion' },
          });
          // Round 17B: kill every other outstanding credential from the
          // customer era. A password-reset link issued before promotion
          // otherwise survived and could set a staff password without
          // accepting the invite; same for verification links and the
          // legacy refresh-token table (deactivate already did all).
          await tx.refreshToken.updateMany({
            where: { userId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          await tx.passwordResetToken.updateMany({
            where: { userId, usedAt: null },
            data: { usedAt: new Date() },
          });
          await tx.emailVerificationToken.updateMany({
            where: { userId, usedAt: null },
            data: { usedAt: new Date() },
          });
          await tx.staffProfile.upsert({
            where: { userId },
            update: profileData,
            create: { userId, ...profileData },
          });
        } else {
          const created = await tx.user.create({
            data: {
              email,
              phone: dto.phone ?? null,
              passwordHash: scrambledHash,
              passwordChangedAt: new Date(),
              firstName: dto.firstName.trim(),
              lastName: dto.lastName?.trim() ?? null,
              role: primary,
              status: 'INVITED',
              staffProfile: { create: profileData },
            },
          });
          userId = created.id;
        }
        await tx.userRole.createMany({
          data: roles.map((name) => ({
            userId,
            roleId: roleIds.get(name)!,
            assignedById: actor.id,
          })),
        });

        await tx.invitation.updateMany({
          where: { email, status: 'PENDING' },
          data: { status: 'REVOKED', revokedAt: new Date() },
        });
        await tx.invitation.create({
          data: {
            email,
            roleId: roleIds.get(primary) ?? null,
            roleName: primary,
            tokenHash: hashToken(token),
            invitedById: actor.id,
            expiresAt,
          },
        });
        // Round 53C: email/firstName derive from the User row
        // at delivery. The token stays — Invitation stores only
        // its hash, so this payload is the sole plaintext copy
        // until stripInviteToken runs after delivery/skip.
        await this.outbox.enqueue(tx, {
          aggregateType: 'User',
          aggregateId: userId,
          eventType: STAFF_INVITED_EVENT,
          payload: {
            userId,
            roles,
            token,
            expiresAt: expiresAt.toISOString(),
            invitedById: actor.id,
          },
        });
        const view = this.context.toStaffView(await this.context.loadStaff(tx, userId));
        await writeAudit(tx, {
          actorId: actor.id,
          action: promoted ? 'staff.promote' : 'staff.invite',
          entityType: 'User',
          entityId: userId,
          before: existing
            ? { email, roles: effectiveRoles(existing), status: existing.status }
            : undefined,
          after: { email, roles, status: 'INVITED', inviteExpiresAt: expiresAt },
          ipAddress: ip ?? null,
        });
        return { view, promoted, expiresAt };
      });
      return {
        ...result.view,
        inviteExpiresAt: result.expiresAt,
        promotedExistingAccount: result.promoted,
      };
    } catch (err) {
      throw this.context.mapUniqueViolation(err);
    }
  }

  async resendInvite(actor: AuthenticatedUser, id: string, ip?: string) {
    const token = generateOpaqueToken();
    const { view, expiresAt } = await this.prisma.$transaction(async (tx) => {
      // Round 56B: DB-domain expiry stamp (see dbNow).
      const expiresAt = new Date(
        (await this.dbNow(tx)).getTime() + STAFF_INVITE_TTL_MS,
      );
      const user = await this.context.loadStaff(tx, id);
      if (user.status !== 'INVITED') {
        throw AppError.conflict(
          `Only an INVITED staff member can be re-invited; this account is ${user.status}.`,
        );
      }
      const roles = effectiveRoles(user).filter(
        (r): r is StaffRoleName => r !== 'CUSTOMER',
      );
      // Round-11: re-issuing a set-password link for an OWNER account
      // is an owner-grant-equivalent action.
      assertGrantOwnerAllowed(actor.roles, roles);
      const primary = primaryRole(roles);
      const roleIds = await this.context.ensureRoles(tx, [primary]);
      await tx.invitation.updateMany({
        where: { email: user.email, status: 'PENDING' },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await tx.invitation.create({
        data: {
          email: user.email,
          roleId: roleIds.get(primary) ?? null,
          roleName: primary,
          tokenHash: hashToken(token),
          invitedById: actor.id,
          expiresAt,
        },
      });
      await this.outbox.enqueue(tx, {
        aggregateType: 'User',
        aggregateId: user.id,
        eventType: STAFF_INVITED_EVENT,
        payload: {
          userId: user.id,
          roles,
          token,
          expiresAt: expiresAt.toISOString(),
          invitedById: actor.id,
        },
      });
      await writeAudit(tx, {
        actorId: actor.id,
        action: 'staff.invite_resend',
        entityType: 'User',
        entityId: user.id,
        after: { email: user.email, roles, inviteExpiresAt: expiresAt },
        ipAddress: ip ?? null,
      });
      return {
        view: this.context.toStaffView(
          await this.context.loadStaff(tx, user.id),
        ),
        expiresAt,
      };
    });
    return { ...view, inviteExpiresAt: expiresAt };
  }

  // --------------------------------------------------------- accept (public)
  async validateInvite(token: string) {
    const { invitation, user } = await this.loadInvite(token);
    return {
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      roles: effectiveRoles(user).filter((r) => r !== 'CUSTOMER'),
      expiresAt: invitation.expiresAt,
    };
  }

  async acceptInvite(dto: AcceptStaffInviteDto, ip?: string) {
    const { invitation, user } = await this.loadInvite(dto.token);
    const passwordHash = await hashPassword(dto.password);
    const roles = effectiveRoles(user).filter((r) => r !== 'CUSTOMER');
    await this.prisma.$transaction(async (tx) => {
      // Single-use CAS claim: exactly one concurrent accept wins.
      // Round 56B: expiry predicate on DB now() (transaction
      // timestamp), the domain expiresAt is stamped and the
      // expiry job judges in — not this instance's clock.
      const claimed = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          status: 'PENDING',
          expiresAt: { gt: await this.dbNow(tx) },
        },
        data: { status: 'ACCEPTED', acceptedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new AppError(
          ErrorCodes.TOKEN_INVALID,
          'This invitation link is invalid or has already been used.',
          HttpStatus.BAD_REQUEST,
        );
      }
      // Round-11 CAS: only an account still INVITED (not suspended /
      // deactivated / deleted between loadInvite and this transaction,
      // and not already activated) may be activated by the token.
      // Optional names may arrive as null (@IsOptional semantics) —
      // null means "keep the admin-entered name", never a crash.
      const activated = await tx.user.updateMany({
        where: {
          id: user.id,
          status: 'INVITED',
          suspendedAt: null,
          deletedAt: null,
        },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          status: 'ACTIVE',
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
          ...(dto.firstName != null
            ? { firstName: dto.firstName.trim() }
            : {}),
          ...(dto.lastName != null
            ? { lastName: dto.lastName.trim() }
            : {}),
        },
      });
      if (activated.count !== 1) {
        throw new AppError(
          ErrorCodes.TOKEN_INVALID,
          'This invitation link is invalid or has already been used.',
          HttpStatus.BAD_REQUEST,
        );
      }
      await tx.authSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'staff-invite-accepted' },
      });
      // Round 18A: legacy refreshToken rows too (deactivate and
      // promotion already revoke them; accept did not, so a
      // pre-promotion customer refresh token survived into staff).
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.emailVerificationToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await writeAudit(tx, {
        actorId: user.id,
        action: 'staff.invite_accept',
        entityType: 'User',
        entityId: user.id,
        after: { email: user.email, roles, status: 'ACTIVE' },
        ipAddress: ip ?? null,
      });
    });
    return {
      message: 'Staff account activated. Log in with your new password.',
      email: user.email,
      roles,
    };
  }

  private async loadInvite(token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!invitation || invitation.status !== 'PENDING') {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'This invitation link is invalid or has already been used.',
        HttpStatus.BAD_REQUEST,
      );
    }
    // Round 56B: DB-domain expiry judgement (see dbNow).
    if (invitation.expiresAt <= await this.dbNow(this.prisma)) {
      throw new AppError(
        ErrorCodes.TOKEN_EXPIRED,
        'This invitation link has expired. Ask an admin to resend the invitation.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const user = await this.prisma.user.findFirst({
      where: { email: invitation.email, deletedAt: null },
      include: { userRoles: { include: { role: { select: { name: true } } } } },
    });
    if (
      !user ||
      // Round-11: an invite token only ever activates an INVITED
      // account. An ACTIVE account with a stray pending invitation
      // (role edits, reactivation) must not have its password reset
      // by whoever holds the old link.
      user.status !== 'INVITED' ||
      user.suspendedAt ||
      !isStaffRoles(effectiveRoles(user))
    ) {
      throw new AppError(
        ErrorCodes.TOKEN_INVALID,
        'This invitation link is invalid or has already been used.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return { invitation, user };
  }
}
