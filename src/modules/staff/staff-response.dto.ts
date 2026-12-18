import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';
import {
  ROLE_NAME_VALUES,
  USER_STATUS_VALUES,
} from '../auth/dto/auth-response.dto';

/**
 * Staff response DTOs (round 24D) — OpenAPI documentation of the
 * exact shapes returned by StaffAdminService / StaffInvitesService
 * (toStaffView projection). Documentation only.
 * The set-password invite token/URL is never in any response: it
 * travels only in the outbox email (deliverInvite); responses carry
 * inviteExpiresAt / pendingInviteExpiresAt instead.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TS = '2026-12-18T00:00:00.000Z';

export const DEPARTMENT_VALUES = [
  'KITCHEN',
  'FRONT_OF_HOUSE',
  'BAR',
  'MANAGEMENT',
] as const;

/** Selected StaffProfile fields inside the staff view (STAFF_INCLUDE). */
export class StaffProfileViewDto {
  @ApiProperty({ type: 'string', nullable: true, example: 'Head host' }) jobTitle!: string | null;
  @ApiProperty({ enum: DEPARTMENT_VALUES, nullable: true, example: 'FRONT_OF_HOUSE' }) department!: (typeof DEPARTMENT_VALUES)[number] | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'EO-0042' }) employeeCode!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) locationId!: string | null;
  @ApiProperty({ example: true }) isActive!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) hiredAt!: string | null;
}

/** Staff view (toStaffView) — list items and most mutations. */
export class StaffViewDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'host@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ example: 'Alex' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Morgan' }) lastName!: string | null;
  @ApiProperty({ type: [String], enum: ROLE_NAME_VALUES, example: ['HOST'], description: 'Effective roles (UserRole rows win over the scalar role)' }) roles!: Array<(typeof ROLE_NAME_VALUES)[number]>;
  @ApiProperty({ enum: ROLE_NAME_VALUES, example: 'HOST', description: 'Highest-privilege role present' }) primaryRole!: (typeof ROLE_NAME_VALUES)[number];
  @ApiProperty({ enum: USER_STATUS_VALUES, example: 'ACTIVE' }) status!: (typeof USER_STATUS_VALUES)[number];
  @ApiProperty({ example: true }) emailVerified!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) lastLoginAt!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ format: 'date-time', example: TS }) updatedAt!: string;
  @ApiProperty({ type: StaffProfileViewDto, nullable: true, description: 'Null when the account has no staff profile row' }) staffProfile!: StaffProfileViewDto | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Expiry of the newest pending invite; null when none (the invite link itself is email-only)' }) pendingInviteExpiresAt!: string | null;
}

/** data of GET /admin/staff. */
export class StaffListResponseDto {
  @ApiProperty({ type: [StaffViewDto] }) items!: StaffViewDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/staff/:id (staff view + effective permissions). */
export class StaffDetailResponseDto extends StaffViewDto {
  @ApiProperty({ type: [String], example: ['reservations.read'], description: 'De-duplicated, sorted permission keys from role grants' }) permissions!: string[];
}

/** data of POST /admin/staff and POST /admin/staff/invite (201). */
export class StaffInviteResponseDto extends StaffViewDto {
  @ApiProperty({ format: 'date-time', example: TS, description: 'Set-password link expiry (72h); the link itself is emailed, never returned' }) inviteExpiresAt!: string;
  @ApiProperty({ example: false, description: 'True when an existing customer account was promoted instead of created' }) promotedExistingAccount!: boolean;
}

/** data of POST /admin/staff/:id/resend-invite. */
export class StaffResendInviteResponseDto extends StaffViewDto {
  @ApiProperty({ format: 'date-time', example: TS, description: 'Fresh set-password link expiry; the link itself is emailed, never returned' }) inviteExpiresAt!: string;
}

/** data of POST /admin/staff/:id/deactivate. */
export class StaffDeactivateResponseDto extends StaffViewDto {
  @ApiProperty({ type: 'integer', example: 2, description: 'Refresh sessions revoked by the deactivation' }) revokedSessionCount!: number;
}

/** data of POST /admin/staff/:id/reactivate. */
export class StaffReactivateResponseDto extends StaffViewDto {
  @ApiProperty({ example: false, description: 'True when the account returns to INVITED (never accepted) and the admin must resend the invite' }) needsInviteResend!: boolean;
}

/** One role in the roles catalogue. */
export class RoleCatalogueItemDto {
  @ApiProperty({ enum: ROLE_NAME_VALUES, example: 'HOST' }) name!: (typeof ROLE_NAME_VALUES)[number];
  @ApiProperty({ example: 'Host' }) displayName!: string;
  @ApiProperty({ example: 'Front-of-house host' }) description!: string;
  @ApiProperty({ example: true }) isSystem!: boolean;
  @ApiProperty({ example: true, description: 'False only for CUSTOMER' }) assignableToStaff!: boolean;
  @ApiProperty({ type: [String], example: ['reservations.read'], description: 'Sorted permission keys (DB grants, code catalogue fallback before seeding)' }) permissions!: string[];
  @ApiProperty({ type: 'integer', example: 3, description: 'ACTIVE users holding this role' }) activeUserCount!: number;
}

/** data of GET /admin/roles (no pagination meta — full catalogue). */
export class RolesCatalogueResponseDto {
  @ApiProperty({ type: [RoleCatalogueItemDto] }) items!: RoleCatalogueItemDto[];
}

/** One permission in the permissions catalogue. */
export class PermissionCatalogueItemDto {
  @ApiProperty({ example: 'reservations.read' }) key!: string;
  @ApiProperty({ example: 'reservations', description: 'Key up to the last dot' }) resource!: string;
  @ApiProperty({ example: 'read', description: 'Key after the last dot' }) action!: string;
  @ApiProperty({ type: [String], enum: ROLE_NAME_VALUES, example: ['OWNER', 'HOST'], description: 'Roles granting this permission' }) roles!: Array<(typeof ROLE_NAME_VALUES)[number]>;
}

/** data of GET /admin/permissions (no pagination meta — full catalogue). */
export class PermissionsCatalogueResponseDto {
  @ApiProperty({ type: [PermissionCatalogueItemDto] }) items!: PermissionCatalogueItemDto[];
}

/** data of POST /public/staff-invites/validate. */
export class ValidateStaffInviteResponseDto {
  @ApiProperty({ format: 'email', example: 'host@example.com' }) email!: string;
  @ApiProperty({ example: 'Alex' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Morgan' }) lastName!: string | null;
  @ApiProperty({ type: [String], enum: ROLE_NAME_VALUES, example: ['HOST'], description: 'Staff roles only (CUSTOMER filtered out)' }) roles!: Array<(typeof ROLE_NAME_VALUES)[number]>;
  @ApiProperty({ format: 'date-time', example: TS }) expiresAt!: string;
}

/** data of POST /public/staff-invites/accept. */
export class AcceptStaffInviteResponseDto {
  @ApiProperty({ example: 'Staff account activated. Log in with your new password.' }) message!: string;
  @ApiProperty({ format: 'email', example: 'host@example.com' }) email!: string;
  @ApiProperty({ type: [String], enum: ROLE_NAME_VALUES, example: ['HOST'] }) roles!: Array<(typeof ROLE_NAME_VALUES)[number]>;
}
