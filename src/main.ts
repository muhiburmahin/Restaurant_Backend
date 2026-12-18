import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { JsonLogger } from './common/logging/json-logger';
import { requestIdHandler } from './common/middleware/request-id.middleware';
import { createCompressionMiddleware } from './common/middleware/compression.middleware';
import { gracefulShutdown } from './common/utils/shutdown.util';
import {
  captureRawBody,
  verifyJsonBodyWithRawBody,
} from './common/middleware/json-body-guard';
import { parseCorsOrigins, type Env } from './config/env.schema';
import { restaurantName } from './config/brand';
import { buildOpenApiDocument, setApiGlobalPrefix } from './config/swagger';

async function bootstrap(): Promise<void> {
  // rawBody stays FALSE (round 16): Nest's rawBody:true silently
  // overwrites the useBodyParser `verify` option with its own capture
  // hook, which disabled the duplicate-key/depth JSON guard below.
  // verifyJsonBodyWithRawBody/captureRawBody capture req.rawBody
  // (Stripe webhook signature bytes) AND run the guard.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: false,
    // Default parsers off: explicit capped parsers are added below
    // (otherwise the built-in 100kb parser runs first and wins).
    bodyParser: false,
    bufferLogs: true,
  });
  const config = app.get(ConfigService<Env, true>);
  const logger = new JsonLogger(config.get('LOG_LEVEL', { infer: true }));
  app.useLogger(logger);

  // Behind a load balancer set TRUST_PROXY=1 (hop count) so req.ip — and
  // therefore rate limiting — sees the real client, not the proxy. Default
  // false: X-Forwarded-For from direct clients is never trusted.
  const expressApp = app.getHttpAdapter().getInstance() as {
    set: (key: string, value: unknown) => void;
  };
  expressApp.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));

  // Round 33A: no Express-generated ETags anywhere. Express defaults
  // to a weak W/ validator on every res.json()/res.send() body, which
  // put an undocumented ETag on credentialed public-cache bypasses
  // (documented as no ETag/X-Cache), on private/no-store admin GETs
  // and on error envelopes — and let Express's `fresh` check answer
  // conditional requests with a 304 the handlers never agreed to.
  // Nothing relies on it: the public cache sets its own strong ETag
  // (public-cache.interceptor.ts, the only If-None-Match handling in
  // the app), and downloads are StreamableFile pipes that never went
  // through res.send() and never carried an ETag. The only other
  // consumer was the Swagger UI static assets. Disabling generation
  // alone does not stop Express's `fresh` check answering
  // `If-None-Match: *` with a validator-less 304, so round 34C has
  // the global cache interceptor strip conditional request headers
  // on every path except anonymous public-cache GETs. Test apps
  // that bypass this bootstrap must set it too (pinned in
  // etag-round33a.spec.ts).
  expressApp.set('etag', false);

  // Request id FIRST (round 8): body-parser rejections (400 malformed
  // JSON / 413 oversized) happen before Nest middleware, and their
  // error envelopes must carry a real requestId. RequestIdMiddleware
  // in AppModule reuses the id assigned here.
  app.use(requestIdHandler);

  // Response compression (round 8) ahead of parsers/routes/Swagger so
  // it wraps every response; downloads/streams/media are excluded in
  // the filter. See docs/api/http-status.md.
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
  // verify: reject duplicate JSON keys / excessive nesting on the raw
  // bytes before JSON.parse (round 11; see json-body-guard.ts). This
  // also covers the Stripe webhook body — Stripe never sends duplicate
  // keys, and signature verification still runs on req.rawBody.
  app.useBodyParser('json', { limit: bodyLimit, verify: verifyJsonBodyWithRawBody });
  app.useBodyParser('urlencoded', { limit: bodyLimit, extended: true, parameterLimit: 200, verify: captureRawBody });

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
      // Non-browser clients (no Origin) and allowlisted origins pass.
      // Disallowed origins get a clean no-CORS response (browser blocks
      // reading it) instead of a 500 with the origin echoed back.
      callback(null, !origin || corsOrigins.includes(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type', 'Authorization', 'x-request-id', 'Idempotency-Key',
      // Guest lookup phone headers (reservations/waitlist GET routes).
      'x-reservation-phone', 'x-waitlist-phone',
    ],
    maxAge: 600,
    // Round 21A: without these, cross-origin browser JS cannot read
    // the public-cache validators (ETag/X-Cache/Cache-Control, so no
    // If-None-Match revalidation from a separate frontend origin) or
    // the download filename (Content-Disposition on CSV/PDF/media
    // exports). x-request-id was already exposed for support IDs.
    exposedHeaders: [
      'x-request-id',
      'ETag',
      'X-Cache',
      'Cache-Control',
      'Content-Disposition',
      // Round 35C: @nestjs/throttler emits X-RateLimit-* on responses
      // and Retry-After on 429 (with -auth suffixed variants for the
      // credential limiter); without exposing them, cross-origin
      // browser JS cannot read its throttle state or backoff.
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

  // NO global class-validator pipe (round 11): Nest runs global pipes
  // BEFORE parameter pipes, so its @Type(() => Number)/@Transform
  // coercions (query page "0x10" -> 16, true -> 1) and recursive
  // plainToInstance (RangeError on deeply nested bodies) ran before
  // the strict per-parameter ZodValidationPipe saw the raw input.
  // Every @Body/@Query parameter carries its own Zod pipe (guarded by
  // security-round11.spec.ts), so the global pipe added only coercion
  // holes. DTO classes remain as Swagger/type documentation.

  if (config.get('SWAGGER_ENABLED', { infer: true })) {
    SwaggerModule.setup('api/docs', app, buildOpenApiDocument(app));
  }

  // Graceful shutdown (round-6): deliberately NOT enableShutdownHooks()
  // — Nest's adapter close() destroys open connections, cutting
  // in-flight requests. gracefulShutdown marks /health/ready 503,
  // drains HTTP (25s), then app.close() runs module destroy hooks
  // (jobs timer/tick, Prisma disconnect). Platform termination grace
  // must exceed 25s + the 20s jobs wait. A second signal forces exit.
  let shuttingDown = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      new Logger('Bootstrap').error(
        `Second ${signal} received; forcing exit.`,
      );
      process.exit(1);
    }
    shuttingDown = true;
    const server = app.getHttpServer() as Parameters<
      typeof gracefulShutdown
    >[0]['server'];
    void gracefulShutdown({
      server,
      closeApp: () => app.close(),
      timeoutMs: 25_000,
      log: (event) => new Logger('Bootstrap').log({ signal, ...event }),
    })
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        new Logger('Bootstrap').error(
          `Graceful shutdown failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        process.exit(1);
      });
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);

  const port = config.get('PORT', { infer: true });
  // Bound slow-client resource holding (Node defaults are far looser).
  // headersTimeout: max time to receive request headers.
  // requestTimeout: max time for the whole request, upload included;
  // it must exceed the per-request handler timeout
  // (REQUEST_TIMEOUT_MS, 504 envelope — RequestTimeoutMiddleware) by
  // enough upload headroom, or Node would destroy the socket before
  // the envelope could be sent. keepAliveTimeout stays below
  // headersTimeout so idle keep-alive sockets are reaped cleanly.
  // Full contract: docs/api/http-status.md.
  const httpServer = app.getHttpServer() as {
    headersTimeout: number;
    requestTimeout: number;
    keepAliveTimeout: number;
  };
  httpServer.headersTimeout = 30_000;
  httpServer.keepAliveTimeout = 5_000;
  httpServer.requestTimeout = Math.max(
    120_000,
    config.get('REQUEST_TIMEOUT_MS', { infer: true }) + 60_000,
  );
  await app.listen(port);
  new Logger('Bootstrap').log(
    `${restaurantName()} API listening on port ${port} (prefix /api/v1, health /health/live, docs /api/docs)`,
  );
}

void bootstrap();
