import { HttpStatus, ValidationPipe } from '@nestjs/common';
import { AppError, ErrorCodes } from '../errors/app-error';
import { flattenClassValidatorErrors } from '../errors/validation-details';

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
