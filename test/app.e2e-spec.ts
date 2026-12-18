/**
 * E2E skeleton against a REAL PostgreSQL database.
 *
 * This suite is opt-in and explicit — it never fakes a pass:
 *   - If TEST_DATABASE_URL is not set, the whole suite is reported as
 *     SKIPPED by Jest (visible in the output), because there is no
 *     database to verify against. Unit tests (`npm test`) are unaffected;
 *     jest.config.js only matches src/**\/*.spec.ts.
 *   - If TEST_DATABASE_URL IS set, every test runs for real and any
 *     failure (unmigrated DB, unseeded DB, broken login) fails the run.
 *
 * Prerequisites (same database, in this order):
 *   DATABASE_URL=$TEST_DATABASE_URL npx prisma migrate deploy
 *   DATABASE_URL=$TEST_DATABASE_URL npx prisma db seed
 *
 * Run:
 *   TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/ember_test \
 *     npx jest --config test/jest-e2e.json --runInBand
 *
 * Windows PowerShell:
 *   $env:TEST_DATABASE_URL="postgresql://user:pass@localhost:5432/ember_test"
 *   npx jest --config test/jest-e2e.json --runInBand
 *
 * No new dependency is needed: the app is booted on an ephemeral port and
 * exercised with the global fetch available in Node >= 18 (no supertest).
 * Seed credentials MUST be supplied via SEED_OWNER_PASSWORD /
 * SEED_DEMO_CUSTOMER_PASSWORD (there are no default passwords: the seed
 * generates random ones and prints them once, or uses the SEED_*_PASSWORD
 * values you set before seeding). Set them to the same values here.
 */
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeE2e = TEST_DATABASE_URL ? describe : describe.skip;

if (!TEST_DATABASE_URL) {
  // Make the skip impossible to miss in CI logs.
  console.warn(
    '[e2e] TEST_DATABASE_URL not set — real-PostgreSQL e2e suite SKIPPED. ' +
      'Set it (migrated + seeded test DB) to run these tests for real.',
  );
}

interface Envelope<T> {
  success: boolean;
  data: T;
  requestId: string;
}
interface LoginData {
  user: { email: string; role: string };
  tokens: { accessToken: string; refreshToken: string };
}

function requiredSeedPassword(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. There are no default seed passwords: set it ` +
        'to the password the seed printed (or the SEED_*_PASSWORD value ' +
        'you seeded with) and re-run.',
    );
  }
  return value;
}

describeE2e('Ember & Oak API (real PostgreSQL)', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let baseUrl: string;

  beforeAll(async () => {
    // Env must be in place BEFORE AppModule is imported: ConfigModule
    // validates the environment when the module graph is built.
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.NODE_ENV = 'test';
    process.env.JWT_ACCESS_SECRET =
      process.env.JWT_ACCESS_SECRET ?? 'e2e-test-secret-at-least-32-characters-long';
    process.env.JOBS_ENABLED = 'false';
    process.env.SWAGGER_ENABLED = 'true';

    const { AppModule } = await import('../src/app.module');
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    // Mirror src/main.ts routing exactly (prefix + health exclusions).
    app.setGlobalPrefix('api/v1', {
      exclude: [
        { path: 'health/live', method: RequestMethod.GET },
        { path: 'health/ready', method: RequestMethod.GET },
      ],
    });
    // Round 11: no global class-validator pipe (mirrors main.ts) —
    // every @Body/@Query parameter is validated by its Zod pipe.
    app.enableShutdownHooks();
    await app.listen(0);
    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  afterAll(async () => {
    // Close the HTTP server explicitly and wait for its 'close' event:
    // undici fetch pools keep-alive sockets, so app.close() alone can
    // leave the server handle open past Jest's 1s exit check and trigger
    // the "Jest did not exit" open-handles warning.
    const server = app?.getHttpServer();
    if (server?.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
    await app?.close();
    await moduleRef?.close();
    // Prisma engine / throttler shutdown settles asynchronously after
    // close() resolves; without a short settle Jest's 1s exit check
    // intermittently reports "Jest did not exit" even though no handles
    // remain (--detectOpenHandles is clean).
    await new Promise((r) => setTimeout(r, 1500));
  });

  async function login(email: string, password: string): Promise<LoginData> {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<LoginData>;
    expect(body.success).toBe(true);
    expect(body.data.tokens.accessToken).toBeTruthy();
    return body.data;
  }

  it('GET /health/ready is 200 with database up', async () => {
    const res = await fetch(`${baseUrl}/health/ready`, { headers: { connection: 'close' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<{ status: string; database: string }>;
    expect(body.data).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('seeded owner can log in and call GET /api/v1/auth/me', async () => {
    const { tokens, user } = await login(
      process.env.SEED_OWNER_EMAIL ?? 'owner@emberandoak.com',
      requiredSeedPassword('SEED_OWNER_PASSWORD'),
    );
    expect(user.role).toBe('OWNER');
    const res = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${tokens.accessToken}`, connection: 'close' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<{ email: string }>;
    expect(body.data.email).toBe(user.email);
  });

  it('seeded demo customer can log in', async () => {
    const { user } = await login(
      process.env.SEED_DEMO_CUSTOMER_EMAIL ?? 'demo@emberandoak.com',
      requiredSeedPassword('SEED_DEMO_CUSTOMER_PASSWORD'),
    );
    expect(user.role).toBe('CUSTOMER');
  });

  it('unauthenticated GET /api/v1/auth/me is rejected (401)', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { connection: 'close' } });
    expect(res.status).toBe(401);
  });
});
