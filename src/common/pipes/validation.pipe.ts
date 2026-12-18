import { HttpStatus, ValidationPipe } from '@nestjs/common';
import { AppError, ErrorCodes } from '../errors/app-error';
import { flattenClassValidatorErrors } from '../errors/validation-details';

/**
 * The class-validator validation pipe. Round 11: NO LONGER registered
 * globally in main.ts — global pipes run before parameter pipes, so
 * its transforms coerced raw input before the strict Zod pipe saw it.
 * Kept (and unit-tested) for DTO-shape comparison tests only; every
 * route parameter is validated by ZodValidationPipe. Identical options to the previous inline
 * pipe in main.ts, except class-validator failures throw an AppError
 * whose details are the unified `[{ field, messages[] }]` shape
 * (Round-3 audit finding 6) instead of a flat string[] with the field
 * embedded in message text. Nested DTO errors keep dotted paths.
 */
export function createAppValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: (errors) =>
      new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Validation failed. Check the highlighted fields.',
        HttpStatus.BAD_REQUEST,
        flattenClassValidatorErrors(errors),
      ),
  });
}
