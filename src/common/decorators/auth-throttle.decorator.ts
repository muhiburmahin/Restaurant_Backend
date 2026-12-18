import { SetMetadata } from '@nestjs/common';

export const AUTH_THROTTLE_KEY = 'authThrottle';
/**
 * Mark a credential endpoint for the strict named "auth" throttler
 * (AUTH_THROTTLE_LIMIT per THROTTLE_TTL_SECONDS, wired in AppModule).
 * The marker + skipIf keeps the strict limit off ordinary routes.
 */
export const AuthThrottle = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTH_THROTTLE_KEY, true);
