/**
 * Round 50C: exports expiry purge poison-row fairness.
 *
 * Pre-50C the batch (500) was the whole scan window: 500
 * permanently-failing oldest rows (traversal fileUrl, S3 selected)
 * filled every batch and starved newer expired exports forever —
 * their PII files never deleted. The sweep now keyset-pages
 * oldest-first in 500-row pages until 500 files are purged, the
 * pool is exhausted, the scan cap (2000 examined) is reached, or
 * the deadline hits. The fake below implements the where/keyset/
 * take semantics the service relies on, so paging past poison rows
 * is proven, not mocked into existence.
 */
import { Logger } from '@nestjs/common';
import {
  EXPORT_PURGE_BATCH_SIZE,
  EXPORT_PURGE_BUDGET_MS,
  EXPORT_PURGE_SCAN_CAP,
  ExportsService,
} from './exports.service';

type Rec = Record<string, unknown>;

const NOW = new Date('2026-12-18T12:00:00Z');
const HOUR = 3600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

interface Row {
  id: string;
  fileUrl: string | null;
  expiresAt: Date | null;
  status: string;
}

const row = (
  id: string,
  expiresAt: Date | null,
  extra: Partial<Row> = {},
): Row => ({
  id,
  fileUrl: `exports/${id}.csv`,
  expiresAt,
  status: 'COMPLETED',
  ...extra,
});

/** `count` expired rows oldest-first starting `startAgoMs` ago, 1s apart. */
function series(prefix: string, count: number, startAgoMs: number): Row[] {
  return Array.from({ length: count }, (_, i) =>
    row(`${prefix}${String(i).padStart(4, '0')}`, ago(startAgoMs - i * 1000)),
  );
}

function rig(seed: Row[]) {
  const rows = seed.map((r) => ({ ...r }));
  const failKeys = new Set<string>();
  const deleteCalls: string[] = [];
  let candidateQueries = 0;
  let updateManyCalls = 0;

  const prisma = {
    exportJob: {
      findMany: jest.fn(async (args: Rec) => {
        candidateQueries += 1;
        const where = args.where as Rec;
        const expiresBefore = (where.expiresAt as Rec).lt as Date;
        const statuses = (where.status as Rec).in as string[];
        const or = where.OR as Rec[] | undefined;
        return rows
          .filter((r) => {
            if (!r.expiresAt || r.expiresAt.getTime() >= expiresBefore.getTime()) {
              return false;
            }
            if (r.fileUrl === null) return false;
            if (!statuses.includes(r.status)) return false;
            if (or) {
              const keysetHit = or.some((term) => {
                const e = term.expiresAt as Rec | Date;
                if (e instanceof Date) {
                  return (
                    r.expiresAt!.getTime() === e.getTime() &&
                    r.id > ((term.id as Rec).gt as string)
                  );
                }
                return r.expiresAt!.getTime() > (e.gt as Date).getTime();
              });
              if (!keysetHit) return false;
            }
            return true;
          })
          .sort(
            (a, b) =>
              a.expiresAt!.getTime() - b.expiresAt!.getTime() ||
              a.id.localeCompare(b.id),
          )
          .slice(0, args.take as number)
          .map((r) => ({
            id: r.id,
            fileUrl: r.fileUrl,
            expiresAt: r.expiresAt,
          }));
      }),
      updateMany: jest.fn(async (args: Rec) => {
        updateManyCalls += 1;
        const where = args.where as Rec;
        const ids = (where.id as Rec).in as string[];
        const statuses = (where.status as Rec).in as string[];
        const expiresBefore = (where.expiresAt as Rec).lt as Date;
        const data = args.data as Rec;
        let count = 0;
        for (const r of rows) {
          if (
            ids.includes(r.id) &&
            statuses.includes(r.status) &&
            r.expiresAt !== null &&
            r.expiresAt.getTime() < expiresBefore.getTime() &&
            r.fileUrl !== null
          ) {
            r.status = data.status as string;
            r.fileUrl = data.fileUrl as string | null;
            count += 1;
          }
        }
        return { count };
      }),
    },
  };
  const storage = {
    delete: jest.fn(async (key: string) => {
      deleteCalls.push(key);
      if (failKeys.has(key)) throw new Error('storage unavailable');
    }),
  };
  const service = new ExportsService(prisma as never, storage as never);
  return {
    service,
    rows,
    failKeys,
    deleteCalls,
    candidateQueries: () => candidateQueries,
    updateManyCalls: () => updateManyCalls,
  };
}

const failAll = (failKeys: Set<string>, rows: Row[]) => {
  for (const r of rows) if (r.fileUrl) failKeys.add(r.fileUrl);
};

describe('round50C exports expiry purge', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('pins purge cap, scan cap and budget', () => {
    expect(EXPORT_PURGE_BATCH_SIZE).toBe(500);
    expect(EXPORT_PURGE_SCAN_CAP).toBe(2000);
    expect(EXPORT_PURGE_SCAN_CAP % EXPORT_PURGE_BATCH_SIZE).toBe(0);
    expect(EXPORT_PURGE_BUDGET_MS).toBe(60_000);
  });

  it('500 failing oldest + 10 purgeable newer: newer files are purged', async () => {
    const poison = series('x', EXPORT_PURGE_BATCH_SIZE, 72 * HOUR);
    const good = series('g', 10, HOUR);
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    await expect(service.purgeExpiredExports(NOW)).resolves.toBe(10);
    // Poison rows retain fileUrl + status for the next tick.
    for (const r of rows.filter((r) => r.id.startsWith('x'))) {
      expect(r.fileUrl).toBe(`exports/${r.id}.csv`);
      expect(r.status).toBe('COMPLETED');
    }
    for (const r of rows.filter((r) => r.id.startsWith('g'))) {
      expect(r.fileUrl).toBeNull();
      expect(r.status).toBe('EXPIRED');
    }
  });

  it('1500 failing + 600 purgeable: purge cap fills at scan cap, rest drains next tick', async () => {
    const poison = series('x', 1500, 96 * HOUR);
    const good = series('g', 600, HOUR);
    const { service, rows, failKeys, candidateQueries } = rig([
      ...poison,
      ...good,
    ]);
    failAll(failKeys, poison);
    await expect(service.purgeExpiredExports(NOW)).resolves.toBe(
      EXPORT_PURGE_BATCH_SIZE,
    );
    expect(candidateQueries()).toBe(
      EXPORT_PURGE_SCAN_CAP / EXPORT_PURGE_BATCH_SIZE,
    );
    // Oldest purgeable first: the 100 newest good rows keep files.
    expect(
      rows.filter((r) => r.id.startsWith('g') && r.fileUrl !== null)
        .map((r) => r.id),
    ).toEqual(good.slice(500).map((r) => r.id));
    await expect(service.purgeExpiredExports(NOW)).resolves.toBe(100);
    expect(rows.filter((r) => r.fileUrl !== null)).toHaveLength(1500);
  });

  it('purge cap is never overshot by a delete chunk', async () => {
    // Page 1 purges 295, so page 2 reaches 495 purged mid-page and
    // the next chunk must shrink to the 5 remaining allowance.
    const poison = series('x', 205, 72 * HOUR);
    const good = series('g', 795, HOUR);
    const { service, rows, failKeys, deleteCalls } = rig([
      ...poison,
      ...good,
    ]);
    failAll(failKeys, poison);
    await expect(service.purgeExpiredExports(NOW)).resolves.toBe(
      EXPORT_PURGE_BATCH_SIZE,
    );
    expect(deleteCalls).toHaveLength(205 + EXPORT_PURGE_BATCH_SIZE);
    expect(
      rows.filter((r) => r.id.startsWith('g') && r.fileUrl !== null),
    ).toHaveLength(295);
  });

  it('keyset tie-break: poison and purgeable sharing one expiresAt', async () => {
    const same = ago(48 * HOUR);
    const poison = Array.from({ length: EXPORT_PURGE_BATCH_SIZE }, (_, i) =>
      row(`x${String(i).padStart(4, '0')}`, same),
    );
    const good = [row('z1', same), row('z2', same)];
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    await expect(service.purgeExpiredExports(NOW)).resolves.toBe(2);
    expect(rows.filter((r) => r.fileUrl !== null)).toHaveLength(
      EXPORT_PURGE_BATCH_SIZE,
    );
  });

  it('storage-wide failure is bounded by the scan cap and logged', async () => {
    const all = series('x', 3000, 120 * HOUR);
    const { service, rows, failKeys, deleteCalls, candidateQueries } =
      rig(all);
    failAll(failKeys, all);
    await expect(service.purgeExpiredExports(NOW)).resolves.toBe(0);
    expect(deleteCalls).toHaveLength(EXPORT_PURGE_SCAN_CAP);
    expect(candidateQueries()).toBe(
      EXPORT_PURGE_SCAN_CAP / EXPORT_PURGE_BATCH_SIZE,
    );
    // Every pointer retained: nothing orphaned, all retryable.
    expect(rows.filter((r) => r.fileUrl !== null)).toHaveLength(3000);
    expect(JSON.stringify(warn.mock.calls)).toContain(
      'exports.purge_scan_cap',
    );
  });

  it('deadline still bounds paging: no extra page is fetched past it', async () => {
    const all = series('g', 600, 72 * HOUR);
    const { service, rows, candidateQueries } = rig(all);
    // Budget 0: the first delete chunk (10) still starts, then the
    // deadline stops the sweep before any further chunk or page.
    await expect(service.purgeExpiredExports(NOW, 0)).resolves.toBe(10);
    expect(candidateQueries()).toBe(1);
    expect(rows.filter((r) => r.fileUrl === null)).toHaveLength(10);
    expect(JSON.stringify(warn.mock.calls)).toContain(
      'exports.purge_deadline',
    );
  });

  it('eligibility exclusions intact; only expired COMPLETED/EXPIRED files purged', async () => {
    const rows = [
      row('expired-completed', ago(HOUR)),
      row('expired-already', ago(HOUR), { status: 'EXPIRED' }),
      // Not yet expired: untouched.
      row('not-expired', new Date(NOW.getTime() + HOUR)),
      // No expiry recorded: untouched.
      row('no-expiry', null),
      // Expired but no file pointer: nothing to purge.
      row('no-file', ago(HOUR), { fileUrl: null }),
      // Expired with a file but never completed: never flipped.
      row('pending', ago(HOUR), { status: 'PENDING' }),
      row('running', ago(HOUR), { status: 'RUNNING' }),
      row('failed', ago(HOUR), { status: 'FAILED' }),
    ];
    const { service, rows: after, deleteCalls, updateManyCalls } = rig(rows);
    await expect(service.purgeExpiredExports(NOW)).resolves.toBe(2);
    expect(deleteCalls.sort()).toEqual([
      'exports/expired-already.csv',
      'exports/expired-completed.csv',
    ]);
    expect(updateManyCalls()).toBe(1);
    const byId = new Map(after.map((r) => [r.id, r]));
    expect(byId.get('expired-completed')).toMatchObject({
      status: 'EXPIRED', fileUrl: null,
    });
    expect(byId.get('not-expired')).toMatchObject({
      status: 'COMPLETED', fileUrl: 'exports/not-expired.csv',
    });
    expect(byId.get('pending')).toMatchObject({
      status: 'PENDING', fileUrl: 'exports/pending.csv',
    });
    expect(byId.get('running')).toMatchObject({
      status: 'RUNNING', fileUrl: 'exports/running.csv',
    });
    expect(byId.get('failed')).toMatchObject({
      status: 'FAILED', fileUrl: 'exports/failed.csv',
    });
  });
});
