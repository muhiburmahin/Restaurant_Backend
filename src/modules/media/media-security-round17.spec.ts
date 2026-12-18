/**
 * Round-17B media review:
 * 1. Download filenames kept unicode bidi-override/control characters:
 *    a crafted originalname (e.g. "photo\u202Efdp.pdf") could visually
 *    spoof the saved file's extension in the browser/OS download UI.
 * 2. The media-library list excluded private assets by credit prefix
 *    only; an asset marked private by its private:// URL alone (the
 *    other half of isPrivateAsset) would still be enumerated.
 */
import { MediaService, safeDownloadFileName } from './media.service';

describe('round17B: safeDownloadFileName', () => {
  it('strips bidi overrides, controls, quotes and backslashes', () => {
    expect(safeDownloadFileName('photo\u202Efdp.pdf')).toBe('photofdp.pdf');
    expect(safeDownloadFileName('a\u2066b\u2069c.png')).toBe('abc.png');
    expect(safeDownloadFileName('evil"\r\nSet-Cookie: x.jpg')).toBe(
      'evilSet-Cookie: x.jpg',
    );
    expect(safeDownloadFileName('..\\..\\secret.png')).toBe('....secret.png');
  });

  it('keeps ordinary unicode names and falls back when empty', () => {
    expect(safeDownloadFileName('café menu.jpg')).toBe('café menu.jpg');
    expect(safeDownloadFileName('\u202E\r\n')).toBe('file');
    expect(safeDownloadFileName('')).toBe('file');
  });
});

describe('round17B: media list private-asset exclusion', () => {
  it('excludes assets private by credit prefix OR private:// URL', async () => {
    const findMany = jest.fn(async () => []);
    const count = jest.fn(async () => 0);
    const service = new MediaService(
      { uploadAsset: { findMany, count } } as never,
      {} as never,
      { get: () => 10 } as never,
    );
    await service.list({ page: 1, limit: 20, skip: 0, take: 20 } as never);
    const where = (findMany.mock.calls as unknown as Array<[{ where: unknown }]>)[0]![0]
      .where;
    expect(where).toMatchObject({
      deletedAt: null,
      NOT: { credit: { startsWith: 'private:', mode: 'insensitive' } },
      AND: [{ NOT: { url: { startsWith: 'private://' } } }],
    });
  });
});
