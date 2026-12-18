import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Trim strings before validation/storage (names, emails, phones). */
const Trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const TrimLower = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );
/** Optional phone: blank becomes undefined; otherwise loose E.164-ish. */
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

export class RegisterDto {
  @ApiProperty({ format: 'email', example: 'guest@example.com' })
  @TrimLower()
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254, { message: 'email must be at most 254 characters' })
  email!: string;

  @ApiProperty({ format: 'password', minLength: 8, example: 'YourPassword123', description: 'At least 8 characters, a letter and a number' })
  @PasswordRules('password')
  password!: string;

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
}

export class LoginDto {
  @ApiProperty({ format: 'email', example: 'alex@example.com' })
  @TrimLower()
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254, { message: 'email must be at most 254 characters' })
  email!: string;

  @ApiProperty({ format: 'password', example: 'YourPassword123' })
  @IsString()
  @MinLength(1, { message: 'password is required' })
  @MaxLength(128, { message: 'password must be at most 128 characters' })
  password!: string;
}

export class RefreshDto {
  @ApiProperty({ example: 'example-refresh-token-1234567890', description: 'Opaque refresh token issued at login/rotation' })
  @Trim()
  @IsString()
  @MinLength(10, { message: 'refreshToken is required' })
  @MaxLength(512, { message: 'refreshToken is too long' })
  refreshToken!: string;
}

export class LogoutDto {
  @ApiPropertyOptional({ example: 'example-refresh-token-1234567890', description: 'Refresh token to revoke (optional)' })
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(512, { message: 'refreshToken is too long' })
  refreshToken?: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ format: 'email', example: 'guest@example.com' })
  @TrimLower()
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254, { message: 'email must be at most 254 characters' })
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'example-token-1234567890' })
  @Trim()
  @IsString()
  @MinLength(10, { message: 'token is required' })
  @MaxLength(512, { message: 'token is too long' })
  token!: string;

  @ApiProperty({ example: 'YourPassword123', minLength: 8 })
  @PasswordRules('password')
  password!: string;
}

export class VerifyEmailDto {
  @ApiProperty({ example: 'example-token-1234567890' })
  @Trim()
  @IsString()
  @MinLength(10, { message: 'token is required' })
  @MaxLength(512, { message: 'token is too long' })
  token!: string;
}

export class ChangePasswordDto {
  @ApiProperty({ example: 'YourPassword123' })
  @IsString()
  @MinLength(1, { message: 'currentPassword is required' })
  @MaxLength(128, { message: 'currentPassword must be at most 128 characters' })
  currentPassword!: string;

  @ApiProperty({ example: 'YourNewPassword123', minLength: 8 })
  @PasswordRules('newPassword')
  newPassword!: string;
}

export class UpdateProfileDto {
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
}

export class DeleteAccountDto {
  @ApiProperty({ example: 'YourPassword123', description: 'Current password, to confirm account deletion' })
  @IsString()
  @MinLength(1, { message: 'password is required' })
  @MaxLength(128, { message: 'password must be at most 128 characters' })
  password!: string;
}
