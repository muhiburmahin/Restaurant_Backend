/**
 * Staff validation — checks staff invite, update, role-change and list-
 * filter requests before they reach the service.
 */
import { z } from 'zod';
import {
  emailSchema,
  enumSchema,
  listQuerySchema,
  optionalPhoneSchema,
  optionalTrimmedString,
  passwordSchema,
  strictObject,
  tokenSchema,
  trimmedString,
} from '../../common/validation/zod-helpers';
import {
  DEPARTMENTS,
  STAFF_ROLE_NAMES,
  USER_STATUSES,
  type StaffRoleName,
} from './staff.dto';

/**
 * Round-7 Zod schemas mirroring staff.dto.ts exactly (same
 * transforms, lengths and messages; strict unknown-key rejection).
 * Optional fields accept null/undefined like @IsOptional().
 */

const roleValues = STAFF_ROLE_NAMES as unknown as readonly [
  StaffRoleName,
  ...StaffRoleName[],
];
const ROLE_MSG = `role must be one of: ${STAFF_ROLE_NAMES.join(', ')}`;
const EACH_ROLE_MSG = `each role must be one of: ${STAFF_ROLE_NAMES.join(', ')}`;
const DEPARTMENT_MSG = `department must be one of: ${DEPARTMENTS.join(', ')}`;

const rolesArray = () =>
  z
    .array(enumSchema(roleValues, EACH_ROLE_MSG), {
      required_error: 'roles is required',
      invalid_type_error: 'roles must be an array of role names',
    })
    .min(1, { message: 'roles must contain at least one staff role' })
    .max(STAFF_ROLE_NAMES.length, {
      message: `roles must contain at most ${STAFF_ROLE_NAMES.length} staff roles`,
    });

export const staffListQuerySchema = listQuerySchema({
  role: enumSchema(roleValues, ROLE_MSG).optional(),
  status: enumSchema(
    USER_STATUSES,
    `status must be one of: ${USER_STATUSES.join(', ')}`,
  ).optional(),
});

export const inviteStaffSchema = strictObject({
  email: emailSchema(),
  firstName: trimmedString('firstName', {
    min: 1,
    max: 80,
    minMessage: 'firstName is required',
  }),
  lastName: optionalTrimmedString('lastName', { max: 80 }),
  phone: optionalPhoneSchema(),
  roles: rolesArray().nullable().optional(),
  role: enumSchema(roleValues, ROLE_MSG).nullable().optional(),
  jobTitle: optionalTrimmedString('jobTitle', { max: 100 }),
  department: enumSchema(DEPARTMENTS, DEPARTMENT_MSG).nullable().optional(),
  locationId: optionalTrimmedString('locationId', { max: 100 }),
  employeeCode: optionalTrimmedString('employeeCode', { max: 50 }),
});

export const updateStaffSchema = strictObject({
  firstName: optionalTrimmedString('firstName', {
    min: 1,
    max: 80,
    minMessage: 'firstName must not be empty',
  }),
  lastName: optionalTrimmedString('lastName', { max: 80 }),
  phone: optionalPhoneSchema(),
  roles: rolesArray().nullable().optional(),
  jobTitle: optionalTrimmedString('jobTitle', { max: 100 }),
  department: enumSchema(DEPARTMENTS, DEPARTMENT_MSG).nullable().optional(),
  locationId: optionalTrimmedString('locationId', { max: 100 }),
  employeeCode: optionalTrimmedString('employeeCode', { max: 50 }),
});

export const updateStaffRolesSchema = strictObject({
  roles: rolesArray(),
});

export const acceptStaffInviteSchema = strictObject({
  token: tokenSchema('token'),
  password: passwordSchema('password'),
  firstName: optionalTrimmedString('firstName', {
    min: 1,
    max: 80,
    minMessage: 'firstName must not be empty',
  }),
  lastName: optionalTrimmedString('lastName', { max: 80 }),
});

export const validateStaffInviteSchema = strictObject({
  token: tokenSchema('token'),
});
