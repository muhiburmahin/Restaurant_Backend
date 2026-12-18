/**
 * Round 33C fresh-eyes security re-audit — defects found and fixed:
 *  1. events / gift-card-design / enquiry-suite imageUrl had no scheme
 *     check (menu, CMS content and profile URLs got one in round 18C):
 *     a staff account with events.manage / gift_cards.manage /
 *     enquiries.update could store a javascript:/data: URL that is then
 *     served in the public catalogue payloads.
 *  2. Career resume filenames kept control/bidi characters: the raw
 *     applicant-supplied name was stored and later interpolated into
 *     the admin download Content-Disposition (extension spoofing via
 *     U+202E, the exact hole round 17B closed for media uploads).
 *  3. enquiries.config (estimator rates + internal SLA) could ride in
 *     the public restaurant settings map if its row was flipped
 *     isPublic before round 18C reserved the key; the dedicated writer
 *     never resets isPublic on update.
 */
import { isSafeImageUrl } from './security.util';
import { upsertEventSchema, updateEventSchema } from '../../modules/events/events.validation';
import {
  createGiftCardDesignSchema,
  updateGiftCardDesignSchema,
} from '../../modules/gift-cards/gift-cards.validation';
import {
  createSuiteSchema,
  updateSuiteSchema,
} from '../../modules/enquiries/enquiries.validation';
import { CareersService } from '../../modules/careers/careers.service';
import { RestaurantConfigSettings } from '../../modules/restaurant-config/restaurant-config-settings';

const UNSAFE = [
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'vbscript:msgbox(1)',
  '//evil.example/x.png',
  '\\\\evil.example\\x.png',
  ' https://example.com/x.png',
  'https://user:pass@example.com/x.png',
  'java\tscript:alert(1)',
];
const SAFE = [
  'https://cdn.example.com/x.png',
  'http://example.com/x.png',
  '/uploads/media/x.png',
  '',
  null,
  undefined,
];

describe('round 33C: catalogue imageUrl scheme checks', () => {
  it('isSafeImageUrl rejects unsafe schemes and smuggling', () => {
    for (const v of UNSAFE) expect(isSafeImageUrl(v)).toBe(false);
    for (const v of SAFE) expect(isSafeImageUrl(v)).toBe(true);
  });

  it('event create/update reject javascript: imageUrl, accept https/relative/null', () => {
    const base = {
      title: 'Tasting',
      category: 'TASTING',
      startsAt: '2027-01-01T19:00:00.000Z',
      capacity: 20,
    };
    for (const v of UNSAFE) {
      expect(upsertEventSchema.safeParse({ ...base, imageUrl: v }).success).toBe(false);
      expect(updateEventSchema.safeParse({ imageUrl: v }).success).toBe(false);
    }
    for (const v of SAFE) {
      expect(upsertEventSchema.safeParse({ ...base, imageUrl: v }).success).toBe(true);
      expect(updateEventSchema.safeParse({ imageUrl: v }).success).toBe(true);
    }
  });

  it('gift-card design create/update reject unsafe imageUrl', () => {
    for (const v of UNSAFE) {
      expect(createGiftCardDesignSchema.safeParse({ name: 'Classic', imageUrl: v }).success).toBe(false);
      expect(updateGiftCardDesignSchema.safeParse({ imageUrl: v }).success).toBe(false);
    }
    for (const v of SAFE) {
      expect(createGiftCardDesignSchema.safeParse({ name: 'Classic', imageUrl: v }).success).toBe(true);
      expect(updateGiftCardDesignSchema.safeParse({ imageUrl: v }).success).toBe(true);
    }
  });

  it('enquiry suite create/update reject unsafe imageUrl', () => {
    const base = { name: 'Oak Suite', seatedCapacity: 10, standingCapacity: 20 };
    for (const v of UNSAFE) {
      expect(createSuiteSchema.safeParse({ ...base, imageUrl: v }).success).toBe(false);
      expect(updateSuiteSchema.safeParse({ imageUrl: v }).success).toBe(false);
    }
    for (const v of SAFE) {
      expect(createSuiteSchema.safeParse({ ...base, imageUrl: v }).success).toBe(true);
      expect(updateSuiteSchema.safeParse({ imageUrl: v }).success).toBe(true);
    }
  });
});

describe('round 33C: resume filename sanitization', () => {
  const pdf = Buffer.from('%PDF-1.4 fake');
  // "cv" + U+202E + "fdp.pdf" renders as "cvpdf.pdf"-style spoof in
  // download UIs; controls/quotes/backslash must go too.
  const evilName = 'cv\u202Efdp.pdf"\r\n\\evil';

  function careersWith(prisma: Record<string, unknown>) {
    const storage = {
      put: jest.fn(async (key: string) => ({ key, url: `/uploads/${key}`, sizeBytes: pdf.length })),
      get: jest.fn(async () => pdf),
      delete: jest.fn(async () => undefined),
    };
    return new CareersService(prisma as never, storage as never);
  }

  it('uploadResume stores a sanitized fileName', async () => {
    const create = jest.fn(async () => ({}));
    const service = careersWith({ uploadAsset: { create } });
    await service.uploadResume({
      buffer: pdf,
      originalname: evilName,
      mimetype: 'application/pdf',
      size: pdf.length,
    } as never);
    const stored = (create.mock.calls[0] as unknown as [{ data: { fileName: string } }])[0].data.fileName;
    expect(stored).not.toContain('\u202E');
    expect(stored).not.toContain('"');
    expect(stored).not.toContain('\r');
    expect(stored).not.toContain('\n');
    expect(stored).not.toContain('\\');
  });

  it('adminResumeFile disposition is clean even for a legacy stored name', async () => {
    const service = careersWith({
      jobApplication: {
        findUnique: jest.fn(async () => ({ id: 'app1', resumeUrl: 'asset:asset1' })),
      },
      uploadAsset: {
        findFirst: jest.fn(async () => ({
          id: 'asset1',
          publicId: 'resumes/asset1.pdf',
          fileName: evilName,
        })),
      },
    });
    const file = await service.adminResumeFile('app1');
    const disposition = String(file.getHeaders().disposition ?? '');
    expect(disposition).not.toContain('\u202E');
    expect(disposition).not.toContain('\r');
    expect(disposition).not.toContain('\n');
    expect(disposition).not.toContain('\\');
    // Exactly the two structural quotes of filename="...".
    expect(disposition.split('"')).toHaveLength(3);
  });
});

describe('round 33C: enquiries.config never in the public settings map', () => {
  it('excludes a legacy isPublic enquiries.config row, keeps intended public keys', async () => {
    const empty = jest.fn(async () => []);
    const prisma = {
      restaurantProfile: { findFirst: jest.fn(async () => null) },
      location: {
        findFirst: jest.fn(async () => ({
          id: 'loc1',
          timezone: 'America/New_York',
          walkInWaitMinutes: 25,
          walkInWaitVisible: true,
        })),
      },
      openingHour: { findMany: empty },
      specialDate: { findMany: empty },
      siteSetting: {
        findMany: jest.fn(async () => [
          { key: 'enquiries.config', value: { slaHours: 4, depositPercent: 25 } },
          { key: 'loyalty.config', value: { pointsPerDollar: 1 } },
          { key: 'site.identity', value: { name: 'Ember & Oak' } },
        ]),
      },
      locationSettings: { findUnique: jest.fn(async () => null) },
      servicePeriod: { findMany: empty },
      reservationPolicy: { findMany: empty },
      cancellationPolicy: { findMany: empty },
      taxConfiguration: { findMany: empty },
      feeConfiguration: { findMany: empty },
      diningArea: { findMany: empty },
    };
    const settings = new RestaurantConfigSettings(prisma as never);
    const payload = await settings.getPublicRestaurant(new Date('2026-12-18T17:00:00.000Z'));
    expect('enquiries.config' in payload.settings).toBe(false);
    expect(payload.settings['loyalty.config']).toEqual({ pointsPerDollar: 1 });
    expect(payload.settings['site.identity']).toEqual({ name: 'Ember & Oak' });
  });
});
