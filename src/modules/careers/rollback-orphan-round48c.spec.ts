/**
 * Round 48C: careers resume-upload rollback orphan logging.
 * uploadResume is put -> asset-row create (same shape as media
 * round 47B); when the create failed, the rollback storage.delete
 * was silent on failure, orphaning a private resume PDF (PII) with
 * no DB pointer the careers purge could ever find. The failure now
 * logs asset id + storage key (never file name/contents) and the
 * original create error still throws. Mocked Prisma/storage.
 */
import { Logger } from '@nestjs/common';
import { CareersService } from './careers.service';

const PDF = Buffer.from('%PDF-1.4\n% round48c fixture\n');

function makeService(deleteImpl: (key: string) => Promise<void>) {
  const prisma = {
    uploadAsset: {
      create: jest.fn(async () => {
        throw new Error('create failed');
      }),
    },
  };
  const storage = {
    put: jest.fn(async (key: string) => ({ key, sizeBytes: PDF.length })),
    delete: jest.fn(deleteImpl),
  };
  const service = new CareersService(
    prisma as never,
    storage as never,
  );
  return { service, storage };
}

describe('round48C careers resume upload rollback', () => {
  it('rollback delete failure logs asset id + storage key, original error throws', async () => {
    const { service, storage } = makeService(async () => {
      throw new Error('disk gone');
    });
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(
        service.uploadResume({
          buffer: PDF,
          originalname: 'Jane Doe CV.pdf',
          mimetype: 'application/pdf',
          size: PDF.length,
        }),
      ).rejects.toThrow('create failed');

      expect(storage.delete).toHaveBeenCalledTimes(1);
      const deletedKey = storage.delete.mock.calls[0]![0] as string;
      expect(deletedKey).toMatch(/^resumes\/[0-9a-f-]{36}\.pdf$/);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'careers.resume_upload_rollback_delete_failed',
          assetId: deletedKey.slice('resumes/'.length, -'.pdf'.length),
          storageKey: deletedKey,
          error: 'disk gone',
        }),
      );
      // No applicant PII in the log payload.
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('Jane Doe');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('successful rollback delete logs nothing, original error still throws', async () => {
    const { service, storage } = makeService(async () => undefined);
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(
        service.uploadResume({
          buffer: PDF,
          originalname: 'resume.pdf',
          mimetype: 'application/pdf',
          size: PDF.length,
        }),
      ).rejects.toThrow('create failed');
      expect(storage.delete).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
