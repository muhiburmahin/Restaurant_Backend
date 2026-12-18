import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import type { RequestWithId } from '../middleware/request-id.middleware';

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  requestId: string;
}

/**
 * Wrap every JSON response as { success:true, data, requestId }.
 * Streams / file downloads (StreamableFile, Buffer) pass through untouched
 * so CSV/PDF exports are never corrupted by the envelope.
 */
@Injectable()
export class ResponseInterceptor<T>
  implements NestInterceptor<T, SuccessEnvelope<T> | T>
{
  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<SuccessEnvelope<T> | T> {
    const request = context.switchToHttp().getRequest<RequestWithId>();
    const requestId = request.requestId ?? 'unknown';
    return next.handle().pipe(
      map((data) => {
        if (data instanceof StreamableFile || Buffer.isBuffer(data)) {
          return data;
        }
        return { success: true as const, data, requestId };
      }),
    );
  }
}
