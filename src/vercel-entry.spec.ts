import type { Request, Response } from 'express';
import handler from '../api/index';
import * as appBootstrap from './app.bootstrap';

describe('Vercel serverless entrypoint (api/index.ts)', () => {
  const prevJobsEnabled = process.env.JOBS_ENABLED;

  beforeEach(() => {
    delete process.env.JOBS_ENABLED;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (prevJobsEnabled === undefined) {
      delete process.env.JOBS_ENABLED;
    } else {
      process.env.JOBS_ENABLED = prevJobsEnabled;
    }
  });

  it('initializes NestJS once without calling listen() and delegates requests', async () => {
    const init = jest.fn().mockResolvedValue(undefined);
    const expressInstance = jest.fn();
    const createSpy = jest
      .spyOn(appBootstrap, 'createConfiguredApp')
      .mockResolvedValue({
        app: {
          init,
          getHttpAdapter: () => ({ getInstance: () => expressInstance }),
        } as never,
        config: {} as never,
      });

    const req = { url: '/health/live', method: 'GET' } as Request;
    const res = {} as Response;

    await handler(req, res);
    await handler(req, res);

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledTimes(1);
    expect(expressInstance).toHaveBeenCalledTimes(2);
    expect(process.env.JOBS_ENABLED).toBe('false');
  });
});
