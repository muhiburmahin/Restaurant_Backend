import { Logger } from '@nestjs/common';
import { createConfiguredApp } from './app.bootstrap';
import { gracefulShutdown } from './common/utils/shutdown.util';
import { restaurantName } from './config/brand';

async function bootstrap(): Promise<void> {
  const { app, config } = await createConfiguredApp();

  // Graceful shutdown (round-6): deliberately NOT enableShutdownHooks()
  // — Nest's adapter close() destroys open connections, cutting
  // in-flight requests.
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
  try {
    await app.listen(port);
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    const msg =
      code === 'EADDRINUSE'
        ? `Port ${port} is already in use. Stop the other process or set PORT to a free port.`
        : `Failed to listen on port ${port}: ${err instanceof Error ? err.message : String(err)}`;
    new Logger('Bootstrap').error(msg);
    process.exit(1);
  }
  new Logger('Bootstrap').log(
    `${restaurantName()} API listening on port ${port} (prefix /api/v1, health /health/live, docs /api/docs)`,
  );
}

void bootstrap();
