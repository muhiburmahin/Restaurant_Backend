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

const body = { type: 'body' as const, metatype: undefined, data: undefined };

function fieldsOf(schema: ConstructorParameters<typeof ZodValidationPipe>[0], input: unknown): string[] {
  try {
    new ZodValidationPipe(schema).transform(input, body);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    return ((err as AppError).details as Array<{ field: string }>).map((d) => d.field);
  }
  throw new Error('expected validation to throw');
}

describe('auth zod schemas', () => {
  it('register: valid passes with DTO transforms (trim/lower/phone)', () => {
    const out = new ZodValidationPipe(registerSchema).transform(
      {
        email: '  Guest@Example.COM ',
        password: 'secret123',
        firstName: ' Alex ',
        phone: '+1 (212) 555-0123',
      },
      body,
    ) as Record<string, unknown>;
    expect(out).toMatchObject({
      email: 'guest@example.com',
      firstName: 'Alex',
      phone: '+12125550123',
    });
  });

  it('register: invalid email, weak password, unknown key, wrong type rejected per field', () => {
    expect(
      fieldsOf(registerSchema, { email: 'nope', password: 'secret123', firstName: 'A' }),
    ).toContain('email');
    expect(
      fieldsOf(registerSchema, { email: 'a@b.co', password: 'onlyletters', firstName: 'A' }),
    ).toContain('password');
    expect(
      fieldsOf(registerSchema, {
        email: 'a@b.co',
        password: 'secret123',
        firstName: 'A',
        role: 'OWNER',
      }),
    ).toEqual(['role']);
    expect(
      fieldsOf(registerSchema, { email: 'a@b.co', password: 'secret123', firstName: 7 }),
    ).toContain('firstName');
    expect(fieldsOf(registerSchema, { password: 'secret123' })).toEqual(
      expect.arrayContaining(['email', 'firstName']),
    );
  });

  it('login/forgot: valid passes, bad email and unknown keys rejected', () => {
    expect(
      new ZodValidationPipe(loginSchema).transform(
        { email: 'demo@emberandoak.com', password: 'x' },
        body,
      ),
    ).toMatchObject({ email: 'demo@emberandoak.com' });
    expect(fieldsOf(loginSchema, { email: 'demo@emberandoak.com', password: '' })).toContain(
      'password',
    );
    expect(fieldsOf(forgotPasswordSchema, { email: 'a@b.co', extra: 1 })).toEqual(['extra']);
  });

  it('token schemas: refresh/reset/verify enforce token shape', () => {
    const token = 't'.repeat(32);
    expect(new ZodValidationPipe(refreshSchema).transform({ refreshToken: token }, body)).toEqual({
      refreshToken: token,
    });
    expect(fieldsOf(refreshSchema, { refreshToken: 'short' })).toContain('refreshToken');
    expect(fieldsOf(refreshSchema, { refreshToken: 12345678901 })).toContain('refreshToken');
    expect(
      new ZodValidationPipe(resetPasswordSchema).transform(
        { token, password: 'secret123' },
        body,
      ),
    ).toMatchObject({ token });
    expect(fieldsOf(verifyEmailSchema, { token, password: 'secret123' })).toEqual(['password']);
  });

  it('logout: empty body and null/omitted token pass, unknown key rejected', () => {
    expect(new ZodValidationPipe(logoutSchema).transform(undefined, body)).toEqual({});
    expect(new ZodValidationPipe(logoutSchema).transform({}, body)).toEqual({});
    expect(fieldsOf(logoutSchema, { userId: 'x' })).toEqual(['userId']);
  });

  it('change-password/delete/update-profile mirror DTO rules', () => {
    expect(
      new ZodValidationPipe(changePasswordSchema).transform(
        { currentPassword: 'old12345', newPassword: 'new12345' },
        body,
      ),
    ).toMatchObject({ newPassword: 'new12345' });
    expect(
      fieldsOf(changePasswordSchema, { currentPassword: 'old12345', newPassword: 'short1' }),
    ).toContain('newPassword');
    expect(fieldsOf(deleteAccountSchema, {})).toContain('password');
    // Optional profile fields: null clears (DTO @IsOptional), blank firstName fails.
    expect(
      new ZodValidationPipe(updateProfileSchema).transform({ lastName: null }, body),
    ).toEqual({ lastName: null });
    expect(fieldsOf(updateProfileSchema, { firstName: '   ' })).toContain('firstName');
    expect(fieldsOf(updateProfileSchema, { email: 'a@b.co' })).toEqual(['email']);
  });
});
