/**
 * Auth validation — checks register, login, password-reset and similar
 * account requests before they reach the service.
 */
import {
  currentPasswordSchema,
  emailSchema,
  optionalPhoneSchema,
  optionalTrimmedString,
  passwordSchema,
  strictObject,
  tokenSchema,
  trimmedString,
} from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring dto/auth.dto.ts exactly (same
 * transforms, lengths and messages; strict unknown-key rejection).
 * Optional fields accept null/undefined like @IsOptional().
 */

export const registerSchema = strictObject({
  email: emailSchema(),
  password: passwordSchema('password'),
  firstName: trimmedString('firstName', {
    min: 1,
    max: 80,
    minMessage: 'firstName is required',
  }),
  lastName: optionalTrimmedString('lastName', { max: 80 }),
  phone: optionalPhoneSchema(),
});

export const loginSchema = strictObject({
  email: emailSchema(),
  password: currentPasswordSchema('password'),
});

export const refreshSchema = strictObject({
  refreshToken: tokenSchema('refreshToken'),
});

export const logoutSchema = strictObject({
  // DTO: optional, trimmed, max 512, no minimum (empty string passes).
  refreshToken: optionalTrimmedString('refreshToken', {
    max: 512,
    maxMessage: 'refreshToken is too long',
  }),
});

export const forgotPasswordSchema = strictObject({
  email: emailSchema(),
});

export const resetPasswordSchema = strictObject({
  token: tokenSchema('token'),
  password: passwordSchema('password'),
});

export const verifyEmailSchema = strictObject({
  token: tokenSchema('token'),
});

export const changePasswordSchema = strictObject({
  currentPassword: currentPasswordSchema('currentPassword'),
  newPassword: passwordSchema('newPassword'),
});

export const updateProfileSchema = strictObject({
  firstName: optionalTrimmedString('firstName', {
    min: 1,
    max: 80,
    minMessage: 'firstName must not be empty',
  }),
  lastName: optionalTrimmedString('lastName', { max: 80 }),
  phone: optionalPhoneSchema(),
});

export const deleteAccountSchema = strictObject({
  password: currentPasswordSchema('password'),
});
