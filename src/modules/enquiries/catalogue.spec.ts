import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { AppError } from '../../common/errors/app-error';
import {
  AdminCateringCatalogueController, AdminEnquiryAddOnsController,
  AdminPrivateDiningCatalogueController,
} from './enquiries.controller';
import { EnquiriesService } from './enquiries.service';

/**
 * Round-3 finding 4: admin catalogue CRUD for suites / set menus /
 * catering packages / enquiry add-ons. Prisma is mocked; the
 * transaction mock runs the callback against the same mock so audit
 * writes are observable.
 */
function makePrisma() {
  const delegate = () => ({
    findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(),
    create: jest.fn(), update: jest.fn(), delete: jest.fn(),
    count: jest.fn(), groupBy: jest.fn(),
  });
  const prisma = {
    suite: delegate(), setMenu: delegate(), cateringPackage: delegate(),
    enquiryAddOn: delegate(), enquiry: delegate(), location: delegate(),
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    async (cb: (tx: typeof prisma) => Promise<unknown>) => cb(prisma),
  );
  return prisma;
}

type PrismaMock = ReturnType<typeof makePrisma>;
const service = (p: PrismaMock) =>
  new EnquiriesService(p as never);

const suiteRow = {
  id: 'suite-1', slug: 'hearth-suite', name: 'Hearth Suite',
  seatedCapacity: 14, standingCapacity: 20, isActive: true, sortOrder: 1,
  deletedAt: null,
};

describe('admin catalogue: suites', () => {
  it('creates with slug derived from name and writes an audit log', async () => {
    const p = makePrisma();
    p.suite.findUnique.mockResolvedValue(null);
    p.suite.create.mockImplementation(async ({ data }: never) => ({
      id: 'suite-9', ...(data as object),
    }));
    const out = await service(p).adminCreateSuite(
      { name: 'Garden Room!', seatedCapacity: 10, standingCapacity: 16 },
      'actor-1',
    );
    expect(out.slug).toBe('garden-room');
    expect(out.referenceCount).toBe(0);
    expect(p.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'actor-1', action: 'suite.create',
        entityType: 'Suite', entityId: 'suite-9',
      }),
    });
  });

  it('rejects a slug already in use with field details', async () => {
    const p = makePrisma();
    p.suite.findUnique.mockResolvedValue(suiteRow);
    const err = await service(p)
      .adminCreateSuite(
        { slug: 'hearth-suite', name: 'Copy', seatedCapacity: 2, standingCapacity: 4 },
        'actor-1',
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).getStatus()).toBe(409);
    expect((err as AppError).details).toEqual([
      { field: 'slug', messages: [expect.stringContaining('already in use')] },
    ]);
    expect(p.suite.create).not.toHaveBeenCalled();
  });

  it('rejects an unknown locationId as a field validation error', async () => {
    const p = makePrisma();
    p.suite.findUnique.mockResolvedValue(null);
    p.location.findFirst.mockResolvedValue(null);
    await expect(
      service(p).adminCreateSuite(
        {
          name: 'X Room', seatedCapacity: 2, standingCapacity: 4,
          locationId: 'nope',
        },
        'actor-1',
      ),
    ).rejects.toMatchObject({ details: { field: 'locationId' } });
  });

  it('list includes inactive rows with enquiry reference counts', async () => {
    const p = makePrisma();
    p.suite.findMany.mockResolvedValue([
      suiteRow, { ...suiteRow, id: 'suite-2', slug: 'old', isActive: false },
    ]);
    p.enquiry.groupBy.mockResolvedValue([
      { suiteId: 'suite-1', _count: { _all: 3 } },
    ]);
    p.suite.count.mockResolvedValue(2);
    const out = await service(p).adminListSuites({ page: 1, limit: 20, skip: 0, take: 20 } as never);
    expect(out.items).toEqual([
      expect.objectContaining({ id: 'suite-1', referenceCount: 3 }),
      expect.objectContaining({ id: 'suite-2', isActive: false, referenceCount: 0 }),
    ]);
    expect(out.meta).toMatchObject({ page: 1, limit: 20, total: 2, totalPages: 1 });
    expect(p.suite.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null } }),
    );
  });

  it('DELETE deactivates a suite referenced by enquiries (no hard delete)', async () => {
    const p = makePrisma();
    p.suite.findFirst.mockResolvedValue(suiteRow);
    p.enquiry.count.mockResolvedValue(2);
    p.suite.update.mockResolvedValue({ ...suiteRow, isActive: false });
    const out = await service(p).adminDeleteSuite('suite-1', 'actor-1');
    expect(out).toEqual({
      id: 'suite-1', deleted: false, deactivated: true,
      isActive: false, referenceCount: 2,
    });
    expect(p.suite.delete).not.toHaveBeenCalled();
    expect(p.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'suite.deactivate' }),
    });
  });

  it('DELETE hard-deletes an unreferenced suite', async () => {
    const p = makePrisma();
    p.suite.findFirst.mockResolvedValue(suiteRow);
    p.enquiry.count.mockResolvedValue(0);
    p.suite.delete.mockResolvedValue(suiteRow);
    const out = await service(p).adminDeleteSuite('suite-1', 'actor-1');
    expect(out).toEqual({
      id: 'suite-1', deleted: true, deactivated: false, referenceCount: 0,
    });
    expect(p.suite.delete).toHaveBeenCalledWith({ where: { id: 'suite-1' } });
    expect(p.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'suite.delete' }),
    });
  });

  it('update 404s for a missing suite', async () => {
    const p = makePrisma();
    p.suite.findFirst.mockResolvedValue(null);
    await expect(
      service(p).adminUpdateSuite('nope', { seatedCapacity: 5 }, 'actor-1'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('admin catalogue: set menus + catering packages', () => {
  it('updates a set-menu price with before/after audit', async () => {
    const p = makePrisma();
    const menu = {
      id: 'menu-1', name: 'Ember', pricePerPersonCents: 6500, isActive: true,
    };
    p.setMenu.findFirst.mockResolvedValue(menu);
    p.setMenu.update.mockResolvedValue({ ...menu, pricePerPersonCents: 7000 });
    p.enquiry.count.mockResolvedValue(1);
    const out = await service(p).adminUpdateSetMenu(
      'menu-1', { pricePerPersonCents: 7000 }, 'actor-1',
    );
    expect(out.pricePerPersonCents).toBe(7000);
    expect(out.referenceCount).toBe(1);
    const audit = p.auditLog.create.mock.calls[0][0].data;
    expect(audit.action).toBe('set_menu.update');
    expect(audit.before.pricePerPersonCents).toBe(6500);
    expect(audit.after.pricePerPersonCents).toBe(7000);
  });

  it('DELETE deactivates a referenced set menu, deletes an unreferenced package', async () => {
    const p = makePrisma();
    p.setMenu.findFirst.mockResolvedValue({ id: 'menu-1', isActive: true });
    p.enquiry.count.mockResolvedValueOnce(4);
    p.setMenu.update.mockResolvedValue({ id: 'menu-1', isActive: false });
    await expect(
      service(p).adminDeleteSetMenu('menu-1', 'actor-1'),
    ).resolves.toMatchObject({ deleted: false, deactivated: true, referenceCount: 4 });
    expect(p.setMenu.delete).not.toHaveBeenCalled();

    p.cateringPackage.findFirst.mockResolvedValue({ id: 'pkg-1', isActive: true });
    p.enquiry.count.mockResolvedValueOnce(0);
    p.cateringPackage.delete.mockResolvedValue({ id: 'pkg-1' });
    await expect(
      service(p).adminDeleteCateringPackage('pkg-1', 'actor-1'),
    ).resolves.toMatchObject({ deleted: true, deactivated: false });
    expect(p.cateringPackage.delete).toHaveBeenCalled();
  });

  it('creates a catering package with defaults + audit', async () => {
    const p = makePrisma();
    p.cateringPackage.create.mockImplementation(async ({ data }: never) => ({
      id: 'pkg-9', ...(data as object),
    }));
    const out = await service(p).adminCreateCateringPackage(
      {
        name: 'Stations', serviceStyle: 'FULL_SERVICE' as never,
        pricePerPersonCents: 7500,
      },
      'actor-1',
    );
    expect(out).toMatchObject({ minimumGuests: 10, isPopular: false, isActive: true });
    expect(p.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'catering_package.create' }),
    });
  });
});

describe('admin catalogue: enquiry add-ons', () => {
  const addOn = {
    id: 'addon-1', slug: 'bar-package', name: 'Bar package',
    appliesTo: ['PRIVATE_DINING', 'CATERING'], priceCents: 3200,
    isPerPerson: true, isActive: true, sortOrder: 1,
  };

  it('creates with deduped appliesTo and derived slug', async () => {
    const p = makePrisma();
    p.enquiryAddOn.findUnique.mockResolvedValue(null);
    p.enquiryAddOn.create.mockImplementation(async ({ data }: never) => ({
      id: 'addon-9', ...(data as object),
    }));
    const out = await service(p).adminCreateEnquiryAddOn(
      {
        name: 'Photo Booth', priceCents: 15000,
        appliesTo: ['PRIVATE_DINING', 'PRIVATE_DINING'] as never,
      },
      'actor-1',
    );
    expect(out.slug).toBe('photo-booth');
    expect(out.appliesTo).toEqual(['PRIVATE_DINING']);
  });

  it('blocks slug rename and appliesTo narrowing once referenced', async () => {
    const p = makePrisma();
    p.enquiryAddOn.findUnique.mockResolvedValue(addOn);
    p.enquiry.findMany.mockResolvedValue([{ type: 'CATERING' }]);
    await expect(
      service(p).adminUpdateEnquiryAddOn(
        'addon-1', { slug: 'drinks' }, 'actor-1',
      ),
    ).rejects.toMatchObject({ details: { field: 'slug' } });
    await expect(
      service(p).adminUpdateEnquiryAddOn(
        'addon-1', { appliesTo: ['PRIVATE_DINING'] as never }, 'actor-1',
      ),
    ).rejects.toMatchObject({ details: { field: 'appliesTo' } });
    expect(p.enquiryAddOn.update).not.toHaveBeenCalled();
  });

  it('DELETE deactivates a referenced add-on (slug history preserved)', async () => {
    const p = makePrisma();
    p.enquiryAddOn.findUnique.mockResolvedValue(addOn);
    p.enquiry.count.mockResolvedValue(5);
    p.enquiryAddOn.update.mockResolvedValue({ ...addOn, isActive: false });
    const out = await service(p).adminDeleteEnquiryAddOn('addon-1', 'actor-1');
    expect(out).toMatchObject({ deleted: false, deactivated: true, referenceCount: 5 });
    expect(p.enquiry.count).toHaveBeenCalledWith({
      where: { addOnSlugs: { has: 'bar-package' } },
    });
    expect(p.enquiryAddOn.delete).not.toHaveBeenCalled();
  });
});

describe('admin catalogue: route + permission gating', () => {
  const routesOf = (ctrl: new (...args: never[]) => object) => {
    const base = Reflect.getMetadata('path', ctrl) as string;
    return Object.getOwnPropertyNames(ctrl.prototype)
      .filter((n) => n !== 'constructor')
      .map((name) => {
        const handler = (ctrl.prototype as unknown as Record<string, object>)[name] as object;
        const method = Reflect.getMetadata('method', handler) as RequestMethod;
        const sub = (Reflect.getMetadata('path', handler) as string) ?? '';
        return {
          key: `${RequestMethod[method]} ${[base, sub].map((x) => x.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`,
          permissions: Reflect.getMetadata(PERMISSIONS_KEY, handler) as string[],
        };
      });
  };

  it('exposes CRUD routes gated enquiries.read / enquiries.update', () => {
    const routes = [
      ...routesOf(AdminPrivateDiningCatalogueController),
      ...routesOf(AdminCateringCatalogueController),
      ...routesOf(AdminEnquiryAddOnsController),
    ];
    const byKey = new Map(routes.map((r) => [r.key, r.permissions]));
    for (const key of [
      'GET admin/private-dining/suites', 'GET admin/private-dining/suites/:id',
      'POST admin/private-dining/suites', 'PATCH admin/private-dining/suites/:id',
      'DELETE admin/private-dining/suites/:id',
      'GET admin/private-dining/set-menus', 'POST admin/private-dining/set-menus',
      'PATCH admin/private-dining/set-menus/:id',
      'DELETE admin/private-dining/set-menus/:id',
      'GET admin/catering/packages', 'POST admin/catering/packages',
      'PATCH admin/catering/packages/:id', 'DELETE admin/catering/packages/:id',
      'GET admin/enquiries/add-ons', 'POST admin/enquiries/add-ons',
      'PATCH admin/enquiries/add-ons/:id', 'DELETE admin/enquiries/add-ons/:id',
    ]) {
      expect(byKey.has(key)).toBe(true);
      expect(byKey.get(key)).toEqual([
        key.startsWith('GET') ? 'enquiries.read' : 'enquiries.update',
      ]);
    }
  });
});
