/**
 * Round-18C adversarial: content/menu/config/reviews/careers/enquiries.
 * Each test pins a defect found by hunting edges the earlier rounds
 * missed (negative effective variant prices, empty auto-slugs, reserved
 * config keys, stale-read transitions, cache/confirm races, estimate
 * overflow, nested CMS URLs).
 */
import { MenuAdminCatalogueCommands } from './menu-admin-catalogue.commands';
import { MenuAdminOptionsCommands } from './menu-admin-options.commands';
import { RestaurantConfigSettings } from '../restaurant-config/restaurant-config-settings';
import { RestaurantConfigPolicies } from '../restaurant-config/restaurant-config-policies';
import { validateDayHours } from '../restaurant-config/restaurant-config-shared';
import { ReviewsService } from '../reviews/reviews.service';
import { CareersService } from '../careers/careers.service';
import { EnquiriesService, computeEstimate } from '../enquiries/enquiries.service';
import { ThemeService } from '../theme/theme.service';
import { DEFAULT_THEME } from '../theme/theme.presets';
import { PublicContentInbox } from '../public-content/public-content-inbox';
import { PublicContentAdminCatalogue } from '../public-content/public-content-admin';
import { validateContentDto } from '../public-content/public-content-helpers';
import { makeNewsletterToken } from '../public-content/public-content-helpers';
import type { PrismaService } from '../../database/prisma.service';
import type { StorageService } from '../../integrations/storage/storage.service';

type AnyMock = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function delegate(overrides: AnyMock = {}): AnyMock {
  return {
    findFirst: jest.fn(async () => null),
    findUnique: jest.fn(async () => null),
    findUniqueOrThrow: jest.fn(async () => ({})),
    findMany: jest.fn(async () => []),
    count: jest.fn(async () => 0),
    create: jest.fn(async (a: AnyMock) => ({ id: 'new-1', ...a.data })),
    createMany: jest.fn(async () => ({ count: 1 })),
    update: jest.fn(async (a: AnyMock) => ({ id: a.where?.id, ...a.data })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    upsert: jest.fn(async (a: AnyMock) => ({ id: 'set-1', version: 2, updatedAt: new Date(), ...a.create, ...a.update })),
    delete: jest.fn(async () => ({})),
    deleteMany: jest.fn(async () => ({ count: 1 })),
    groupBy: jest.fn(async () => []),
    ...overrides,
  };
}

function makePrisma(models: Record<string, AnyMock> = {}): AnyMock {
  const prisma: AnyMock = {
    $queryRaw: jest.fn(async () => []),
    $executeRaw: jest.fn(async () => 1),
    auditLog: delegate(),
    outboxEvent: delegate(),
    ...models,
  };
  prisma.$transaction = jest.fn(async (cb: (tx: AnyMock) => Promise<unknown>) => cb(prisma));
  return prisma;
}
const asPrisma = (p: AnyMock) => p as unknown as PrismaService;

// --------------------------------------------------------------------- menu
describe('round18c menu variant effective price', () => {
  function setup(itemPrice: number) {
    const prisma = makePrisma({
      menuItem: delegate({
        findFirst: jest.fn(async () => ({ id: 'item-1', name: 'Steak', priceCents: itemPrice, deletedAt: null })),
      }),
      menuItemVariant: delegate(),
    });
    const catalogue = new MenuAdminCatalogueCommands(asPrisma(prisma));
    return { prisma, options: new MenuAdminOptionsCommands(asPrisma(prisma), catalogue), catalogue };
  }

  it('rejects a variant whose base + delta is negative (unorderable dish)', async () => {
    const { options } = setup(1000);
    await expect(
      options.createVariant({ menuItemId: 'item-1', name: 'Small', priceDeltaCents: -1500 } as never, 'admin'),
    ).rejects.toThrow(/price/i);
  });

  it('rejects a variant whose base + delta exceeds the unit-price cap', async () => {
    const { options } = setup(900_000);
    await expect(
      options.createVariant({ menuItemId: 'item-1', name: 'Huge', priceDeltaCents: 200_000 } as never, 'admin'),
    ).rejects.toThrow(/price/i);
  });

  it('rejects lowering an item price below an existing variant delta', async () => {
    const prisma = makePrisma({
      menuItem: delegate({
        findFirst: jest.fn(async () => ({
          id: 'item-1', name: 'Steak', priceCents: 5000, deletedAt: null,
          availableFrom: null, availableTo: null, availableDays: [],
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      }),
      menuItemVariant: delegate({
        findMany: jest.fn(async () => [{ id: 'v1', name: 'Small', priceCents: null, priceDeltaCents: -2000 }]),
      }),
    });
    const catalogue = new MenuAdminCatalogueCommands(asPrisma(prisma));
    await expect(catalogue.updateItem('item-1', { priceCents: 1000 } as never, 'admin')).rejects.toThrow(/variant|price/i);
  });

  it('rejects an auto-slug that slugifies to empty (symbol / non-Latin name)', async () => {
    const prisma = makePrisma({ menu: delegate() });
    const catalogue = new MenuAdminCatalogueCommands(asPrisma(prisma));
    await expect(catalogue.createMenu({ name: '寿司 !!!' } as never, 'admin')).rejects.toThrow(/slug/i);
    expect(prisma.menu.create).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------- restaurant-config
describe('round18c restaurant-config', () => {
  it('generic settings cannot write/delete dedicated config keys', async () => {
    const settings = new RestaurantConfigSettings(asPrisma(makePrisma({ siteSetting: delegate() })));
    for (const key of ['loyalty.config', 'giftcards.config', 'enquiries.config']) {
      await expect(
        settings.createSetting({ key, group: 'x', label: 'x', value: {} } as never, 'admin'),
      ).rejects.toThrow(/managed|dedicated|cannot/i);
      await expect(settings.updateSetting(key, { value: {} } as never, 'admin')).rejects.toThrow(/managed|dedicated|cannot/i);
      await expect(settings.deleteSetting(key, 'admin')).rejects.toThrow(/managed|dedicated|cannot/i);
    }
  });

  it('reservation policy: min advance beyond the booking window is incoherent', async () => {
    const policies = new RestaurantConfigPolicies(asPrisma(makePrisma({ reservationPolicy: delegate() })));
    await expect(
      policies.createReservationPolicy(
        { bookingWindowDays: 7, minAdvanceMinutes: 8 * 24 * 60 } as never, 'admin',
      ),
    ).rejects.toThrow(/minAdvanceMinutes|bookingWindowDays/i);
  });

  it('profile URLs served to guests are scheme-checked', async () => {
    const settings = new RestaurantConfigSettings(
      asPrisma(makePrisma({ restaurantProfile: delegate() })),
    );
    await expect(
      settings.upsertProfile({ name: 'E&O', websiteUrl: 'javascript:alert(1)' } as never, 'admin'),
    ).rejects.toThrow(/websiteUrl/i);
    await expect(
      settings.upsertProfile(
        { name: 'E&O', socialLinks: { instagram: 'javascript:alert(1)' } } as never, 'admin',
      ),
    ).rejects.toThrow(/socialLinks/i);
  });

  it('kitchen window outside the venue window is rejected', () => {
    expect(() =>
      validateDayHours({ venueOpen: '11:00', venueClose: '22:00', kitchenOpen: '23:00', kitchenClose: null }),
    ).toThrow(/kitchen/i);
    expect(() =>
      validateDayHours({ venueOpen: '17:00', venueClose: '02:00', kitchenOpen: '17:00', kitchenClose: '01:30' }),
    ).not.toThrow();
    expect(() =>
      validateDayHours({ venueOpen: '11:00', venueClose: '22:00', kitchenOpen: null, kitchenClose: '21:30' }),
    ).not.toThrow();
  });
});

// ------------------------------------------------------------------ reviews
describe('round18c reviews moderation', () => {
  function setup(review: AnyMock) {
    const prisma = makePrisma({ review: delegate({ findFirst: jest.fn(async () => review) }) });
    return { prisma, service: new ReviewsService(asPrisma(prisma)) };
  }

  it('a REJECTED review cannot be approved back to public', async () => {
    const { service } = setup({ id: 'r1', status: 'REJECTED', moderationReason: 'SPAM' });
    await expect(service.moderate('r1', { action: 'approve' } as never, 'admin')).rejects.toThrow(/cannot|REJECTED/i);
  });

  it('a HIDDEN review cannot bypass the unhide reason via approve', async () => {
    const { service } = setup({ id: 'r1', status: 'HIDDEN', moderationReason: 'ABUSE' });
    await expect(service.moderate('r1', { action: 'approve' } as never, 'admin')).rejects.toThrow(/unhidden|cannot/i);
  });

  it('pin re-reads status inside the transaction (hidden meanwhile)', async () => {
    const prisma = makePrisma({
      review: delegate({
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ id: 'r1', status: 'PUBLISHED', isPinned: false })
          .mockResolvedValue({ id: 'r1', status: 'HIDDEN', isPinned: false }),
      }),
    });
    const service = new ReviewsService(asPrisma(prisma));
    await expect(service.pin('r1', true, 'admin')).rejects.toThrow(/published/i);
    expect(prisma.review.update).not.toHaveBeenCalled();
  });

  it('whitespace-only author name is rejected', async () => {
    const { service } = setup({ id: 'r1', status: 'PENDING' });
    await expect(
      service.create({ authorName: '   ', rating: 5, body: 'Lovely dinner, great service.' } as never),
    ).rejects.toThrow(/authorName/i);
  });
});

// ------------------------------------------------------------------ careers
describe('round18c careers', () => {
  const storage = { delete: jest.fn(async () => undefined), get: jest.fn(), put: jest.fn() };

  it('purge anonymize is guarded by status so a revived application is safe', async () => {
    const prisma = makePrisma({
      jobApplication: delegate({
        findMany: jest.fn(async () => [{ id: 'app-1' }]),
        updateMany: jest.fn(async () => ({ count: 1 })),
      }),
      uploadAsset: delegate(),
    });
    const service = new CareersService(asPrisma(prisma), storage as unknown as StorageService);
    await service.purgeExpiredResumes(new Date());
    const where = prisma.jobApplication.updateMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain('REJECTED');
  });

  it('application transition is checked on the locked fresh row', async () => {
    const prisma = makePrisma({
      jobApplication: delegate({
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ id: 'a1', status: 'NEW', code: 'APP-1', email: 'a@b.c', fullName: 'A' })
          .mockResolvedValue({ id: 'a1', status: 'HIRED', code: 'APP-1', email: 'a@b.c', fullName: 'A' }),
      }),
    });
    const service = new CareersService(asPrisma(prisma), storage as unknown as StorageService);
    await expect(service.adminUpdateApplication('a1', 'REVIEWING', 'admin')).rejects.toThrow(/cannot move/i);
    expect(prisma.jobApplication.update).not.toHaveBeenCalled();
  });

  it('apply serialises duplicate checks under an advisory lock', async () => {
    const prisma = makePrisma({
      jobApplication: delegate({
        findFirst: jest.fn(async () => null),
        create: jest.fn(async (a: AnyMock) => ({ id: 'app-1', status: 'NEW', ...a.data })),
      }),
    });
    const service = new CareersService(asPrisma(prisma), storage as unknown as StorageService);
    const result = await service.apply({
      fullName: 'Jane Doe', email: 'jane@example.com', phone: '+12125550123',
      experienceText: 'Ten years in fine dining kitchens.', consent: true,
    } as never);
    expect(result.status).toBe('NEW');
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it('whitespace-only applicant name is rejected', async () => {
    const service = new CareersService(asPrisma(makePrisma({})), storage as unknown as StorageService);
    await expect(
      service.apply({
        fullName: '  ', email: 'jane@example.com', phone: '+12125550123',
        experienceText: 'Ten years in fine dining kitchens.', consent: true,
      } as never),
    ).rejects.toThrow(/fullName/i);
  });

  it('public role detail uses the same projection as the list', async () => {
    const prisma = makePrisma({
      careerRole: delegate({ findFirst: jest.fn(async () => ({ id: 'role-1', title: 'Chef' })) }),
    });
    const service = new CareersService(asPrisma(prisma), storage as unknown as StorageService);
    await service.publicRole('chef');
    const arg = prisma.careerRole.findFirst.mock.calls[0][0];
    expect(arg.select).toBeDefined();
    expect(arg.select.deletedAt).toBeUndefined();
    expect(arg.select.createdAt).toBeUndefined();
  });
});

// ---------------------------------------------------------------- enquiries
describe('round18c enquiries', () => {
  it('estimate total beyond the stored Int range is a validation error, not a 500', () => {
    expect(() =>
      computeEstimate({ guests: 10_000, perPersonCents: 1_000_000, depositPercent: 25, addOns: [] }),
    ).toThrow(/too large|maximum|guests/i);
    expect(() =>
      computeEstimate({ guests: 10, perPersonCents: Number.POSITIVE_INFINITY, depositPercent: 25, addOns: [] }),
    ).not.toThrow();
  });

  it('admin update transition is checked on the locked fresh row', async () => {
    const prisma = makePrisma({
      enquiry: delegate({
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ id: 'e1', status: 'NEW', lostReason: null, firstReplyAt: null, createdAt: new Date() })
          .mockResolvedValue({ id: 'e1', status: 'BOOKED', lostReason: null, firstReplyAt: new Date(), createdAt: new Date() }),
      }),
      siteSetting: delegate(),
    });
    const service = new EnquiriesService(asPrisma(prisma));
    await expect(service.adminUpdate('e1', { status: 'LOST', lostReason: 'price' } as never, 'admin'))
      .rejects.toThrow(/cannot move/i);
    expect(prisma.enquiry.update).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------------------- theme
describe('round18c theme cache race', () => {
  it('a slow stale read cannot overwrite a just-persisted theme', async () => {
    let resolveRead!: (row: AnyMock) => void;
    const staleRow = {
      value: { ...DEFAULT_THEME, presetKey: 'charcoal-gold' },
      version: 1, updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    const prisma = makePrisma({
      siteSetting: delegate({
        findUnique: jest.fn()
          .mockImplementationOnce(() => new Promise((res) => { resolveRead = res; }))
          .mockResolvedValue(staleRow),
        upsert: jest.fn(async (a: AnyMock) => ({
          id: 'set-1', value: a.update.value, version: 2, updatedAt: new Date(),
        })),
      }),
    });
    const service = new ThemeService(asPrisma(prisma));
    const slowRead = service.getPublicTheme();
    const custom = { ...DEFAULT_THEME, primary: '#112233' };
    await service.updateTheme(custom as never, 'admin');
    resolveRead(staleRow);
    await slowRead;
    const after = await service.getPublicTheme();
    expect(after.active.version).toBe(2);
    expect(after.active.primary).toBe('#112233');
  });
});

// ------------------------------------------------------------ public-content
describe('round18c public content', () => {
  it('nested CMS data URLs are scheme-checked', () => {
    expect(() => validateContentDto({ data: { cta: { url: 'javascript:alert(1)' } } })).toThrow(/url/i);
    expect(() => validateContentDto({ data: { cta: { href: '/book' }, imageUrl: 'https://x.example/a.jpg' } })).not.toThrow();
  });

  it('whitespace-only press outlet does not count as verified', async () => {
    const admin = new PublicContentAdminCatalogue(asPrisma(makePrisma({ pressItem: delegate() })));
    await expect(
      admin.createPressItem(
        { outletName: '   ', quote: 'Great!', isPlaceholder: false, isPublished: true } as never, 'admin',
      ),
    ).rejects.toThrow(/outletName/i);
  });

  it('newsletter confirm loses cleanly to a concurrent unsubscribe', async () => {
    const prisma = makePrisma({
      newsletterSubscriber: delegate({
        findUnique: jest.fn(async () => ({
          id: 'sub-1', email: 'jane@example.com', name: 'Jane',
          unsubscribedAt: new Date(), source: 'pending:footer',
        })),
        updateMany: jest.fn(async () => ({ count: 0 })),
      }),
      consentRecord: delegate(),
      user: delegate(),
      customerProfile: delegate(),
    });
    const config = {
      get: (key: string) =>
        key === 'NEWSLETTER_TOKEN_SECRET' ? 'round18c-newsletter-secret' : undefined,
    };
    const inbox = new PublicContentInbox(asPrisma(prisma), config as never);
    const token = makeNewsletterToken('jane@example.com', 'confirm', new Date(Date.now() + 3600_000), 'round18c-newsletter-secret');
    await expect(inbox.confirmNewsletter(token, {})).rejects.toThrow(/no longer valid|subscribe again/i);
    expect(prisma.consentRecord.create).not.toHaveBeenCalled();
  });
});
