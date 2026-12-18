import { EventEmitter } from 'events';
import { PERMISSIONS_KEY } from './decorators/permissions.decorator';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';
import { RequestLoggingInterceptor } from './interceptors/request-logging.interceptor';
import { JobsService } from './jobs/jobs.service';
import {
  JsonLogger,
  redact,
  redactString,
  safePath,
} from './logging/json-logger';
import {
  markHttpCounted,
  MetricsController,
  MetricsService,
} from './observability/observability';
import { OutboxService } from './outbox/outbox.service';
import { getRequestId, runWithRequestId } from './utils/request-context.util';
import {
  gracefulShutdown,
  isDraining,
  resetDrainingForTests,
} from './utils/shutdown.util';
import {
  evaluateMigrations,
  HealthController,
  loadExpectedMigrations,
} from '../modules/health/health.controller';
import { writeAudit } from '../modules/audit-logs/shared.util';
import { NotificationsService } from '../modules/notifications/notifications.service';

/**
 * Round-6 observability/ops hardening proofs:
 * readiness (DB + migrations), graceful shutdown drain, advisory-lock
 * tick exclusion, dead-letter visibility/retry, request-id propagation
 * into outbox/audit/logs, exactly-once metrics, PII-safe structured logs.
 */

describe('readiness: migration state', () => {
  const expected = [
    { name: '0001_init', checksum: 'aaa' },
    { name: '0002_next', checksum: 'bbb' },
  ];
  const applied = (name: string, checksum: string) => ({
    migration_name: name,
    checksum,
    finished_at: new Date(),
    rolled_back_at: null,
  });

  it('ok only when every expected migration is applied with matching checksum', () => {
    const state = evaluateMigrations(expected, [
      applied('0001_init', 'aaa'),
      applied('0002_next', 'bbb'),
    ]);
    expect(state.ok).toBe(true);
    expect(state.applied).toBe(2);
  });

  it('pending, failed, drifted and unknown migrations are each unready', () => {
    expect(
      evaluateMigrations(expected, [applied('0001_init', 'aaa')]).pending,
    ).toEqual(['0002_next']);
    const failed = evaluateMigrations(expected, [
      applied('0001_init', 'aaa'),
      {
        migration_name: '0002_next',
        checksum: 'bbb',
        finished_at: null,
        rolled_back_at: null,
      },
    ]);
    expect(failed.ok).toBe(false);
    expect(failed.failed).toEqual(['0002_next']);
    expect(
      evaluateMigrations(expected, [
        applied('0001_init', 'tampered'),
        applied('0002_next', 'bbb'),
      ]).drifted,
    ).toEqual(['0001_init']);
    expect(
      evaluateMigrations(expected, [
        applied('0001_init', 'aaa'),
        applied('0002_next', 'bbb'),
        applied('9999_from_newer_build', 'ccc'),
      ]).unknown,
    ).toEqual(['9999_from_newer_build']);
  });

  it('rolled-back attempts do not count as applied or failed', () => {
    const state = evaluateMigrations(expected, [
      applied('0001_init', 'aaa'),
      {
        migration_name: '0002_next',
        checksum: 'bbb',
        finished_at: new Date(),
        rolled_back_at: new Date(),
      },
    ]);
    expect(state.ok).toBe(false);
    expect(state.pending).toEqual(['0002_next']);
    expect(state.failed).toEqual([]);
  });

  it('controller: 503 when a migration is pending, ok when current, 503 while draining', async () => {
    const real = loadExpectedMigrations();
    expect(real.length).toBeGreaterThan(0);
    const rowsFor = (list: typeof real) =>
      list.map((m) => ({
        migration_name: m.name,
        checksum: m.checksum,
        finished_at: new Date(),
        rolled_back_at: null,
      }));
    const controllerWith = (rows: unknown[]) =>
      new HealthController({
        $transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
          cb({
            $executeRawUnsafe: async () => 0,
            $queryRaw: async () => rows,
          }),
      } as never);

    await expect(
      controllerWith(rowsFor(real.slice(0, -1))).ready(),
    ).rejects.toMatchObject({ status: 503 });
    const ok = await controllerWith(rowsFor(real)).ready();
    expect(ok).toMatchObject({
      status: 'ok',
      database: 'up',
      migrations: { applied: real.length, expected: real.length },
    });

    // Draining wins even over a healthy database.
    await gracefulShutdown({
      server: { close: (cb) => cb?.() },
      closeApp: async () => undefined,
    });
    expect(isDraining()).toBe(true);
    await expect(controllerWith(rowsFor(real)).ready()).rejects.toMatchObject({
      status: 503,
    });
    resetDrainingForTests();
  });

  it('controller: database error is 503, never a hang or 500', async () => {
    const controller = new HealthController({
      $transaction: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    } as never);
    await expect(controller.ready()).rejects.toMatchObject({ status: 503 });
  });
});

describe('graceful shutdown', () => {
  afterEach(() => resetDrainingForTests());

  it('marks draining, waits for in-flight close, then closes the app', async () => {
    const order: string[] = [];
    const outcome = await gracefulShutdown({
      server: {
        close: (cb) => {
          order.push('server.close');
          setTimeout(() => {
            order.push('in-flight done');
            cb?.();
          }, 20);
        },
        closeIdleConnections: () => order.push('closeIdle'),
      },
      closeApp: async () => {
        order.push('app.close');
      },
      timeoutMs: 1000,
    });
    expect(outcome).toBe('drained');
    expect(isDraining()).toBe(true);
    expect(order).toEqual([
      'server.close',
      'closeIdle',
      'in-flight done',
      'app.close',
    ]);
  });

  it('force-closes after the timeout instead of hanging forever', async () => {
    let forced = false;
    let appClosed = false;
    const outcome = await gracefulShutdown({
      server: {
        close: () => undefined, // in-flight request never finishes
        closeAllConnections: () => {
          forced = true;
        },
      },
      closeApp: async () => {
        appClosed = true;
      },
      timeoutMs: 30,
    });
    expect(outcome).toBe('forced');
    expect(forced).toBe(true);
    expect(appClosed).toBe(true);
  });
});

function jobsHarness(locked: boolean) {
  const drain = jest.fn(async () => ({ sent: 1, failed: 0, dead: 0 }));
  const deleteMany = jest.fn(async () => ({ count: 0 }));
  const prisma = {
    $transaction: jest.fn(async (arg: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      const cb = arg as (tx: unknown) => Promise<void>;
      return cb({ $queryRaw: async () => [{ locked }] });
    }),
    passwordResetToken: { deleteMany, findMany: async () => [] },
    emailVerificationToken: { deleteMany, findMany: async () => [] },
    idempotencyRecord: { deleteMany, findMany: async () => [] },
    authSession: { deleteMany, findMany: async () => [] },
    exportJob: {
      updateMany: jest.fn(async () => ({ count: 0 })),
      findMany: async () => [],
    },
    codeVerificationAttempt: { deleteMany, findMany: async () => [] },
    refreshToken: { deleteMany, findMany: async () => [] },
    invitation: {
      updateMany: jest.fn(async () => ({ count: 0 })),
      findMany: async () => [],
    },
    staffInvite: { deleteMany, findMany: async () => [] },
    outboxEvent: { deleteMany, findMany: async () => [] },
  };
  const config = { get: jest.fn(() => true) };
  const jobs = new JobsService(
    config as never,
    prisma as never,
    { drain } as never,
  );
  return { jobs, drain, prisma };
}

describe('jobs scheduler: advisory lock + shutdown', () => {
  it('locked-out tick does NO work (another instance owns the tick)', async () => {
    const { jobs, drain } = jobsHarness(false);
    const job = jest.fn(async () => undefined);
    jobs.register('domain', job);
    await expect(jobs.tick()).resolves.toBe('locked-out');
    expect(drain).not.toHaveBeenCalled();
    expect(job).not.toHaveBeenCalled();
    expect(jobs.status()).toMatchObject({
      ticksLockedOut: 1,
      lastTickOutcome: 'locked-out',
    });
  });

  it('lock holder drains outbox (with tick deadline) and runs jobs', async () => {
    const { jobs, drain } = jobsHarness(true);
    const job = jest.fn(async () => undefined);
    jobs.register('domain', job);
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(drain).toHaveBeenCalledWith(50, expect.any(Number));
    expect(job).toHaveBeenCalledTimes(1);
    expect(jobs.status().ticksRan).toBe(1);
  });

  it('overlapping tick on the same instance is skipped', async () => {
    const { jobs } = jobsHarness(true);
    let release: (() => void) | undefined;
    jobs.register(
      'slow',
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const first = jobs.tick();
    await expect(jobs.tick()).resolves.toBe('skipped-running');
    while (!release) await new Promise((r) => setTimeout(r, 1));
    release();
    await expect(first).resolves.toBe('ran');
  });

  it('onModuleDestroy waits for the in-flight tick and refuses new ticks', async () => {
    const { jobs } = jobsHarness(true);
    let release!: () => void;
    let jobFinished = false;
    jobs.register(
      'slow',
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            jobFinished = true;
            resolve();
          };
        }),
    );
    const ticking = jobs.tick();
    const destroying = jobs.onModuleDestroy();
    let destroyed = false;
    void destroying.then(() => (destroyed = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(destroyed).toBe(false); // still waiting for the tick
    release();
    await destroying;
    await ticking;
    expect(jobFinished).toBe(true);
    await expect(jobs.tick()).resolves.toBe('stopping');
  });

  it('a failing outbox drain does not skip domain jobs', async () => {
    const { jobs, drain } = jobsHarness(true);
    drain.mockRejectedValueOnce(new Error('db blip'));
    const job = jest.fn(async () => undefined);
    jobs.register('domain', job);
    await expect(jobs.tick()).resolves.toBe('ran');
    expect(job).toHaveBeenCalledTimes(1);
  });
});

function outboxHarness() {
  const rows = new Map<string, Record<string, unknown>>();
  const auditCreate = jest.fn(async (_arg: { data: Record<string, unknown> }) => ({}));
  const prisma = {
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        outboxEvent: {
          findUnique: async ({ where }: { where: { id: string } }) =>
            rows.get(where.id) ?? null,
          updateMany: async ({
            where,
            data,
          }: {
            where: { id: string; status: string };
            data: Record<string, unknown>;
          }) => {
            const row = rows.get(where.id);
            if (!row || row.status !== where.status) return { count: 0 };
            Object.assign(row, data);
            return { count: 1 };
          },
        },
        auditLog: { create: auditCreate },
      }),
    ),
    outboxEvent: {
      findMany: jest.fn(async () => [...rows.values()]),
      count: jest.fn(async () => rows.size),
      groupBy: jest.fn(async () => [
        { status: 'DEAD_LETTER', _count: { _all: 2 } },
        { status: 'PENDING', _count: { _all: 3 } },
      ]),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  return { service: new OutboxService(prisma as never), rows, auditCreate, prisma };
}

describe('dead-letter visibility + admin retry', () => {
  it('list withholds payload, surfaces request id and sanitised error', async () => {
    const { service, rows } = outboxHarness();
    rows.set('evt-1', {
      id: 'evt-1',
      eventType: 'staff.invited',
      aggregateType: 'User',
      aggregateId: 'u1',
      attempts: 5,
      lastError: 'SMTP down',
      payload: { email: 'guest@example.com', token: 'sekrit', _requestId: 'req-9' },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { items, total } = await service.listDeadLetters(10);
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      id: 'evt-1',
      requestId: 'req-9',
      lastError: 'SMTP down',
    });
    expect(JSON.stringify(items)).not.toContain('sekrit');
    expect(JSON.stringify(items)).not.toContain('guest@example.com');
  });

  it('retry resets attempts, re-queues PENDING and audit-logs the actor', async () => {
    const { service, rows, auditCreate } = outboxHarness();
    rows.set('evt-2', {
      id: 'evt-2',
      eventType: 'payment.succeeded',
      aggregateType: 'Payment',
      aggregateId: 'p1',
      status: 'DEAD_LETTER',
      attempts: 5,
      payload: { _requestId: 'req-origin' },
    });
    const result = await runWithRequestId('req-admin', () =>
      service.retryDeadLetter('evt-2', 'admin-1'),
    );
    expect(result).toEqual({
      id: 'evt-2',
      status: 'PENDING',
      eventType: 'payment.succeeded',
    });
    expect(rows.get('evt-2')).toMatchObject({ status: 'PENDING', attempts: 0 });
    const audit = auditCreate.mock.calls[0]![0];
    expect(audit.data).toMatchObject({
      actorId: 'admin-1',
      action: 'outbox.dead_letter.retry',
      entityId: 'evt-2',
    });
    expect(audit.data.after).toMatchObject({
      requestId: 'req-admin',
      originRequestId: 'req-origin',
    });
  });

  it('retry refuses non-dead-letter and missing events', async () => {
    const { service, rows } = outboxHarness();
    rows.set('evt-3', {
      id: 'evt-3',
      eventType: 'x',
      status: 'PENDING',
      attempts: 1,
      payload: {},
    });
    await expect(service.retryDeadLetter('evt-3', 'a')).rejects.toMatchObject({
      status: 409,
    });
    await expect(service.retryDeadLetter('nope', 'a')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('statusCounts zero-fills every status', async () => {
    const { service } = outboxHarness();
    await expect(service.statusCounts()).resolves.toEqual({
      PENDING: 3,
      PROCESSING: 0,
      SENT: 0,
      FAILED: 0,
      DEAD_LETTER: 2,
    });
  });
});

describe('request-id propagation', () => {
  it('enqueue stamps _requestId; drain strips it and re-opens the scope', async () => {
    const created: Array<{ data: { payload: Record<string, unknown> } }> = [];
    const event = {
      id: 'evt-9',
      aggregateType: 'Order',
      aggregateId: 'o1',
      eventType: 'order.placed',
      payload: { orderId: 'o1', _requestId: 'req-42' },
      attempts: 0,
      updatedAt: new Date(),
    };
    let claimed = false;
    const prisma = {
      $transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          $queryRaw: async () => (claimed ? [] : [{ id: 'evt-9' }]),
          outboxEvent: {
            updateMany: async () => {
              claimed = true;
              return { count: 1 };
            },
            findMany: async () => [event],
          },
        }),
      outboxEvent: { updateMany: async () => ({ count: 1 }) },
    };
    const service = new OutboxService(prisma as never);

    await runWithRequestId('req-42', () =>
      service.enqueue(
        {
          outboxEvent: {
            create: async (arg: { data: { payload: Record<string, unknown> } }) => {
              created.push(arg);
            },
          },
        } as never,
        {
          aggregateType: 'Order',
          aggregateId: 'o1',
          eventType: 'order.placed',
          payload: { orderId: 'o1' },
        },
      ),
    );
    expect(created[0]!.data.payload).toEqual({
      orderId: 'o1',
      _requestId: 'req-42',
    });

    let seenPayload: unknown;
    let seenRequestId: string | undefined;
    let seenScope: string | undefined;
    service.registerHandler('order.placed', async (e) => {
      seenPayload = e.payload;
      seenRequestId = e.requestId;
      seenScope = getRequestId();
    });
    await expect(service.drain()).resolves.toEqual({
      sent: 1,
      failed: 0,
      dead: 0,
    });
    expect(seenPayload).toEqual({ orderId: 'o1' }); // reserved key stripped
    expect(seenRequestId).toBe('req-42');
    expect(seenScope).toBe('req-42'); // ALS re-opened for handler logs/audit
  });

  it('writeAudit stamps requestId into the after-snapshot', async () => {
    const create = jest.fn(async (_arg: { data: Record<string, unknown> }) => ({}));
    const db = { auditLog: { create } };
    await runWithRequestId('req-7', () =>
      writeAudit(db as never, {
        actorId: 'u1',
        action: 'settings.update',
        entityType: 'SiteSetting',
        after: { key: 'hours' },
      }),
    );
    expect(create.mock.calls[0]![0]).toMatchObject({
      data: { after: { key: 'hours', requestId: 'req-7' } },
    });
    // No request scope (background job): snapshot untouched.
    await writeAudit(db as never, {
      action: 'job.run',
      entityType: 'Job',
      after: { key: 'x' },
    });
    expect(create.mock.calls[1]![0]).toMatchObject({
      data: { after: { key: 'x' } },
    });
  });
});

describe('metrics accuracy + permission', () => {
  it('markHttpCounted is exactly-once per request', () => {
    const req = {};
    expect(markHttpCounted(req)).toBe(true);
    expect(markHttpCounted(req)).toBe(false);
    expect(markHttpCounted({})).toBe(true);
  });

  it('guard-style error counted once even when interceptor also fires', () => {
    const metrics = new MetricsService();
    const filter = new AllExceptionsFilter(metrics);
    const request: Record<string, unknown> = {
      method: 'GET',
      url: '/api/v1/admin/metrics',
      requestId: 'req-1',
    };
    const response = Object.assign(new EventEmitter(), {
      statusCode: 403,
      writableEnded: true,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    });
    filter.catch(new Error('boom'), {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as never);
    // Interceptor finish afterwards must not double-count.
    const interceptor = new RequestLoggingInterceptor(metrics);
    interceptor.intercept(
      {
        switchToHttp: () => ({
          getRequest: () => request,
          getResponse: () => response,
        }),
      } as never,
      { handle: () => ({ pipe: () => ({}) }) } as never,
    );
    response.emit('finish');
    const counters = metrics.snapshot().counters as Record<string, number>;
    expect(counters['http.requests.5xx']).toBe(1);
    expect(counters['errors.INTERNAL_ERROR']).toBe(1);
  });

  it('metrics + dead-letter routes require settings.manage (owner/admin)', () => {
    for (const handler of [
      MetricsController.prototype.getMetrics,
      MetricsController.prototype.listDeadLetters,
      MetricsController.prototype.retryDeadLetter,
    ]) {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
        'settings.manage',
      ]);
    }
  });

  it('metrics snapshot is process-scoped and includes outbox + jobs state', async () => {
    const config = { get: jest.fn(() => true) };
    const controller = new MetricsController(
      new MetricsService(),
      config as never,
      { statusCounts: async () => ({ DEAD_LETTER: 2 }) } as never,
      { status: () => ({ enabled: true, ticksRan: 4 }) } as never,
    );
    const out = await controller.getMetrics();
    expect(out).toMatchObject({
      enabled: true,
      scope: 'process',
      outbox: { counts: { DEAD_LETTER: 2 } },
      jobs: { enabled: true, ticksRan: 4 },
    });
    expect(typeof out.instanceId).toBe('string');
  });

  it('metrics still answers when the database is down', async () => {
    const config = { get: jest.fn(() => true) };
    const controller = new MetricsController(
      new MetricsService(),
      config as never,
      {
        statusCounts: async () => {
          throw new Error('db down');
        },
      } as never,
      undefined,
    );
    const out = await controller.getMetrics();
    expect(out.outbox).toMatchObject({ counts: null });
  });
});

describe('structured logs: fields survive, PII does not', () => {
  it('safePath masks guest codes and strips query strings', () => {
    expect(safePath('/api/v1/public/reservations/EO-RES-1234/cancel?x=1')).toBe(
      '/api/v1/public/reservations/[code-redacted]/cancel',
    );
    expect(safePath('/api/v1/public/orders/ABC/track')).toBe(
      '/api/v1/public/orders/[code-redacted]/track',
    );
    expect(safePath('/api/v1/menu?token=abc')).toBe('/api/v1/menu');
  });

  it('redact keeps operational fields, drops PII and credential codes', () => {
    const out = redact({
      event: 'http.request',
      statusCode: 200,
      shippingCents: 500,
      email: 'guest@example.com',
      phone: '+1 555-123-4567',
      firstName: 'Ada',
      reservationCode: 'EO-RES-1234',
      note: 'call guest@example.com or +1 555-123-4567',
    }) as Record<string, unknown>;
    expect(out.statusCode).toBe(200);
    expect(out.shippingCents).toBe(500);
    expect(out.email).toBe('[REDACTED]');
    expect(out.phone).toBe('[REDACTED]');
    expect(out.firstName).toBe('[REDACTED]');
    expect(out.reservationCode).toBe('[REDACTED]');
    expect(out.note).not.toContain('guest@example.com');
    expect(out.note).not.toContain('555-123-4567');
    expect(redactString('mail a@b.co')).not.toContain('a@b.co');
  });

  it('JsonLogger flattens event objects and stamps the request id', () => {
    const lines: string[] = [];
    const spy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(((chunk: string) => {
        lines.push(String(chunk));
        return true;
      }) as never);
    try {
      runWithRequestId('req-log-1', () => {
        new JsonLogger('log').log(
          { event: 'http.request', method: 'GET', statusCode: 200 },
          'HTTP',
        );
      });
    } finally {
      spy.mockRestore();
    }
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      level: 'log',
      context: 'HTTP',
      requestId: 'req-log-1',
      event: 'http.request',
      method: 'GET',
      statusCode: 200,
    });
    expect(parsed.message).toBeUndefined();
  });
});

describe('notification FAILED retry (admin)', () => {
  function harness(entry: Record<string, unknown> | null) {
    const updates: Array<Record<string, unknown>> = [];
    const service = Object.create(
      NotificationsService.prototype,
    ) as NotificationsService;
    Object.assign(service, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      prisma: {
        notificationLog: {
          findUnique: async () => entry,
          updateMany: async (arg: { data: Record<string, unknown> }) => {
            updates.push(arg.data);
            return { count: 1 };
          },
        },
        auditLog: { create: jest.fn(async () => ({})) },
        consentRecord: { findFirst: async () => null },
      },
      email: { send: jest.fn(async () => ({ stubbed: false, providerRef: 'm1' })) },
      sms: { send: jest.fn(async () => ({ stubbed: false })) },
    });
    return { service, updates };
  }

  it('re-sends stored body and marks SENT', async () => {
    const { service, updates } = harness({
      id: 'log-1',
      status: 'FAILED',
      channel: 'EMAIL',
      templateKey: 'booking.confirm',
      toAddress: 'guest@example.com',
      subject: 'Confirmed',
      body: 'See you soon',
    });
    await expect(service.retryFailedLog('log-1', 'admin-1')).resolves.toEqual({
      id: 'log-1',
      status: 'SENT',
    });
    expect(updates[0]).toMatchObject({ status: 'QUEUED' });
    expect(updates[1]).toMatchObject({ status: 'SENT', providerRef: 'm1' });
  });

  it('refuses non-FAILED and body-less rows', async () => {
    const sent = harness({ id: 'l2', status: 'SENT', channel: 'EMAIL', body: 'x' });
    await expect(sent.service.retryFailedLog('l2', 'a')).rejects.toMatchObject({
      status: 409,
    });
    const empty = harness({ id: 'l3', status: 'FAILED', channel: 'EMAIL', body: '' });
    await expect(empty.service.retryFailedLog('l3', 'a')).rejects.toMatchObject({
      status: 409,
    });
    const missing = harness(null);
    await expect(missing.service.retryFailedLog('nope', 'a')).rejects.toMatchObject({
      status: 404,
    });
  });
});
