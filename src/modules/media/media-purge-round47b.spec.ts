/**
 * Round 47B: UploadAsset file-delete retry / orphan sweep.
 *
 * Before this round a soft-deleted asset whose file removal failed
 * (or that privacy anonymize soft-deleted without touching the file)
 * kept its file forever: the row was the only publicId pointer and
 * nothing retried. The sweep retries file deletion for explicitly
 * soft-deleted rows past a 24h grace (careers resume-orphan TTL
 * precedent) and hard-deletes the row only once the file is
 * confirmed gone, mirroring the careers/exports purge order. Live /
 * "unattached" rows are never swept — references are URL strings
 * copied into content, so unattached is unprovable.
 */
import { Logger } from '@nestjs/common';
import {
  MEDIA_DELETED_ASSET_GRACE_MS,
  MEDIA_PURGE_BATCH_SIZE,
  MediaService,
} from './media.service';

type Rec = Record<string, unknown>;
interface Row extends Rec {
  id: string;
  publicId: string | null;
  deletedAt: Date | null;
  credit: string | null;
  url: string;
  fileName: string;
  mimeType: string;
}

const NOW = new Date('2026-12-18T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const PAST_GRACE = MEDIA_DELETED_ASSET_GRACE_MS + 60_000;

function row(partial: Partial<Row> & { id: string }): Row {
  return {
    publicId: `media/2026/12/${partial.id}.jpg`,
    deletedAt: null,
    credit: null,
    url: `/api/v1/public/media/${partial.id}/file`,
    fileName: `${partial.id}.jpg`,
    mimeType: 'image/jpeg',
    ...partial,
  };
}

/** Evaluate the where shapes the media service uses. */
function matches(r: Row, where: Rec): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Rec[]).some((sub) => matches(r, sub));
    const value = r[key];
    if (cond === null) return value === null || value === undefined;
    if (typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Rec;
      if (Array.isArray(c.in)) return c.in.includes(value);
      if ('not' in c) return value !== c.not;
      if (c.lt instanceof Date) {
        return value instanceof Date && value.getTime() < c.lt.getTime();
      }
      if (c.gte instanceof Date) {
        return value instanceof Date && value.getTime() >= c.gte.getTime();
      }
      throw new Error(`unsupported condition ${JSON.stringify(c)}`);
    }
    return value === cond;
  });
}

function rig(seed: Row[] = []) {
  const rows = [...seed];
  const files = new Set<string>(
    seed.map((r) => r.publicId).filter((k): k is string => k !== null),
  );
  const failKeys = new Set<string>();
  const deleteCalls: string[] = [];
  const audits: Rec[] = [];
  const hooks: {
    onStorageDelete?: (key: string) => void;
    onTransaction?: () => void;
    failRowDeleteOnce?: boolean;
    failCreate?: boolean;
  } = {};

  const uploadAsset = {
    findMany: jest.fn(async (args: Rec) => {
      let out = rows.filter((r) => matches(r, (args.where ?? {}) as Rec));
      const orderBy = args.orderBy as
        | Array<Record<string, string>>
        | undefined;
      if (orderBy) {
        out = [...out].sort((a, b) => {
          for (const term of orderBy) {
            const [field, dir] = Object.entries(term)[0]!;
            const av = a[field] as Date | string;
            const bv = b[field] as Date | string;
            const cmp =
              av instanceof Date && bv instanceof Date
                ? av.getTime() - bv.getTime()
                : String(av).localeCompare(String(bv));
            if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
          }
          return 0;
        });
      }
      if (typeof args.take === 'number') out = out.slice(0, args.take);
      return out.map((r) => ({ ...r }));
    }),
    findFirst: jest.fn(async (args: Rec) => {
      const found = rows.find((r) => matches(r, (args.where ?? {}) as Rec));
      return found ? { ...found } : null;
    }),
    updateMany: jest.fn(async (args: Rec) => {
      let count = 0;
      for (const r of rows) {
        if (matches(r, args.where as Rec)) {
          Object.assign(r, args.data as Rec);
          count += 1;
        }
      }
      return { count };
    }),
    deleteMany: jest.fn(async (args: Rec) => {
      if (hooks.failRowDeleteOnce) {
        hooks.failRowDeleteOnce = false;
        throw new Error('db down');
      }
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i]!, args.where as Rec)) rows.splice(i, 1);
      }
      return { count: before - rows.length };
    }),
    create: jest.fn(async (args: Rec) => {
      if (hooks.failCreate) throw new Error('create failed');
      const created = row(args.data as Partial<Row> & { id: string });
      rows.push(created);
      return { ...created };
    }),
  };
  const prisma: Rec = {
    uploadAsset,
    auditLog: {
      create: jest.fn(async (args: Rec) => {
        audits.push(args.data as Rec);
        return {};
      }),
    },
    $transaction: jest.fn(
      async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => {
        hooks.onTransaction?.();
        return fn(prisma);
      },
    ),
  };
  const storage = {
    put: jest.fn(async (key: string, data: Buffer) => {
      files.add(key);
      return { key, url: `/uploads/${key}`, sizeBytes: data.length };
    }),
    delete: jest.fn(async (key: string) => {
      deleteCalls.push(key);
      hooks.onStorageDelete?.(key);
      if (failKeys.has(key)) throw new Error('storage unavailable');
      files.delete(key); // rm force: absent file is confirmed gone
    }),
    get: jest.fn(async () => Buffer.from('x')),
  };
  const registered: Array<{ name: string; job: (now: Date) => Promise<void> }> =
    [];
  const jobs = {
    register: jest.fn((name: string, job: (now: Date) => Promise<void>) => {
      registered.push({ name, job });
    }),
  };
  const service = new MediaService(
    prisma as never,
    storage as never,
    { get: () => 10 } as never,
    jobs as never,
  );
  return { service, rows, files, failKeys, deleteCalls, audits, hooks, registered };
}

describe('round47B: purgeDeletedAssets eligibility', () => {
  it('purges only soft-deleted rows past grace; live/unattached and in-grace rows are never touched', async () => {
    const { service, rows, files, deleteCalls } = rig([
      row({ id: 'live-unattached' }),
      row({ id: 'in-grace', deletedAt: ago(60_000) }),
      row({ id: 'past-grace', deletedAt: ago(PAST_GRACE) }),
    ]);
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({ scanned: 1, purged: 1 });
    expect(rows.map((r) => r.id).sort()).toEqual(['in-grace', 'live-unattached']);
    expect(deleteCalls).toEqual(['media/2026/12/past-grace.jpg']);
    expect(files.has('media/2026/12/live-unattached.jpg')).toBe(true);
    expect(files.has('media/2026/12/in-grace.jpg')).toBe(true);
  });

  it('grace boundary is strict: exactly 24h old is kept, 1ms past is purged', async () => {
    const atBoundary = rig([
      row({ id: 'edge', deletedAt: ago(MEDIA_DELETED_ASSET_GRACE_MS) }),
    ]);
    expect((await atBoundary.service.purgeDeletedAssets(NOW)).scanned).toBe(0);
    expect(atBoundary.rows).toHaveLength(1);

    const pastBoundary = rig([
      row({ id: 'edge', deletedAt: ago(MEDIA_DELETED_ASSET_GRACE_MS + 1) }),
    ]);
    expect((await pastBoundary.service.purgeDeletedAssets(NOW)).purged).toBe(1);
    expect(pastBoundary.rows).toHaveLength(0);
  });

  it('private resume assets are swept as a backstop once soft-deleted past grace, never while live', async () => {
    const { service, rows } = rig([
      row({
        id: 'resume-live',
        publicId: 'resumes/resume-live.pdf',
        credit: 'private:resume',
        url: 'private://resume/resume-live',
      }),
      row({
        id: 'resume-deleted',
        publicId: 'resumes/resume-deleted.pdf',
        credit: 'private:resume',
        url: 'private://resume/resume-deleted',
        deletedAt: ago(PAST_GRACE),
      }),
    ]);
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary.purged).toBe(1);
    expect(rows.map((r) => r.id)).toEqual(['resume-live']);
  });

  it('a null publicId row is hard-deleted with no storage call (no pointer exists)', async () => {
    const { service, rows, deleteCalls } = rig([
      row({ id: 'no-pointer', publicId: null, deletedAt: ago(PAST_GRACE) }),
    ]);
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary.purged).toBe(1);
    expect(rows).toHaveLength(0);
    expect(deleteCalls).toEqual([]);
  });
});

describe('round47B: purgeDeletedAssets failure/retry order', () => {
  it('file-delete failure keeps row + pointer; next tick retries and purges', async () => {
    const { service, rows, files, failKeys } = rig([
      row({ id: 'stuck', deletedAt: ago(PAST_GRACE) }),
    ]);
    failKeys.add('media/2026/12/stuck.jpg');
    const first = await service.purgeDeletedAssets(NOW);
    expect(first).toMatchObject({ scanned: 1, purged: 0, fileDeleteFailed: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.publicId).toBe('media/2026/12/stuck.jpg');
    expect(files.has('media/2026/12/stuck.jpg')).toBe(true);

    failKeys.clear();
    const second = await service.purgeDeletedAssets(NOW);
    expect(second.purged).toBe(1);
    expect(rows).toHaveLength(0);
    expect(files.size).toBe(0);
  });

  it('already-absent file counts as confirmed gone and the row is purged', async () => {
    const { service, rows, files } = rig([
      row({ id: 'gone', deletedAt: ago(PAST_GRACE) }),
    ]);
    files.clear(); // initial media.delete already removed it
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary.purged).toBe(1);
    expect(rows).toHaveLength(0);
  });

  it('row-delete failure after file removal retries next tick via absent file', async () => {
    const { service, rows, files, hooks } = rig([
      row({ id: 'rowstuck', deletedAt: ago(PAST_GRACE) }),
    ]);
    hooks.failRowDeleteOnce = true;
    const first = await service.purgeDeletedAssets(NOW);
    expect(first).toMatchObject({ purged: 0, rowDeleteFailed: 1 });
    expect(rows).toHaveLength(1);
    expect(files.size).toBe(0);

    const second = await service.purgeDeletedAssets(NOW);
    expect(second.purged).toBe(1);
    expect(rows).toHaveLength(0);
  });

  it('a row restored between selection and hard-delete is left alone', async () => {
    const { service, rows, hooks } = rig([
      row({ id: 'restored', deletedAt: ago(PAST_GRACE) }),
    ]);
    hooks.onStorageDelete = () => {
      rows[0]!.deletedAt = null;
    };
    const summary = await service.purgeDeletedAssets(NOW);
    expect(summary).toMatchObject({ purged: 0, skippedChanged: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.deletedAt).toBeNull();
  });
});

describe('round47B: purgeDeletedAssets bounds and shared keys', () => {
  it('caps at the batch size, oldest first, and drains the rest next tick', async () => {
    const seed = Array.from({ length: MEDIA_PURGE_BATCH_SIZE + 1 }, (_, i) =>
      row({
        id: `a${String(i).padStart(4, '0')}`,
        deletedAt: ago(PAST_GRACE + (MEDIA_PURGE_BATCH_SIZE - i) * 1000),
      }),
    );
    const { service, rows } = rig(seed);
    const first = await service.purgeDeletedAssets(NOW);
    expect(first).toMatchObject({
      scanned: MEDIA_PURGE_BATCH_SIZE,
      purged: MEDIA_PURGE_BATCH_SIZE,
      capped: true,
    });
    // The one survivor is the most recently deleted (oldest first).
    expect(rows.map((r) => r.id)).toEqual([
      `a${String(MEDIA_PURGE_BATCH_SIZE).padStart(4, '0')}`,
    ]);
    const second = await service.purgeDeletedAssets(NOW);
    expect(second.purged).toBe(1);
    expect(rows).toHaveLength(0);
  });

  it('deadline stops starting new rows; the remainder waits for the next tick', async () => {
    const { service, rows } = rig([
      row({ id: 'one', deletedAt: ago(PAST_GRACE + 2000) }),
      row({ id: 'two', deletedAt: ago(PAST_GRACE + 1000) }),
      row({ id: 'three', deletedAt: ago(PAST_GRACE) }),
    ]);
    const summary = await service.purgeDeletedAssets(NOW, 0);
    expect(summary).toMatchObject({ purged: 1, deadlineHit: true });
    expect(rows.map((r) => r.id).sort()).toEqual(['three', 'two']);
  });

  it('never deletes a file a live sibling row still points at; purges once the sibling passes grace', async () => {
    const shared = 'media/2026/12/shared.jpg';
    const { service, rows, files } = rig([
      row({ id: 'deleted', publicId: shared, deletedAt: ago(PAST_GRACE) }),
      row({ id: 'live', publicId: shared }),
    ]);
    const first = await service.purgeDeletedAssets(NOW);
    expect(first).toMatchObject({ purged: 0, skippedSharedKey: 1 });
    expect(files.has(shared)).toBe(true);
    expect(rows).toHaveLength(2);

    rows.find((r) => r.id === 'live')!.deletedAt = ago(PAST_GRACE);
    const second = await service.purgeDeletedAssets(NOW);
    expect(second.purged).toBe(2);
    expect(rows).toHaveLength(0);
    expect(files.has(shared)).toBe(false);
  });
});

describe('round47B: delete path order fixes', () => {
  it('soft-deletes first: a failed file removal keeps the pointer for the sweep', async () => {
    const { service, rows, files, failKeys } = rig([row({ id: 'victim' })]);
    failKeys.add('media/2026/12/victim.jpg');
    const result = await service.delete('victim', 'admin-1');
    expect(result).toEqual({ deleted: true, id: 'victim', fileRemoved: false });
    expect(rows[0]!.deletedAt).toBeInstanceOf(Date);
    expect(rows[0]!.publicId).toBe('media/2026/12/victim.jpg');
    expect(files.has('media/2026/12/victim.jpg')).toBe(true);

    // The sweep finishes the job once grace passes and storage recovers.
    failKeys.clear();
    const later = new Date(
      rows[0]!.deletedAt!.getTime() + MEDIA_DELETED_ASSET_GRACE_MS + 1,
    );
    expect((await service.purgeDeletedAssets(later)).purged).toBe(1);
    expect(rows).toHaveLength(0);
    expect(files.size).toBe(0);
  });

  it('concurrent delete loses the CAS: 404, no audit, grace clock not reset', async () => {
    const { service, rows, audits, hooks, deleteCalls } = rig([
      row({ id: 'raced' }),
    ]);
    const winnerDeletedAt = ago(60_000);
    hooks.onTransaction = () => {
      rows[0]!.deletedAt = winnerDeletedAt;
    };
    await expect(service.delete('raced', 'admin-1')).rejects.toMatchObject({
      status: 404,
    });
    expect(rows[0]!.deletedAt).toBe(winnerDeletedAt);
    expect(audits).toHaveLength(0);
    expect(deleteCalls).toEqual([]);
  });

  it('delete keeps a shared file while a live sibling points at it', async () => {
    const shared = 'media/2026/12/shared.jpg';
    const { service, rows, files } = rig([
      row({ id: 'one', publicId: shared }),
      row({ id: 'two', publicId: shared }),
    ]);
    const result = await service.delete('one', 'admin-1');
    expect(result.fileRemoved).toBe(false);
    expect(files.has(shared)).toBe(true);
    expect(rows.find((r) => r.id === 'two')!.deletedAt).toBeNull();
  });
});

describe('round47B: upload rollback and job registration', () => {
  it('upload rollback delete failure logs the storage key instead of orphaning silently', async () => {
    const { service, hooks } = rig([]);
    hooks.failCreate = true;
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      // The generated key is unknown upfront, so make every delete throw.
      const svc = service as unknown as {
        storage: { delete: jest.Mock };
      };
      svc.storage.delete.mockRejectedValue(new Error('disk gone'));
      const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      await expect(
        service.upload(
          { buffer: png, originalname: 'x.png', mimetype: 'image/png', size: png.length },
          {},
          'admin-1',
        ),
      ).rejects.toThrow('create failed');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'media.upload_rollback_delete_failed',
          storageKey: expect.stringMatching(/^media\/\d{4}\/\d{2}\/.+\.png$/),
        }),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('registers media.purge-deleted-assets once and the handler sweeps', async () => {
    const { service, rows, registered } = rig([
      row({ id: 'old', deletedAt: ago(PAST_GRACE) }),
    ]);
    service.onModuleInit();
    service.onModuleInit();
    expect(registered).toHaveLength(1);
    expect(registered[0]!.name).toBe('media.purge-deleted-assets');
    await registered[0]!.job(NOW);
    expect(rows).toHaveLength(0);
  });
});
