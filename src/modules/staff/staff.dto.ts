import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { Department, RoleName, UserStatus } from '@prisma/client';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { ROLE_NAMES } from '../auth/permissions';

/** Staff roles are every catalogue role except CUSTOMER (own-account only). */
export const STAFF_ROLE_NAMES = ROLE_NAMES.filter(
  (r): r is Exclude<(typeof ROLE_NAMES)[number], 'CUSTOMER'> => r !== 'CUSTOMER',
);
export type StaffRoleName = (typeof STAFF_ROLE_NAMES)[number];

export const USER_STATUSES = [
  'ACTIVE',
  'INVITED',
  'SUSPENDED',
  'DEACTIVATED',
] as const satisfies readonly UserStatus[];

export const DEPARTMENTS = [
  'KITCHEN',
  'FRONT_OF_HOUSE',
  'BAR',
  'MANAGEMENT',
] as const satisfies readonly Department[];

const Trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const TrimLower = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );
const Phone = () =>
  Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const v = value.trim().replace(/[\s()-]/g, '');
    return v === '' ? undefined : v;
  });
const PHONE_RE = /^\+?[0-9]{7,15}$/;
const PHONE_MSG = 'phone must be 7-15 digits, optionally starting with +';

const PasswordRules = (field: string) => (target: object, key: string) => {
  IsString()(target, key);
  MinLength(8, { message: `${field} must be at least 8 characters` })(target, key);
  MaxLength(128, { message: `${field} must be at most 128 characters` })(target, key);
  Matches(/[a-zA-Z]/, { message: `${field} must contain a letter` })(target, key);
  Matches(/[0-9]/, { message: `${field} must contain a number` })(target, key);
};

export class StaffListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: STAFF_ROLE_NAMES, description: 'Filter by effective staff role' })
  @IsOptional()
  @IsEnum(STAFF_ROLE_NAMES, {
    message: `role must be one of: ${STAFF_ROLE_NAMES.join(', ')}`,
  })
  role?: StaffRoleName;

  @ApiPropertyOptional({ enum: USER_STATUSES })
  @IsOptional()
  @IsEnum(USER_STATUSES, {
    message: `status must be one of: ${USER_STATUSES.join(', ')}`,
  })
  status?: UserStatus;
}

export class InviteStaffDto {
  @ApiProperty({ format: 'email', example: 'host@example.com' })
  @TrimLower()
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254, { message: 'email must be at most 254 characters' })
  email!: string;

  @ApiProperty({ example: 'Alex' })
  @Trim()
  @IsString()
  @MinLength(1, { message: 'firstName is required' })
  @MaxLength(80, { message: 'firstName must be at most 80 characters' })
  firstName!: string;

  @ApiPropertyOptional({ example: 'Morgan' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'lastName must be at most 80 characters' })
  lastName?: string;

  @ApiPropertyOptional({ example: '+12125550123' })
  @Phone()
  @IsOptional()
  @IsString()
  @MaxLength(20, { message: 'phone must be at most 20 characters' })
  @Matches(PHONE_RE, { message: PHONE_MSG })
  phone?: string;

  @ApiPropertyOptional({
    enum: STAFF_ROLE_NAMES,
    isArray: true,
    example: ['HOST'],
    description: 'Staff roles to grant. Provide roles or role (roles wins).',
  })
  @IsOptional()
  @IsArray({ message: 'roles must be an array of role names' })
  @ArrayMinSize(1, { message: 'roles must contain at least one staff role' })
  @ArrayMaxSize(STAFF_ROLE_NAMES.length)
  @IsEnum(STAFF_ROLE_NAMES, {
    each: true,
    message: `each role must be one of: ${STAFF_ROLE_NAMES.join(', ')}`,
  })
  roles?: StaffRoleName[];

  @ApiPropertyOptional({ enum: STAFF_ROLE_NAMES, example: 'HOST' })
  @IsOptional()
  @IsEnum(STAFF_ROLE_NAMES, {
    message: `role must be one of: ${STAFF_ROLE_NAMES.join(', ')}`,
  })
  role?: StaffRoleName;

  @ApiPropertyOptional({ example: 'Host' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'jobTitle must be at most 100 characters' })
  jobTitle?: string;

  @ApiPropertyOptional({ example: 'FRONT_OF_HOUSE', enum: DEPARTMENTS })
  @IsOptional()
  @IsEnum(DEPARTMENTS, {
    message: `department must be one of: ${DEPARTMENTS.join(', ')}`,
  })
  department?: Department;

  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh', description: 'Location id the staff member belongs to' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  locationId?: string;

  @ApiPropertyOptional({ example: 'AB-006' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(50, { message: 'employeeCode must be at most 50 characters' })
  employeeCode?: string;
}

export class UpdateStaffDto {
  @ApiPropertyOptional({ example: 'Alex' })
  @Trim()
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'firstName must not be empty' })
  @MaxLength(80, { message: 'firstName must be at most 80 characters' })
  firstName?: string;

  @ApiPropertyOptional({ example: 'Morgan' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'lastName must be at most 80 characters' })
  lastName?: string;

  @ApiPropertyOptional({ example: '+12125550123' })
  @Phone()
  @IsOptional()
  @IsString()
  @MaxLength(20, { message: 'phone must be at most 20 characters' })
  @Matches(PHONE_RE, { message: PHONE_MSG })
  phone?: string;

  @ApiPropertyOptional({ example: ['HOST'],
    enum: STAFF_ROLE_NAMES,
    isArray: true,
    description: 'Replace the full role set (same guards as PATCH :id/roles)',
  })
  @IsOptional()
  @IsArray({ message: 'roles must be an array of role names' })
  @ArrayMinSize(1, { message: 'roles must contain at least one staff role' })
  @ArrayMaxSize(STAFF_ROLE_NAMES.length)
  @IsEnum(STAFF_ROLE_NAMES, {
    each: true,
    message: `each role must be one of: ${STAFF_ROLE_NAMES.join(', ')}`,
  })
  roles?: StaffRoleName[];

  @ApiPropertyOptional({ example: 'Senior Host' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'jobTitle must be at most 100 characters' })
  jobTitle?: string;

  @ApiPropertyOptional({ example: 'FRONT_OF_HOUSE', enum: DEPARTMENTS })
  @IsOptional()
  @IsEnum(DEPARTMENTS, {
    message: `department must be one of: ${DEPARTMENTS.join(', ')}`,
  })
  department?: Department;

  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  locationId?: string;

  @ApiPropertyOptional({ example: 'AB-006' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(50, { message: 'employeeCode must be at most 50 characters' })
  employeeCode?: string;
}

export class UpdateStaffRolesDto {
  @ApiProperty({ enum: STAFF_ROLE_NAMES, isArray: true, example: ['MANAGER'] })
  @IsArray({ message: 'roles must be an array of role names' })
  @ArrayMinSize(1, { message: 'roles must contain at least one staff role' })
  @ArrayMaxSize(STAFF_ROLE_NAMES.length)
  @IsEnum(STAFF_ROLE_NAMES, {
    each: true,
    message: `each role must be one of: ${STAFF_ROLE_NAMES.join(', ')}`,
  })
  roles!: StaffRoleName[];
}

export class AcceptStaffInviteDto {
  @ApiProperty({ example: 'example-token-1234567890', description: 'Opaque set-password token from the invite email' })
  @Trim()
  @IsString()
  @MinLength(10, { message: 'token is required' })
  @MaxLength(512, { message: 'token is too long' })
  token!: string;

  @ApiProperty({ example: 'YourPassword123', minLength: 8, description: 'At least 8 characters, a letter and a number' })
  @PasswordRules('password')
  password!: string;

  @ApiPropertyOptional({ example: 'Alex', description: 'Correct the name the admin entered, if needed' })
  @Trim()
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'firstName must not be empty' })
  @MaxLength(80, { message: 'firstName must be at most 80 characters' })
  firstName?: string;

  @ApiPropertyOptional({ example: 'Morgan' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'lastName must be at most 80 characters' })
  lastName?: string;
}

export class ValidateStaffInviteDto {
  @ApiProperty({ example: 'example-token-1234567890', description: 'Opaque set-password token from the invite email' })
  @Trim()
  @IsString()
  @MinLength(10, { message: 'token is required' })
  @MaxLength(512, { message: 'token is too long' })
  token!: string;
}

/** Normalise role/roles input; throws via caller when neither is present. */
export function requestedRoles(dto: {
  roles?: StaffRoleName[];
  role?: StaffRoleName;
}): StaffRoleName[] {
  const raw = dto.roles ?? (dto.role ? [dto.role] : []);
  return [...new Set(raw)] as StaffRoleName[];
}

export type { RoleName };
