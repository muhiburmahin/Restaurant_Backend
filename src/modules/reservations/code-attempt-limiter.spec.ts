import {
  CODE_ATTEMPT_LIMIT,
  CodeAttemptLimiter,
  hashReservationCode,
} from './code-attempt-limiter';

/** In-memory fake honouring the same semantics as the SQL upsert. */
function makeFakePrisma() {
  const rows = new Map<string, { count: number; resetAt: Date }>();
  const prisma = {
    codeVerificationAttempt: {
      findUnique: async ({ where }: { where: { codeHash: string } }) => rows.get(where.codeHash) ?? null,
      deleteMany: async ({ where }: { where: { codeHash?: string | { not: string }; resetAt?: { lte: Date } } }) => {
        let count = 0;
        for (const [hash, row] of rows) {
          const matchHash =
            where.codeHash === undefined ||
            (typeof where.codeHash === 'string'
              ? hash === where.codeHash
              : hash !== where.codeHash.not);
          const matchReset =
            where.resetAt === undefined || row.resetAt.getTime() <= where.resetAt.lte.getTime();
          if (matchHash && matchReset) {
            rows.delete(hash);
            count += 1;
          }
        }
        return { count };
      },
    },
    // Tagged-template raw upsert: values are
    // (id, codeHash, resetAt, now, now, now, resetAt, now).
    $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const [, codeHash, resetAt, now] = values as [string, string, Date, Date];
      const existing = rows.get(codeHash);
      if (!existing || existing.resetAt.getTime() <= now.getTime()) {
        rows.set(codeHash, { count: 1, resetAt });
      } else {
        existing.count += 1;
      }
      return 1;
    },
  };
  return { prisma: prisma as never, rows };
}

describe('CodeAttemptLimiter (DB-backed)', () => {
  it('stores only the hash, never the code', () => {
    expect(hashReservationCode('eo-res-1042-k7qx')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashReservationCode('EO-RES-1042-K7QX')).toBe(
      hashReservationCode(' eo-res-1042-k7qx '),
    );
  });

  it('allows up to the limit, then throws 429', async () => {
    const { prisma } = makeFakePrisma();
    const limiter = new CodeAttemptLimiter(prisma);
    for (let i = 0; i < CODE_ATTEMPT_LIMIT; i += 1) {
      await limiter.assertNotLimited('EO-RES-1-AAAA');
      await limiter.recordFailure('EO-RES-1-AAAA');
    }
    await expect(limiter.assertNotLimited('EO-RES-1-AAAA')).rejects.toMatchObject({
      status: 429,
    });
    // A different code is unaffected.
    await limiter.assertNotLimited('EO-RES-2-BBBB');
  });

  it('concurrent failures lose no increments', async () => {
    const { prisma, rows } = makeFakePrisma();
    const limiter = new CodeAttemptLimiter(prisma);
    await Promise.all(
      Array.from({ length: 20 }, () => limiter.recordFailure('EO-RES-3-CCCC')),
    );
    expect(rows.get(hashReservationCode('EO-RES-3-CCCC'))?.count).toBe(20);
  });

  it('expired window restarts at 1; clear removes the counter', async () => {
    const { prisma, rows } = makeFakePrisma();
    const limiter = new CodeAttemptLimiter(prisma);
    const hash = hashReservationCode('EO-RES-4-DDDD');
    rows.set(hash, { count: 99, resetAt: new Date(Date.now() - 1000) });
    await limiter.assertNotLimited('EO-RES-4-DDDD'); // expired: not limited
    await limiter.recordFailure('EO-RES-4-DDDD');
    expect(rows.get(hash)?.count).toBe(1);
    expect(rows.get(hash)!.resetAt.getTime()).toBeGreaterThan(Date.now());
    await limiter.clear('EO-RES-4-DDDD');
    expect(rows.has(hash)).toBe(false);
  });

  it('buckets by sequence: varying the guessed suffix shares one allowance', async () => {
    const { prisma } = makeFakePrisma();
    const limiter = new CodeAttemptLimiter(prisma);
    // Same sequence, different suffix every time (suffix guessing).
    expect(hashReservationCode('EO-RES-1042-AAA0')).toBe(
      hashReservationCode('EO-RES-1042-ZZZZ'),
    );
    for (let i = 0; i < CODE_ATTEMPT_LIMIT; i += 1) {
      await limiter.recordFailure(`EO-RES-1042-AAA${i}`);
    }
    await expect(limiter.assertNotLimited('EO-RES-1042-ZZZZ')).rejects.toMatchObject({
      status: 429,
    });
    await limiter.assertNotLimited('EO-RES-1043-ZZZZ'); // other sequence fine
  });

  it('buckets by phone: enumerating codes with a known phone trips the limit', async () => {
    const { prisma } = makeFakePrisma();
    const limiter = new CodeAttemptLimiter(prisma);
    const phone = '+12125550123';
    for (let i = 0; i < CODE_ATTEMPT_LIMIT; i += 1) {
      await limiter.recordFailure(`EO-ORD-${1000 + i}-AAAA`, phone);
    }
    // Next code in the sequence, same phone (either format): limited.
    await expect(
      limiter.assertNotLimited('EO-ORD-2000-BBBB', '212-555-0123'),
    ).rejects.toMatchObject({ status: 429 });
    // A different phone presenting a fresh code is unaffected, and a
    // successful verification clears both buckets.
    await limiter.assertNotLimited('EO-ORD-2000-BBBB', '+19999999999');
    await limiter.clear('EO-ORD-2000-BBBB', phone);
    await limiter.assertNotLimited('EO-ORD-2000-BBBB', phone);
  });

  it('opportunistic cleanup deletes other expired rows only', async () => {
    const { prisma, rows } = makeFakePrisma();
    const limiter = new CodeAttemptLimiter(prisma);
    rows.set('old-hash', { count: 5, resetAt: new Date(Date.now() - 1000) });
    rows.set('live-hash', { count: 5, resetAt: new Date(Date.now() + 60_000) });
    await limiter.recordFailure('EO-RES-5-EEEE');
    expect(rows.has('old-hash')).toBe(false);
    expect(rows.has('live-hash')).toBe(true);
  });
});
