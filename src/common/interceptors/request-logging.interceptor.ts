import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  Optional,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import type { Response } from 'express';
import type { RequestWithId } from '../middleware/request-id.middleware';
import {
  markHttpCounted,
  MetricsService,
} from '../observability/observability';
import { safePath } from '../logging/json-logger';

/**
 * One structured line per request: method, path, status, duration, id.
 * No bodies, no query strings, guest codes in the path masked
 * (safePath). Logged on finish OR close (client abort), exactly once;
 * the metric increment is exactly-once across this interceptor and the
 * exception filter (markHttpCounted) — guard rejections and 404s never
 * reach an interceptor, handler errors reach both.
 */
@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  constructor(@Optional() private readonly metrics?: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<RequestWithId>();
    const response = context.switchToHttp().getResponse<Response>();
    const started = Date.now();
    let logged = false;
    const log = (aborted: boolean): void => {
      if (logged) return;
      logged = true;
      if (markHttpCounted(request)) {
        this.metrics?.increment(
          `http.requests.${Math.floor(response.statusCode / 100)}xx`,
        );
      }
      this.logger.log({
        event: 'http.request',
        method: request.method,
        path: safePath(request.url),
        statusCode: response.statusCode,
        durationMs: Date.now() - started,
        ...(aborted ? { aborted: true } : {}),
      });
    };
    // 'finish' = response flushed; 'close' also fires after finish, and
    // alone when the client disconnects mid-response.
    response.once('finish', () => log(false));
    response.once('close', () => log(!response.writableEnded));
    return next.handle().pipe(tap({ error: () => undefined }));
  }
}
