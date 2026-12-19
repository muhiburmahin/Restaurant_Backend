import type { Request, Response } from 'express';
import { createConfiguredApp } from '../src/app.bootstrap';

type ExpressHandler = (req: Request, res: Response) => void;

let cachedHandlerPromise: Promise<ExpressHandler> | null = null;

async function getHandler(): Promise<ExpressHandler> {
  if (!cachedHandlerPromise) {
    // In-process interval jobs do not persist across serverless invocations;
    // disable by default on Vercel unless explicitly overridden.
    if (process.env.JOBS_ENABLED === undefined) {
      process.env.JOBS_ENABLED = 'false';
    }
    cachedHandlerPromise = createConfiguredApp()
      .then(async ({ app }) => {
        await app.init();
        return app.getHttpAdapter().getInstance() as unknown as ExpressHandler;
      })
      .catch((err) => {
        cachedHandlerPromise = null;
        throw err;
      });
  }
  return cachedHandlerPromise;
}

export default async function handler(req: Request, res: Response): Promise<void> {
  const expressHandler = await getHandler();
  expressHandler(req, res);
}
