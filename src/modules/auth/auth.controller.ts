import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { AuthMessageResponseDto, AuthSessionResponseDto, AuthTokensDto, DeleteAccountResponseDto, LogoutResponseDto, PublicUserDto } from './dto/auth-response.dto';
import type { Request } from 'express';
import { AuthService } from './auth.service';
import {
  ChangePasswordDto,
  DeleteAccountDto,
  ForgotPasswordDto,
  LoginDto,
  LogoutDto,
  RefreshDto,
  RegisterDto,
  ResetPasswordDto,
  UpdateProfileDto,
  VerifyEmailDto,
} from './dto/auth.dto';
import { Public } from '../../common/decorators/public.decorator';
import { AuthenticatedOnly } from '../../common/decorators/authenticated-only.decorator';
import { AuthThrottle } from '../../common/decorators/auth-throttle.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { AppError } from '../../common/errors/app-error';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  updateProfileSchema,
  verifyEmailSchema,
} from './auth.validation';



@ApiTags('auth')
@ApiErrorEnvelopeResponses()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @AuthThrottle()
  @ApiCreatedTypedEnvelopeResponse(AuthSessionResponseDto)
  @Post('register')
  @ApiOperation({ summary: 'Register a customer account (welcome 100 points on email verification)' })
  register(@Body(new ZodValidationPipe(registerSchema)) dto: RegisterDto, @Req() req: Request) {
    return this.auth.register(dto, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
  }

  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AuthSessionResponseDto)
  @Post('login')
  @ApiOperation({ summary: 'Log in (Argon2id, lockout after 5 failures)' })
  login(@Body(new ZodValidationPipe(loginSchema)) dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
  }

  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AuthTokensDto)
  @Post('refresh')
  @ApiOperation({ summary: 'Rotate refresh token (reuse revokes the family)' })
  refresh(@Body(new ZodValidationPipe(refreshSchema)) dto: RefreshDto, @Req() req: Request) {
    return this.auth.refresh(dto.refreshToken, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
  }

  @ApiBearerAuth()
  @AuthenticatedOnly()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(LogoutResponseDto)
  @Post('logout')
  @ApiOperation({ summary: 'Log out (revokes refresh session(s))' })
  logout(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(logoutSchema)) dto: LogoutDto) {
    return this.auth.logout(user.id, dto.refreshToken);
  }

  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AuthMessageResponseDto)
  @Post('forgot-password')
  @ApiOperation({ summary: 'Request a password-reset link (1h, single-use)' })
  forgotPassword(@Body(new ZodValidationPipe(forgotPasswordSchema)) dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AuthMessageResponseDto)
  @Post('reset-password')
  @ApiOperation({ summary: 'Reset password with the emailed token' })
  resetPassword(@Body(new ZodValidationPipe(resetPasswordSchema)) dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.password);
  }

  @Public()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AuthMessageResponseDto)
  @Post('verify-email')
  @ApiOperation({ summary: 'Verify email with the emailed token (24h, single-use)' })
  verifyEmail(@Body(new ZodValidationPipe(verifyEmailSchema)) dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @ApiBearerAuth()
  @AuthenticatedOnly()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AuthMessageResponseDto)
  @Post('resend-verification')
  @ApiOperation({ summary: 'Resend the email-verification link' })
  resendVerification(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.resendVerification(user.id);
  }

  @ApiBearerAuth()
  @AuthenticatedOnly()
  @ApiOkTypedEnvelopeResponse(PublicUserDto)
  @Get('me')
  @ApiOperation({ summary: 'Current account, roles and permissions' })
  me(@CurrentUser() user: AuthenticatedUser) {
    if (!user) throw AppError.unauthorized();
    return this.auth.me(user);
  }

  @ApiBearerAuth()
  @AuthenticatedOnly()
  @AuthThrottle() // phone-uniqueness conflict is an existence oracle; slow it
  @ApiOkTypedEnvelopeResponse(PublicUserDto)
  @Patch('me')
  @ApiOperation({ summary: 'Update own profile (name, phone)' })
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateProfileSchema)) dto: UpdateProfileDto,
  ) {
    return this.auth.updateProfile(user.id, dto);
  }

  @ApiBearerAuth()
  @AuthenticatedOnly()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(AuthMessageResponseDto)
  @Post('change-password')
  @ApiOperation({ summary: 'Change password (signs out all sessions)' })
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(changePasswordSchema)) dto: ChangePasswordDto,
  ) {
    return this.auth.changePassword(user.id, dto);
  }

  @ApiBearerAuth()
  @AuthenticatedOnly()
  @AuthThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(DeleteAccountResponseDto)
  @Delete('me')
  @ApiOperation({
    summary:
      'Delete own account (password confirmation; identity anonymized, all sessions revoked)',
  })
  deleteMe(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(deleteAccountSchema)) dto: DeleteAccountDto,
  ) {
    return this.auth.deleteMe(user.id, dto.password);
  }
}
