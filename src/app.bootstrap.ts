import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { JsonLogger } from './common/logging/json-logger';
import { createCompressionMiddleware } from './common/middleware/compression.middleware';
import {
  captureRawBody,
  verifyJsonBodyWithRawBody,
} from './common/middleware/json-body-guard';
import { requestIdHandler } from './common/middleware/request-id.middleware';
import { parseCorsOrigins, type Env } from './config/env.schema';
import { buildOpenApiDocument, setApiGlobalPrefix } from './config/swagger';

/**
 * Shared NestExpressApplication configuration used by both `src/main.ts`
 * (long-running HTTP server) and `api/index.ts` (Vercel serverless).
 */
export function configureApp(app: NestExpressApplication): ConfigService<Env, true> {
  const config = app.get(ConfigService<Env, true>);
  const logger = new JsonLogger(config.get('LOG_LEVEL', { infer: true }));
  app.useLogger(logger);

  // Behind a load balancer / Vercel edge set TRUST_PROXY=1 (hop count) so
  // req.ip — and therefore rate limiting — sees the real client, not the proxy.
  const expressApp = app.getHttpAdapter().getInstance() as {
    set: (key: string, value: unknown) => void;
  };
  expressApp.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));
  expressApp.set('etag', false);

  app.use(requestIdHandler);

  app.use(
    createCompressionMiddleware({
      enabled: config.get('COMPRESSION_ENABLED', { infer: true }),
      thresholdBytes: config.get('COMPRESSION_THRESHOLD_BYTES', {
        infer: true,
      }),
    }),
  );

  // Explicit body-size cap (multipart uploads keep MAX_UPLOAD_MB).
  const bodyLimit = `${config.get('BODY_LIMIT_KB', { infer: true })}kb`;
  app.useBodyParser('json', { limit: bodyLimit, verify: verifyJsonBodyWithRawBody });
  app.useBodyParser('urlencoded', {
    limit: bodyLimit,
    extended: true,
    parameterLimit: 200,
    verify: captureRawBody,
  });

  app.use(
    helmet({
      // API responses are never framed; public media images must still be
      // embeddable by the (cross-origin) web frontend.
      frameguard: { action: 'deny' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );

  const corsOrigins = parseCorsOrigins(
    config.get('CORS_ORIGINS', { infer: true }),
  );
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      callback(null, !origin || corsOrigins.includes(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-request-id',
      'Idempotency-Key',
      'x-reservation-phone',
      'x-waitlist-phone',
    ],
    maxAge: 600,
    exposedHeaders: [
      'x-request-id',
      'ETag',
      'X-Cache',
      'Cache-Control',
      'Content-Disposition',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'Retry-After',
      'X-RateLimit-Limit-auth',
      'X-RateLimit-Remaining-auth',
      'X-RateLimit-Reset-auth',
      'Retry-After-auth',
    ],
  });

  setApiGlobalPrefix(app);

  // NO global class-validator pipe (round 11): every @Body/@Query parameter
  // carries its own strict ZodValidationPipe.
  if (config.get('SWAGGER_ENABLED', { infer: true })) {
    SwaggerModule.setup('api/docs', app, buildOpenApiDocument(app));
  }

  return config;
}

export async function createConfiguredApp(): Promise<{
  app: NestExpressApplication;
  config: ConfigService<Env, true>;
}> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: false,
    bodyParser: false,
    bufferLogs: true,
  });
  const config = configureApp(app);
  return { app, config };
}
