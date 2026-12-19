import { PrismaService } from './prisma.service';

describe('PrismaService startup & health lifecycle', () => {
  let service: PrismaService;

  beforeEach(() => {
    process.env.DATABASE_URL =
      process.env.DATABASE_URL ||
      'postgresql://ember:ember-local-password@localhost:5432/ember_oak?schema=public';
    service = new PrismaService();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await service.onModuleDestroy();
  });

  it('connects cleanly when the database is available', async () => {
    const connectSpy = jest.spyOn(service, '$connect').mockResolvedValue(undefined);
    const disconnectSpy = jest.spyOn(service, '$disconnect').mockResolvedValue(undefined);

    await service.onModuleInit();

    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(service.isConnected).toBe(true);

    await service.onModuleDestroy();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(service.isConnected).toBe(false);
  });

  it('does not throw or block startup when $connect() rejects', async () => {
    jest
      .spyOn(service, '$connect')
      .mockRejectedValue(new Error("Can't reach database server at localhost:5432"));
    jest.spyOn(service, '$disconnect').mockResolvedValue(undefined);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(service.isConnected).toBe(false);
  });

  it('bounds a hanging $connect() with a timeout so HTTP startup never stalls', async () => {
    jest.spyOn(service, '$connect').mockImplementation(() => new Promise<void>(() => undefined));
    jest.spyOn(service, '$disconnect').mockResolvedValue(undefined);

    const started = Date.now();
    const ok = await service.tryConnectBounded(50);
    const elapsed = Date.now() - started;

    expect(ok).toBe(false);
    expect(service.isConnected).toBe(false);
    expect(elapsed).toBeLessThan(1000);
  });

  it('ping() returns true when query succeeds and false when query fails', async () => {
    jest.spyOn(service, '$disconnect').mockResolvedValue(undefined);
    jest.spyOn(service, '$queryRaw').mockResolvedValueOnce([{ '?column?': 1 }]);
    expect(await service.ping(200)).toBe(true);
    expect(service.isConnected).toBe(true);

    jest.spyOn(service, '$queryRaw').mockRejectedValueOnce(new Error('db down'));
    expect(await service.ping(200)).toBe(false);
    expect(service.isConnected).toBe(false);
  });
});
