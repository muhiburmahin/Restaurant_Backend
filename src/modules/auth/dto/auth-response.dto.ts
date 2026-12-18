import { ApiProperty } from '@nestjs/swagger';

/**
 * Auth response DTOs (round 21B) — OpenAPI documentation of the exact
 * presenter output in auth-session.ts (PublicUser / AuthTokens).
 * Documentation only; nothing here runs at request time.
 *
 * Enum values mirror prisma/schema.prisma (RoleName / UserStatus);
 * they are spelled out instead of imported so the DTO file stays free
 * of a Prisma-client dependency, matching payments.dto.ts style.
 */

export const ROLE_NAME_VALUES = [
  'OWNER',
  'ADMIN',
  'MANAGER',
  'HOST',
  'KITCHEN',
  'STAFF',
  'CUSTOMER',
] as const;

export const USER_STATUS_VALUES = [
  'ACTIVE',
  'INVITED',
  'SUSPENDED',
  'DEACTIVATED',
] as const;

/** data of GET /auth/me and PATCH /auth/me (toPublicUser projection). */
export class PublicUserDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  id!: string;

  @ApiProperty({ format: 'email', example: 'guest@example.com' })
  email!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: '+12125550123',
    description: 'Null when the account has no phone on file',
  })
  phone!: string | null;

  @ApiProperty({ example: 'Alex' })
  firstName!: string;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'Morgan',
    description: 'Null when not provided at registration',
  })
  lastName!: string | null;

  @ApiProperty({
    enum: ROLE_NAME_VALUES,
    example: 'CUSTOMER',
    description:
      'Effective primary role: the stored role when it is among roles, ' +
      'otherwise the first assigned role',
  })
  role!: (typeof ROLE_NAME_VALUES)[number];

  @ApiProperty({
    type: [String],
    enum: ROLE_NAME_VALUES,
    example: ['CUSTOMER'],
    description:
      'All assigned roles (UserRole rows are authoritative; falls back ' +
      'to [role] when no rows exist). Never empty.',
  })
  roles!: Array<(typeof ROLE_NAME_VALUES)[number]>;

  @ApiProperty({
    type: [String],
    example: [],
    description:
      'De-duplicated permission keys granted via roles (e.g. ' +
      '"payments.read"). Empty for plain customers; derived from role ' +
      'assignments, so the set is data-driven, not a closed enum.',
  })
  permissions!: string[];

  @ApiProperty({ enum: USER_STATUS_VALUES, example: 'ACTIVE' })
  status!: (typeof USER_STATUS_VALUES)[number];

  @ApiProperty({
    example: true,
    description: 'True once the email-verification link was used',
  })
  emailVerified!: boolean;

  @ApiProperty({ format: 'date-time', example: '2026-12-18T00:00:00.000Z' })
  createdAt!: string;
}

/**
 * Token pair issued by register/login (nested under `tokens`) and
 * returned directly as `data` by POST /auth/refresh.
 */
export class AuthTokensDto {
  @ApiProperty({
    description: 'Short-lived JWT access token; send as Authorization: Bearer <token>',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example.signature',
  })
  accessToken!: string;

  @ApiProperty({
    description:
      'Opaque refresh token. Single-use: every refresh rotates it and ' +
      'reusing an old one revokes the whole session family.',
    example: 'rt_example_opaque_token_value',
  })
  refreshToken!: string;

  @ApiProperty({ enum: ['Bearer'], example: 'Bearer' })
  tokenType!: 'Bearer';

  @ApiProperty({
    example: '15m',
    description:
      'Access-token lifetime as a duration string exactly as configured ' +
      '(JWT_ACCESS_EXPIRES_IN, e.g. "900s" / "15m" / "1h", capped at 1h) ' +
      '— NOT seconds. Parse the unit suffix.',
  })
  expiresIn!: string;
}

/** data of POST /auth/register (201) and POST /auth/login (200). */
export class AuthSessionResponseDto {
  @ApiProperty({ type: PublicUserDto })
  user!: PublicUserDto;

  @ApiProperty({ type: AuthTokensDto })
  tokens!: AuthTokensDto;
}

/**
 * data of POST /auth/forgot-password, /auth/reset-password,
 * /auth/verify-email, /auth/resend-verification and
 * /auth/change-password. Message only — the reset/verification
 * token URLs travel exclusively in the email body, never in any
 * API response (forgot-password is deliberately identical whether
 * or not the account exists).
 */
export class AuthMessageResponseDto {
  @ApiProperty({
    example:
      'If an account exists for that email, a password-reset link has been sent.',
    description: 'Human-readable outcome; exact wording varies per endpoint',
  })
  message!: string;
}

/** data of POST /auth/logout. */
export class LogoutResponseDto {
  @ApiProperty({ enum: [true], example: true })
  loggedOut!: true;
}

/** data of DELETE /auth/me (identity anonymized, sessions revoked). */
export class DeleteAccountResponseDto {
  @ApiProperty({ enum: [true], example: true })
  deleted!: true;

  @ApiProperty({ enum: [true], example: true })
  anonymized!: true;

  @ApiProperty({
    example:
      'Your account has been deleted and you have been signed out everywhere.',
  })
  message!: string;
}
