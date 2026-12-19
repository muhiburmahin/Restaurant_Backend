import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, type UploadApiOptions, type UploadResponseCallback } from 'cloudinary';
import { Writable } from 'stream';
import type { Env } from '../../config/env.schema';
import { StorageService } from './storage.service';

function makeConfig(overrides: Partial<Env> = {}): ConfigService<Env, true> {
  const values: Record<string, unknown> = {
    STORAGE_DRIVER: 'cloudinary',
    UPLOAD_DIR: './uploads',
    MAX_UPLOAD_MB: 5,
    CLOUDINARY_CLOUD_NAME: 'ember-oak-demo',
    CLOUDINARY_API_KEY: '1234567890',
    CLOUDINARY_API_SECRET: 'super-secret-api-key',
    ...overrides,
  };
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService<Env, true>;
}

describe('StorageService (Cloudinary & Local)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects path traversal keys across all drivers', async () => {
    const service = new StorageService(makeConfig());
    await expect(service.put('../evil.jpg', Buffer.from('abc'))).rejects.toThrow(
      'Invalid file key.',
    );
    await expect(service.get('..\\evil.jpg')).rejects.toThrow('Invalid file key.');
    await expect(service.delete('../evil.jpg')).rejects.toThrow('Invalid file key.');
  });

  it('fails with 503 when Cloudinary driver is selected without credentials', async () => {
    const service = new StorageService(
      makeConfig({ CLOUDINARY_API_SECRET: undefined }),
    );
    await expect(
      service.put('media/2026/12/photo.jpg', Buffer.from('img')),
    ).rejects.toThrow('Cloudinary is not configured');
  });

  it('uploads images to Cloudinary with resource_type=image and returns secure_url', async () => {
    const configSpy = jest.spyOn(cloudinary, 'config').mockImplementation(() => ({} as never));
    const uploadSpy = (jest.spyOn(
      cloudinary.uploader,
      'upload_stream',
    ) as unknown as jest.SpyInstance).mockImplementation(
      (opts: UploadApiOptions, cb?: UploadResponseCallback) => {
        expect(opts).toMatchObject({
          public_id: 'media/2026/12/sample',
          resource_type: 'image',
          overwrite: true,
        });
        const chunks: Buffer[] = [];
        return new Writable({
          write(chunk, _enc, next) {
            chunks.push(Buffer.from(chunk));
            next();
          },
          final(done) {
            cb?.(undefined, {
              secure_url: 'https://res.cloudinary.com/ember-oak-demo/image/upload/v1/media/2026/12/sample.jpg',
              public_id: 'media/2026/12/sample',
            } as never);
            done();
          },
        }) as never;
      });

    const service = new StorageService(makeConfig());
    const stored = await service.put('media/2026/12/sample.jpg', Buffer.from('hello-img'));

    expect(configSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        cloud_name: 'ember-oak-demo',
        api_key: '1234567890',
        secure: true,
      }),
    );
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(stored).toEqual({
      key: 'media/2026/12/sample.jpg',
      url: 'https://res.cloudinary.com/ember-oak-demo/image/upload/v1/media/2026/12/sample.jpg',
      sizeBytes: 9,
    });
  });

  it('uploads PDFs to Cloudinary with resource_type=raw and preserves extension', async () => {
    jest.spyOn(cloudinary, 'config').mockImplementation(() => ({} as never));
    (jest.spyOn(
      cloudinary.uploader,
      'upload_stream',
    ) as unknown as jest.SpyInstance).mockImplementation(
      (opts: UploadApiOptions, cb?: UploadResponseCallback) => {
        expect(opts).toMatchObject({
          public_id: 'resumes/2026/12/cv.pdf',
          resource_type: 'raw',
        });
        return new Writable({
          write(_c, _e, next) {
            next();
          },
          final(done) {
            cb?.(undefined, {
              secure_url: 'https://res.cloudinary.com/ember-oak-demo/raw/upload/v1/resumes/2026/12/cv.pdf',
            } as never);
            done();
          },
        }) as never;
      });

    const service = new StorageService(makeConfig());
    const stored = await service.put('resumes/2026/12/cv.pdf', Buffer.from('%PDF-1.4'));
    expect(stored.url).toContain('raw/upload');
  });

  it('downloads and deletes Cloudinary files safely', async () => {
    jest.spyOn(cloudinary, 'config').mockImplementation(() => ({} as never));
    jest
      .spyOn(cloudinary, 'url')
      .mockReturnValue('https://res.cloudinary.com/ember-oak-demo/image/upload/media/a.png');
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
    } as Response);
    const destroySpy = jest
      .spyOn(cloudinary.uploader, 'destroy')
      .mockResolvedValue({ result: 'ok' } as never);

    const service = new StorageService(makeConfig());
    const buf = await service.get('media/a.png');
    expect(buf).toEqual(Buffer.from([1, 2, 3]));
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await service.delete('media/a.png');
    expect(destroySpy).toHaveBeenCalledWith('media/a', {
      resource_type: 'image',
      invalidate: true,
    });
  });

  it('maps Cloudinary 404 on get() to NotFound', async () => {
    jest.spyOn(cloudinary, 'config').mockImplementation(() => ({} as never));
    jest.spyOn(cloudinary, 'url').mockReturnValue('https://res.cloudinary.com/demo/missing.png');
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 404,
    } as Response);

    const service = new StorageService(makeConfig());
    await expect(service.get('media/missing.png')).rejects.toThrow('File was not found.');
  });
});
