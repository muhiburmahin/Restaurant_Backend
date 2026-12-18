import { BadRequestException, HttpStatus, StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { of, firstValueFrom } from 'rxjs';
import { buildPageMeta, paginate } from './dto/pagination.dto';
import { AppError, ErrorCodes } from './errors/app-error';
import { toErrorEnvelope } from './filters/all-exceptions.filter';
import { hasAllPermissions } from './guards/permissions.guard';
import { redact } from './logging/json-logger';
import { ResponseInterceptor } from './interceptors/response.interceptor';
import { createAppValidationPipe } from './pipes/validation.pipe';
import { Type } from 'class-transformer';
import {
  IsArray, IsEmail, IsInt, Min, ValidateNested,
} from 'class-validator';

describe('pagination', () => {
  it('computes meta for a middle page', () => {
    expect(buildPageMeta(2, 20, 55)).toEqual({
      page: 2,
      limit: 20,
      total: 55,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });
  });
  it('handles empty results', () => {
    expect(buildPageMeta(1, 20, 0).totalPages).toBe(0);
    expect(buildPageMeta(1, 20, 0).hasNextPage).toBe(false);
  });
  it('clamps oversized limit', () => {
    expect(buildPageMeta(1, 500, 10).limit).toBe(100);
  });
  it('wraps items with meta', () => {
    const page = paginate([1, 2], 2, 1, 20);
    expect(page.items).toEqual([1, 2]);
    expect(page.meta.total).toBe(2);
  });
});

describe('error envelope', () => {
  it('maps AppError with code and details', () => {
    const env = toErrorEnvelope(
      new AppError(ErrorCodes.CONFLICT, 'Already exists.', HttpStatus.CONFLICT, {
        field: 'email',
      }),
      'req-1',
    );
    expect(env).toEqual({
      success: false,
      statusCode: 409,
      code: 'CONFLICT',
      // Round 8: errorCode aliases code; path/timestamp always present.
      errorCode: 'CONFLICT',
      message: 'Already exists.',
      details: { field: 'email' },
      requestId: 'req-1',
      path: 'unknown',
      timestamp: expect.any(String),
    });
  });

  it('maps class-validator errors to unified [{field, messages}] details', () => {
    const env = toErrorEnvelope(
      new BadRequestException([
        'email must be a valid email address',
        'email should not be empty',
        'guests must not be less than 1',
        'property hacker should not exist',
      ]),
      'req-2',
    );
    expect(env.code).toBe('VALIDATION_ERROR');
    expect(env.message).toBe('Validation failed. Check the highlighted fields.');
    expect(env.details).toEqual([
      {
        field: 'email',
        messages: [
          'email must be a valid email address',
          'email should not be empty',
        ],
      },
      { field: 'guests', messages: ['guests must not be less than 1'] },
      { field: 'hacker', messages: ['property hacker should not exist'] },
    ]);
  });

  it('normalises service validationError {field} to the same shape', () => {
    const env = toErrorEnvelope(
      new AppError(
        ErrorCodes.VALIDATION_ERROR, 'partySize is required.',
        HttpStatus.BAD_REQUEST, { field: 'partySize' },
      ),
      'req-2b',
    );
    expect(env.details).toEqual([
      { field: 'partySize', messages: ['partySize is required.'] },
    ]);
  });

  it('app validation pipe yields [{field, messages}] incl. nested paths', async () => {
    class RecipientDto {
      @IsEmail() email!: string;
    }
    class BodyDto {
      @IsEmail() buyerEmail!: string;
      @IsInt() @Min(1) quantity!: number;
      @IsArray() @ValidateNested({ each: true }) @Type(() => RecipientDto)
      recipients!: RecipientDto[];
    }
    const pipe = createAppValidationPipe();
    const err = await pipe
      .transform(
        { buyerEmail: 'nope', quantity: 0, recipients: [{ email: 'bad' }], extra: 1 },
        { type: 'body', metatype: BodyDto },
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(AppError);
    const env = toErrorEnvelope(err, 'req-2c');
    expect(env.code).toBe('VALIDATION_ERROR');
    const details = env.details as Array<{ field: string; messages: string[] }>;
    expect(details.map((d) => d.field)).toEqual(
      expect.arrayContaining(['buyerEmail', 'quantity', 'recipients.0.email', 'extra']),
    );
    for (const d of details) {
      expect(d.messages.length).toBeGreaterThan(0);
      expect(d.messages.every((m) => typeof m === 'string')).toBe(true);
    }
  });

  it('maps Prisma unique violation to 409 without leaking internals', () => {
    const err = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.0',
      meta: { target: ['email'] },
    });
    const env = toErrorEnvelope(err, 'req-3');
    expect(env.statusCode).toBe(409);
    // Static message: the unique column name is never echoed back.
    expect(env.message).not.toContain('email');
  });

  it('maps Prisma not-found to 404 and DB outage to 503', () => {
    const nf = new Prisma.PrismaClientKnownRequestError('nf', {
      code: 'P2025',
      clientVersion: '6.19.0',
    });
    expect(toErrorEnvelope(nf, 'r').statusCode).toBe(404);
    const down = new Prisma.PrismaClientKnownRequestError('down', {
      code: 'P1001',
      clientVersion: '6.19.0',
    });
    const env = toErrorEnvelope(down, 'r');
    expect(env.statusCode).toBe(503);
    expect(env.code).toBe('DATABASE_UNAVAILABLE');
  });

  it('maps Stripe card errors to 402 and other Stripe errors to 502', () => {
    const card = Object.assign(new Error('declined'), { name: 'StripeCardError' });
    expect(toErrorEnvelope(card, 'r').statusCode).toBe(402);
    const api = Object.assign(new Error('boom'), { name: 'StripeAPIError' });
    const env = toErrorEnvelope(api, 'r');
    expect(env.statusCode).toBe(502);
    expect(env.message).not.toContain('boom');
  });

  it('maps malformed JSON and oversized uploads', () => {
    const json = Object.assign(new SyntaxError('bad'), { body: '{' });
    expect(toErrorEnvelope(json, 'r').message).toContain('valid JSON');
    const big = Object.assign(new Error('big'), { code: 'LIMIT_FILE_SIZE' });
    expect(toErrorEnvelope(big, 'r').statusCode).toBe(413);
  });

  it('never leaks unexpected error details', () => {
    const env = toErrorEnvelope(new Error('db password is hunter2'), 'req-9');
    expect(env.statusCode).toBe(500);
    expect(env.message).not.toContain('hunter2');
    expect(env.requestId).toBe('req-9');
  });
});

describe('permissions guard logic', () => {
  it('requires every listed permission', () => {
    expect(hasAllPermissions(['a.read', 'b.read'], ['a.read'])).toBe(true);
    expect(hasAllPermissions(['a.read'], ['a.read', 'b.read'])).toBe(false);
    expect(hasAllPermissions([], [])).toBe(true);
    expect(hasAllPermissions([], ['a.read'])).toBe(false);
  });
});

describe('log redaction', () => {
  it('redacts sensitive keys at any depth', () => {
    const out = redact({
      email: 'a@b.com',
      password: 'secret',
      nested: { refreshToken: 'abc', keep: 1 },
      list: [{ authorization: 'Bearer x' }],
    }) as Record<string, unknown>;
    expect(out.password).toBe('[REDACTED]');
    expect((out.nested as Record<string, unknown>).refreshToken).toBe('[REDACTED]');
    expect((out.nested as Record<string, unknown>).keep).toBe(1);
    // Round-6: email is PII and no longer survives into logs.
    expect(out.email).toBe('[REDACTED]');
  });
});

describe('response interceptor', () => {
  const ctx = {
    switchToHttp: () => ({ getRequest: () => ({ requestId: 'req-42' }) }),
  } as never;

  it('wraps JSON data in the success envelope', async () => {
    const interceptor = new ResponseInterceptor();
    const result = await firstValueFrom(
      interceptor.intercept(ctx, { handle: () => of({ ok: true }) } as never),
    );
    expect(result).toEqual({
      success: true,
      data: { ok: true },
      requestId: 'req-42',
    });
  });

  it('passes streams through untouched (exports are not corrupted)', async () => {
    const interceptor = new ResponseInterceptor();
    const file = new StreamableFile(Buffer.from('a,b\n1,2'));
    const result = await firstValueFrom(
      interceptor.intercept(ctx, { handle: () => of(file) } as never),
    );
    expect(result).toBe(file);
  });
});
