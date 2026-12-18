/**
 * Round 50C: careers resume purge poison-row fairness.
 *
 * Pre-50C the batch (500) was the whole scan window: 500
 * permanently-failing oldest rows (traversal publicId, S3 selected)
 * filled every batch and starved newer purgeable resumes forever.
 * The sweep now keyset-pages oldest-first in 500-row pages until
 * 500 rows are purged, the pool is exhausted, the scan cap (2000
 * examined) is reached, or the deadline hits. The fake below
 * implements the SQL eligibility/keyset/LIMIT semantics the service
 * relies on (credit, soft-deleted any age OR unclaimed >24h and
 * NOT EXISTS referenced), so paging past poison rows is proven, not
 * mocked into existence.
 */
import { Logger } from '@nestjs/common';
import {
  CAREERS_RESUME_PURGE_BATCH_SIZE,
  CAREERS_RESUME_PURGE_BUDGET_MS,
  CAREERS_RESUME_PURGE_SCAN_CAP,
  CareersService,
  PRIVATE_RESUME_CREDIT,
} from './careers.service';

type Rec = Record<string, unknown>;

const NOW = new Date('2026-12-18T12:00:00Z');
const HOUR = 3600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

interface AssetRow {
  id: string;
  publicId: string | null;
  createdAt: Date;
  deletedAt: Date | null;
  credit: string | null;
}
interface ApplicationRow {
  id: string;
  status: string;
  updatedAt: Date;
  email: string;
  resumeUrl: string | null;
}

const asset = (
  id: string,
  createdAt: Date,
  extra: Partial<AssetRow> = {},
): AssetRow => ({
  id,
  publicId: `resumes/${id}.pdf`,
  createdAt,
  deletedAt: null,
  credit: PRIVATE_RESUME_CREDIT,
  ...extra,
});

/** `count` unclaimed rows oldest-first starting `startAgoMs` ago, 1s apart. */
function series(prefix: string, count: number, startAgoMs: number): AssetRow[] {
  return Array.from({ length: count }, (_, i) =>
    asset(
      `${prefix}${String(i).padStart(4, '0')}`,
      ago(startAgoMs - i * 1000),
    ),
  );
}

function rig(seed: AssetRow[], applications: ApplicationRow[] = []) {
  const rows = [...seed];
  const apps = applications.map((a) => ({ ...a }));
  const failKeys = new Set<string>();
  const rowDeleteFailIds = new Set<string>();
  /** Ids the page race-guard query reports referenced anyway. */
  const racedReferencedIds = new Set<string>();
  const deleteCalls: string[] = [];
  let candidateQueries = 0;

  const prisma = {
    jobApplication: {
      findMany: jest.fn(async (args: Rec) => {
        const where = args.where as Rec;
        // Round 55C: page reference race-guard (resumeUrl IN list),
        // including ids that became referenced after selection.
        if (where.resumeUrl) {
          const urls = (where.resumeUrl as Rec).in as string[];
          const found = apps
            .filter((a) => a.resumeUrl !== null && urls.includes(a.resumeUrl))
            .map((a) => ({ resumeUrl: a.resumeUrl }));
          for (const id of racedReferencedIds) {
            const url = `asset:${id}`;
            if (urls.includes(url)) found.push({ resumeUrl: url });
          }
          return found;
        }
        const updatedBefore = (where.updatedAt as Rec).lt as Date;
        const notContains = ((where.email as Rec).not as Rec)
          .contains as string;
        return apps
          .filter(
            (a) =>
              a.status === where.status &&
              a.updatedAt.getTime() < updatedBefore.getTime() &&
              !a.email.includes(notContains),
          )
          .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
          .slice(0, args.take as number)
          .map((a) => ({ id: a.id }));
      }),
      updateMany: jest.fn(async (args: Rec) => {
        const where = args.where as Rec;
        const ids = (where.id as Rec).in as string[];
        const updatedBefore = (where.updatedAt as Rec).lt as Date;
        const data = args.data as Rec;
        let count = 0;
        for (const a of apps) {
          if (
            ids.includes(a.id) &&
            a.status === where.status &&
            a.updatedAt.getTime() < updatedBefore.getTime()
          ) {
            a.email = data.email as string;
            a.resumeUrl = data.resumeUrl as string | null;
            count += 1;
          }
        }
        return { count };
      }),
      count: jest.fn(async (args: Rec) => {
        const resumeUrl = (args.where as Rec).resumeUrl as string;
        if (racedReferencedIds.has(resumeUrl.slice('asset:'.length))) {
          return 1;
        }
        return apps.filter((a) => a.resumeUrl === resumeUrl).length;
      }),
    },
    // Implements the purge SQL: credit match, (deletedAt any age OR
    // createdAt < orphanCutoff), (deletedAt OR NOT EXISTS referenced),
    // optional (createdAt, id) keyset fragment, oldest-first, LIMIT.
    $queryRaw: jest.fn(async (...args: unknown[]) => {
      candidateQueries += 1;
      const credit = args[1] as string;
      const orphanCutoff = args[2] as Date;
      const keysetValues = (args[3] as { values: unknown[] }).values;
      const take = args[4] as number;
      const after =
        keysetValues.length === 3
          ? {
              createdAt: keysetValues[0] as Date,
              id: keysetValues[2] as string,
            }
          : undefined;
      return rows
        .filter((r) => {
          if (r.credit !== credit) return false;
          if (
            r.deletedAt === null &&
            r.createdAt.getTime() >= orphanCutoff.getTime()
          ) {
            return false;
          }
          if (
            r.deletedAt === null &&
            apps.some((a) => a.resumeUrl === `asset:${r.id}`)
          ) {
            return false;
          }
          if (after) {
            const t = r.createdAt.getTime();
            const at = after.createdAt.getTime();
            if (!(t > at || (t === at && r.id > after.id))) return false;
          }
          return true;
        })
        .sort(
          (a, b) =>
            a.createdAt.getTime() - b.createdAt.getTime() ||
            a.id.localeCompare(b.id),
        )
        .slice(0, take)
        .map((r) => ({
          id: r.id,
          publicId: r.publicId,
          createdAt: r.createdAt,
          deletedAt: r.deletedAt,
        }));
    }),
    uploadAsset: {
      delete: jest.fn(async (args: Rec) => {
        const id = (args.where as Rec).id as string;
        if (rowDeleteFailIds.has(id)) throw new Error('row already gone');
        const index = rows.findIndex((r) => r.id === id);
        if (index === -1) throw new Error('row already gone');
        rows.splice(index, 1);
        return { id };
      }),
    },
  };
  const storage = {
    delete: jest.fn(async (key: string) => {
      deleteCalls.push(key);
      if (failKeys.has(key)) throw new Error('storage unavailable');
    }),
  };
  const service = new CareersService(prisma as never, storage as never);
  return {
    service,
    rows,
    apps,
    failKeys,
    rowDeleteFailIds,
    racedReferencedIds,
    deleteCalls,
    candidateQueries: () => candidateQueries,
  };
}

const failAll = (failKeys: Set<string>, rows: AssetRow[]) => {
  for (const r of rows) if (r.publicId) failKeys.add(r.publicId);
};

describe('round50C careers resume purge', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('pins purge cap, scan cap and budget', () => {
    expect(CAREERS_RESUME_PURGE_BATCH_SIZE).toBe(500);
    expect(CAREERS_RESUME_PURGE_SCAN_CAP).toBe(2000);
    expect(CAREERS_RESUME_PURGE_SCAN_CAP % CAREERS_RESUME_PURGE_BATCH_SIZE)
      .toBe(0);
    expect(CAREERS_RESUME_PURGE_BUDGET_MS).toBe(60_000);
  });

  it('500 failing oldest + 10 purgeable newer: newer rows are purged', async () => {
    const poison = series('x', CAREERS_RESUME_PURGE_BATCH_SIZE, 72 * HOUR);
    const good = series('g', 10, 25 * HOUR);
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    const summary = await service.purgeExpiredResumes(NOW);
    expect(summary).toMatchObject({
      scanned: CAREERS_RESUME_PURGE_BATCH_SIZE + 10,
      purgedAssets: 10,
      fileDeleteFailed: CAREERS_RESUME_PURGE_BATCH_SIZE,
      capped: false,
      deadlineHit: false,
    });
    // Poison rows keep row + pointer for the next tick.
    expect(rows.map((r) => r.id)).toEqual(poison.map((r) => r.id));
  });

  it('1500 failing + 600 purgeable: purge cap fills at scan cap, rest drains next tick', async () => {
    const poison = series('x', 1500, 96 * HOUR);
    const good = series('g', 600, 25 * HOUR);
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    const first = await service.purgeExpiredResumes(NOW);
    expect(first).toMatchObject({
      scanned: CAREERS_RESUME_PURGE_SCAN_CAP,
      purgedAssets: CAREERS_RESUME_PURGE_BATCH_SIZE,
      fileDeleteFailed: 1500,
      capped: true,
    });
    // Oldest purgeable first: the 100 newest good rows remain.
    expect(rows.filter((r) => r.id.startsWith('g')).map((r) => r.id)).toEqual(
      good.slice(500).map((r) => r.id),
    );
    const second = await service.purgeExpiredResumes(NOW);
    expect(second).toMatchObject({
      scanned: 1600,
      purgedAssets: 100,
      fileDeleteFailed: 1500,
      capped: false,
    });
    expect(rows).toHaveLength(1500);
  });

  it('keyset tie-break: poison and purgeable sharing one createdAt', async () => {
    const same = ago(48 * HOUR);
    const poison = Array.from({ length: CAREERS_RESUME_PURGE_BATCH_SIZE }, (_, i) =>
      asset(`x${String(i).padStart(4, '0')}`, same),
    );
    const good = [asset('z1', same), asset('z2', same)];
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    const summary = await service.purgeExpiredResumes(NOW);
    expect(summary).toMatchObject({ purgedAssets: 2, fileDeleteFailed: 500 });
    expect(rows.map((r) => r.id)).toEqual(poison.map((r) => r.id));
  });

  it('storage-wide failure is bounded by the scan cap and logged', async () => {
    const all = series('x', 3000, 120 * HOUR);
    const { service, rows, failKeys, deleteCalls, candidateQueries } =
      rig(all);
    failAll(failKeys, all);
    const summary = await service.purgeExpiredResumes(NOW);
    expect(summary).toMatchObject({
      scanned: CAREERS_RESUME_PURGE_SCAN_CAP,
      purgedAssets: 0,
      fileDeleteFailed: CAREERS_RESUME_PURGE_SCAN_CAP,
      capped: true,
      deadlineHit: false,
    });
    expect(deleteCalls).toHaveLength(CAREERS_RESUME_PURGE_SCAN_CAP);
    expect(candidateQueries()).toBe(
      CAREERS_RESUME_PURGE_SCAN_CAP / CAREERS_RESUME_PURGE_BATCH_SIZE,
    );
    expect(rows).toHaveLength(3000);
    expect(JSON.stringify(warn.mock.calls)).toContain(
      'careers.resume_purge_scan_cap',
    );
  });

  it('deadline still bounds paging: no extra page is fetched past it', async () => {
    const poison = series('x', 600, 72 * HOUR);
    const { service, failKeys, candidateQueries } = rig(poison);
    failAll(failKeys, poison);
    const summary = await service.purgeExpiredResumes(NOW, 0);
    expect(summary).toMatchObject({
      scanned: CAREERS_RESUME_PURGE_BATCH_SIZE,
      purgedAssets: 0,
      fileDeleteFailed: 1,
      deadlineHit: true,
    });
    expect(candidateQueries()).toBe(1);
  });

  it('eligibility exclusions intact; referenced in-retention resumes untouched', async () => {
    const old = ago(48 * HOUR);
    const rows = [
      // Referenced + not deleted: excluded in SQL, never touched.
      asset('referenced-old', old),
      // Unclaimed but inside the 24h TTL: excluded.
      asset('young-unclaimed', ago(HOUR)),
      // Soft-deleted at any age: purgeable even inside 24h.
      asset('young-deleted', ago(HOUR), { deletedAt: ago(HOUR / 2) }),
      // Soft-deleted arm bypasses the reference check (existing
      // semantics: anonymize marks deleted and nulls the pointer).
      asset('deleted-referenced', old, { deletedAt: ago(HOUR) }),
      // Not a private resume asset: excluded whatever its age/state.
      asset('other-credit', old, { credit: null, deletedAt: ago(HOUR) }),
      // Unclaimed past 24h, unreferenced: purgeable.
      asset('orphan-old', old),
      // No storage pointer: row alone is removed.
      asset('null-public-id', old, { publicId: null }),
      // Unreferenced at selection, referenced by its turn: the
      // loop race guard skips it.
      asset('raced', old),
      // Referenced only by a REJECTED application past retention:
      // anonymized in step 1, so purgeable in step 2 same tick.
      asset('rejected-asset', old),
    ];
    const applications: ApplicationRow[] = [
      {
        id: 'app-live', status: 'REVIEWING', updatedAt: ago(HOUR),
        email: 'live@example.com', resumeUrl: 'asset:referenced-old',
      },
      {
        id: 'app-deleted', status: 'REJECTED', updatedAt: ago(HOUR),
        email: 'gone@example.com', resumeUrl: 'asset:deleted-referenced',
      },
      {
        id: 'app-rejected-old', status: 'REJECTED',
        updatedAt: ago(400 * 24 * HOUR),
        email: 'old@example.com', resumeUrl: 'asset:rejected-asset',
      },
    ];
    const rigged = rig(rows, applications);
    rigged.racedReferencedIds.add('raced');
    const summary = await rigged.service.purgeExpiredResumes(NOW);
    expect(summary).toMatchObject({
      anonymizedApplications: 1,
      purgedAssets: 5,
      skippedReferenced: 1,
      fileDeleteFailed: 0,
      capped: false,
    });
    expect(rigged.rows.map((r) => r.id).sort()).toEqual([
      'other-credit', 'raced', 'referenced-old', 'young-unclaimed',
    ]);
    expect(rigged.deleteCalls.sort()).toEqual([
      'resumes/deleted-referenced.pdf',
      'resumes/orphan-old.pdf',
      'resumes/rejected-asset.pdf',
      'resumes/young-deleted.pdf',
    ]);
    // The anonymized application's pointer was scrubbed.
    expect(
      rigged.apps.find((a) => a.id === 'app-rejected-old')?.resumeUrl,
    ).toBeNull();
  });

  it('row-delete failure counts and pages past instead of aborting', async () => {
    const poison = series('x', CAREERS_RESUME_PURGE_BATCH_SIZE, 72 * HOUR);
    const good = series('g', 3, 25 * HOUR);
    const rigged = rig([...poison, ...good]);
    for (const r of poison) rigged.rowDeleteFailIds.add(r.id);
    const summary = await rigged.service.purgeExpiredResumes(NOW);
    expect(summary).toMatchObject({
      purgedAssets: 3,
      rowDeleteFailed: CAREERS_RESUME_PURGE_BATCH_SIZE,
      fileDeleteFailed: 0,
    });
    expect(rigged.rows).toHaveLength(CAREERS_RESUME_PURGE_BATCH_SIZE);
  });
});
