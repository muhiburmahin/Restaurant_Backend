/**
 * Round 49C: media purge poison-row fairness.
 *
 * Pre-49C the batch (500) was the whole scan window: 500
 * permanently-failing oldest rows (traversal publicId, S3
 * selected) filled every batch and starved newer purgeable rows
 * forever. The sweep now keyset-pages oldest-first in 500-row
 * pages past failed/skipped rows until 500 rows are purged, the
 * pool is exhausted, the scan cap (2000 examined) is reached, or
 * the deadline hits. The fake below implements the where/keyset/
 * take semantics the service relies on, so paging past poison
 * rows is proven, not mocked into existence.
 */
import {
  MEDIA_DELETED_ASSET_GRACE_MS,
  MEDIA_PURGE_BATCH_SIZE,
  MEDIA_PURGE_SCAN_CAP,
  MediaService,
} from './media.service';

type Rec = Record<string, unknown>;

const NOW = new Date('2026-12-18T12:00:00Z');
const PAST_GRACE = MEDIA_DELETED_ASSET_GRACE_MS + 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

interface Row {
  id: string;
  publicId: string | null;
  deletedAt: Date | null;
}

const row = (id: string, deletedAt: Date | null, publicId?: string): Row => ({
  id,
  publicId: publicId ?? `media/2026/12/${id}.jpg`,
  deletedAt,
});

/** `count` rows oldest-first starting `startAgoMs` ago, 1s apart. */
function series(prefix: string, count: number, startAgoMs: number): Row[] {
  return Array.from({ length: count }, (_, i) =>
    row(
      `${prefix}${String(i).padStart(4, '0')}`,
      ago(startAgoMs - i * 1000),
    ),
  );
}

function rig(seed: Row[]) {
  const rows = [...seed];
  const failKeys = new Set<string>();
  const deleteCalls: string[] = [];
  let candidateQueries = 0;

  const uploadAsset = {
    findMany: jest.fn(async (args: Rec) => {
      const where = args.where as Rec;
      // Shared-key sibling query: publicId in [...], live/in-grace.
      if ((where.publicId as Rec | undefined)?.in) {
        const keys = (where.publicId as Rec).in as string[];
        const gte = ((where.OR as Rec[])[1]!.deletedAt as Rec).gte as Date;
        return rows
          .filter(
            (r) =>
              r.publicId !== null &&
              keys.includes(r.publicId) &&
              (r.deletedAt === null || r.deletedAt.getTime() >= gte.getTime()),
          )
          .map((r) => ({ publicId: r.publicId }));
      }
      candidateQueries += 1;
      const cutoff = (where.deletedAt as Rec).lt as Date;
      const or = where.OR as Rec[] | undefined;
      let out = rows.filter((r) => {
        if (!r.deletedAt || r.deletedAt.getTime() >= cutoff.getTime()) {
          return false;
        }
        if (or) {
          const keysetHit = or.some((term) => {
            const d = term.deletedAt as Rec | Date;
            if (d instanceof Date) {
              return (
                r.deletedAt!.getTime() === d.getTime() &&
                r.id > ((term.id as Rec).gt as string)
              );
            }
            return r.deletedAt!.getTime() > (d.gt as Date).getTime();
          });
          if (!keysetHit) return false;
        }
        return true;
      });
      out = [...out].sort(
        (a, b) =>
          a.deletedAt!.getTime() - b.deletedAt!.getTime() ||
          a.id.localeCompare(b.id),
      );
      return out
        .slice(0, args.take as number)
        .map((r) => ({ id: r.id, publicId: r.publicId, deletedAt: r.deletedAt }));
    }),
    deleteMany: jest.fn(async (args: Rec) => {
      const where = args.where as Rec;
      const cutoff = (where.deletedAt as Rec).lt as Date;
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i]!;
        if (
          r.id === where.id &&
          r.deletedAt !== null &&
          r.deletedAt.getTime() < cutoff.getTime() &&
          r.publicId === where.publicId
        ) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    }),
  };
  const storage = {
    delete: jest.fn(async (key: string) => {
      deleteCalls.push(key);
      if (failKeys.has(key)) throw new Error('storage unavailable');
    }),
  };
  const service = new MediaService(
    { uploadAsset } as never,
    storage as never,
    { get: () => 10 } as never,
    undefined,
  );
  return {
    service,
    rows,
    failKeys,
    deleteCalls,
    candidateQueries: () => candidateQueries,
  };
}

const failAll = (failKeys: Set<string>, rows: Row[]) => {
  for (const r of rows) if (r.publicId) failKeys.add(r.publicId);
};

describe('round49C media purge bounds', () => {
  it('pins purge cap and scan cap', () => {
    expect(MEDIA_PURGE_BATCH_SIZE).toBe(500);
    expect(MEDIA_PURGE_SCAN_CAP).toBe(2000);
    expect(MEDIA_PURGE_SCAN_CAP % MEDIA_PURGE_BATCH_SIZE).toBe(0);
  });
});

describe('round49C media purge pages past poison rows', () => {
  it('500 failing oldest + 10 purgeable newer: newer rows are purged', async () => {
    const poison = series('x', MEDIA_PURGE_BATCH_SIZE, PAST_GRACE + 1_000_000);
    const good = series('g', 10, PAST_GRACE + 1_000);
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({
      scanned: MEDIA_PURGE_BATCH_SIZE + 10,
      purged: 10,
      fileDeleteFailed: MEDIA_PURGE_BATCH_SIZE,
      capped: false,
      deadlineHit: false,
    });
    expect(rows.map((r) => r.id)).toEqual(poison.map((r) => r.id));
  });

  it('1500 failing + 600 purgeable: purge cap fills at scan cap, rest drains next tick', async () => {
    const poison = series('x', 1500, PAST_GRACE + 3_000_000);
    const good = series('g', 600, PAST_GRACE + 700_000);
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    const first = await service.purgeDeletedAssets(NOW);
    expect(first).toMatchObject({
      scanned: MEDIA_PURGE_SCAN_CAP,
      purged: MEDIA_PURGE_BATCH_SIZE,
      fileDeleteFailed: 1500,
      capped: true,
    });
    // Oldest purgeable first: the 100 newest good rows remain.
    expect(rows.filter((r) => r.id.startsWith('g')).map((r) => r.id)).toEqual(
      good.slice(500).map((r) => r.id),
    );
    const second = await service.purgeDeletedAssets(NOW);
    expect(second).toMatchObject({
      scanned: 1600,
      purged: 100,
      fileDeleteFailed: 1500,
      capped: false,
    });
    expect(rows).toHaveLength(1500);
  });

  it('500 shared-key rows do not starve newer purgeable rows', async () => {
    const shared = series('s', MEDIA_PURGE_BATCH_SIZE, PAST_GRACE + 1_000_000);
    const liveSiblings = shared.map((r) =>
      row(`live-${r.id}`, null, r.publicId!),
    );
    const good = series('g', 5, PAST_GRACE + 1_000);
    const { service, rows, deleteCalls } = rig([
      ...shared,
      ...liveSiblings,
      ...good,
    ]);
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({
      purged: 5,
      skippedSharedKey: MEDIA_PURGE_BATCH_SIZE,
      capped: false,
    });
    // Shared files were never touched; only good files deleted.
    expect(deleteCalls).toEqual(good.map((r) => r.publicId));
    expect(rows).toHaveLength(MEDIA_PURGE_BATCH_SIZE * 2);
  });

  it('keyset tie-break: poison and purgeable sharing one deletedAt', async () => {
    const same = ago(PAST_GRACE);
    const poison = Array.from({ length: MEDIA_PURGE_BATCH_SIZE }, (_, i) =>
      row(`x${String(i).padStart(4, '0')}`, same),
    );
    const good = [row('z1', same), row('z2', same)];
    const { service, rows, failKeys } = rig([...poison, ...good]);
    failAll(failKeys, poison);
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({ purged: 2, fileDeleteFailed: 500 });
    expect(rows.map((r) => r.id)).toEqual(poison.map((r) => r.id));
  });
});

describe('round49C media purge failure bounds', () => {
  it('storage-wide failure is bounded by the scan cap', async () => {
    const all = series('x', 3000, PAST_GRACE + 4_000_000);
    const { service, rows, failKeys, deleteCalls, candidateQueries } =
      rig(all);
    failAll(failKeys, all);
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({
      scanned: MEDIA_PURGE_SCAN_CAP,
      purged: 0,
      fileDeleteFailed: MEDIA_PURGE_SCAN_CAP,
      capped: true,
      deadlineHit: false,
    });
    expect(deleteCalls).toHaveLength(MEDIA_PURGE_SCAN_CAP);
    expect(candidateQueries()).toBe(
      MEDIA_PURGE_SCAN_CAP / MEDIA_PURGE_BATCH_SIZE,
    );
    expect(rows).toHaveLength(3000);
  });

  it('deadline still bounds paging: no extra page is fetched past it', async () => {
    const poison = series('x', 600, PAST_GRACE + 1_000_000);
    const { service, failKeys, candidateQueries } = rig(poison);
    failAll(failKeys, poison);
    const summary = await service.purgeDeletedAssets(NOW, 0);
    expect(summary).toMatchObject({
      scanned: MEDIA_PURGE_BATCH_SIZE,
      purged: 0,
      fileDeleteFailed: 1,
      deadlineHit: true,
    });
    expect(candidateQueries()).toBe(1);
  });
});
