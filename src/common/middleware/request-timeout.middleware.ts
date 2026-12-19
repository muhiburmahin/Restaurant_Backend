import { HttpStatus, Injectable, NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Response } from 'express';
import type { Env } from '../../config/env.schema';
import { AppError, ErrorCodes } from '../errors/app-error';
import { sendErrorEnvelope } from './error-response';
import type { RequestWithId } from './request-id.middleware';

export function createRequestTimeoutMiddleware(timeoutMs: number) {
  return (req: RequestWithId, res: Response, next: NextFunction): void => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      next();
      return;
    }
    const timer = setTimeout(() => {
      if (!res.headersSent && !res.writableEnded) {
        sendErrorEnvelope(
          req,
          res,
          new AppError(
            ErrorCodes.GATEWAY_TIMEOUT,
            'The request timed out. Please try again.',
            HttpStatus.GATEWAY_TIMEOUT,
          ),
        );
      }
    }, timeoutMs);
    // Never keep the process alive just for a request timer.
    timer.unref?.();
    const clear = (): void => clearTimeout(timer);
    res.once('finish', clear);
    res.once('close', clear);
    next();
  };
}

@Injectable()
export class RequestTimeoutMiddleware implements NestMiddleware {
  private readonly handler: ReturnType<typeof createRequestTimeoutMiddleware>;

  constructor(config: ConfigService<Env, true>) {
    this.handler = createRequestTimeoutMiddleware(
      config.get('REQUEST_TIMEOUT_MS', { infer: true }),
    );
  }

  use(req: RequestWithId, res: Response, next: NextFunction): void {
    this.handler(req, res, next);
  }
}
