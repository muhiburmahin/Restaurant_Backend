/**
 * Enquiries catalogue service — admins manage the private-dining suites and
 * set menus that guests can enquire about.
 */
import { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { paginate, type PaginationDto } from '../../common/dto/pagination.dto';
import { PrismaService } from '../../database/prisma.service';
import { validationError, writeAudit } from '../audit-logs/shared.util';
import {
  CreateCateringPackageDto,
  CreateEnquiryAddOnDto,
  CreateSetMenuDto,
  CreateSuiteDto,
  UpdateCateringPackageDto,
  UpdateEnquiryAddOnDto,
  UpdateSetMenuDto,
  UpdateSuiteDto,
} from './catalogue.dto';

/** Admin catalogue collaborator for EnquiriesService (see facade). */
export class EnquiriesCatalogueService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------- admin catalogue
  // Round-3 finding 4: suites / set menus / catering packages / add-ons
  // were seed-only. DELETE is referential-safe: a row referenced by any
  // enquiry is deactivated (isActive=false, hidden publicly, still
  // listed/reactivatable in admin); an unreferenced row is hard-deleted
  // so its slug can be reused. Every write is audit-logged in the same
  // transaction, like the neighbouring admin CRUD.

  private catalogueSlug(name: string, slug?: string): string {
    return (
      slug ??
      (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
        .slice(0, 80) || 'item')
    );
  }

  private assertSlugFree(slug: string, taken: boolean): void {
    if (taken) {
      const message = `slug "${slug}" is already in use. Choose another slug.`;
      throw AppError.conflict(message, [{ field: 'slug', messages: [message] }]);
    }
  }

  private definedOnly<T extends Record<string, unknown>>(dto: T): Partial<T> {
    return Object.fromEntries(
      Object.entries(dto).filter(([, v]) => v !== undefined),
    ) as Partial<T>;
  }

  private async assertLocation(locationId: string | null | undefined) {
    if (!locationId) return;
    const location = await this.prisma.location.findFirst({
      where: { id: locationId, deletedAt: null },
      select: { id: true },
    });
    if (!location) {
      throw validationError('locationId does not match a location.', 'locationId');
    }
  }

  // suites ---------------------------------------------------------------
  async adminListSuites(q: PaginationDto) {
    const [suites, total, counts] = await Promise.all([
      this.prisma.suite.findMany({
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip: q.skip, take: q.take,
      }),
      this.prisma.suite.count({ where: { deletedAt: null } }),
      this.prisma.enquiry.groupBy({
        by: ['suiteId'], _count: { _all: true },
        where: { suiteId: { not: null } },
      }),
    ]);
    const byId = new Map(counts.map((c) => [c.suiteId, c._count._all]));
    return paginate(
      suites.map((s) => ({ ...s, referenceCount: byId.get(s.id) ?? 0 })),
      total, q.page, q.limit,
    );
  }

  async adminSuiteDetail(id: string) {
    const suite = await this.prisma.suite.findFirst({
      where: { id, deletedAt: null },
    });
    if (!suite) throw AppError.notFound('Suite');
    const referenceCount = await this.prisma.enquiry.count({
      where: { suiteId: id },
    });
    return { ...suite, referenceCount };
  }

  async adminCreateSuite(dto: CreateSuiteDto, actorId: string) {
    const slug = this.catalogueSlug(dto.name, dto.slug);
    this.assertSlugFree(
      slug,
      Boolean(await this.prisma.suite.findUnique({ where: { slug } })),
    );
    await this.assertLocation(dto.locationId);
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.suite.create({
        data: {
          slug,
          name: dto.name,
          description: dto.description ?? null,
          imageUrl: dto.imageUrl ?? null,
          imageAlt: dto.imageAlt ?? null,
          seatedCapacity: dto.seatedCapacity,
          standingCapacity: dto.standingCapacity,
          hoursLabel: dto.hoursLabel ?? null,
          minimumSpendCents: dto.minimumSpendCents ?? 0,
          roomFeeCents: dto.roomFeeCents ?? 0,
          features: dto.features ?? [],
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
          locationId: dto.locationId ?? null,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'suite.create', entityType: 'Suite',
        entityId: row.id, after: row,
      });
      return row;
    });
    return { ...created, referenceCount: 0 };
  }

  async adminUpdateSuite(id: string, dto: UpdateSuiteDto, actorId: string) {
    const suite = await this.prisma.suite.findFirst({
      where: { id, deletedAt: null },
    });
    if (!suite) throw AppError.notFound('Suite');
    if (dto.slug !== undefined && dto.slug !== suite.slug) {
      this.assertSlugFree(
        dto.slug,
        Boolean(await this.prisma.suite.findUnique({ where: { slug: dto.slug } })),
      );
    }
    await this.assertLocation(dto.locationId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.suite.update({
        where: { id }, data: this.definedOnly({ ...dto }),
      });
      await writeAudit(tx, {
        actorId, action: 'suite.update', entityType: 'Suite', entityId: id,
        before: suite, after: row,
      });
      return row;
    });
    const referenceCount = await this.prisma.enquiry.count({
      where: { suiteId: id },
    });
    return { ...updated, referenceCount };
  }

  async adminDeleteSuite(id: string, actorId: string) {
    const suite = await this.prisma.suite.findFirst({
      where: { id, deletedAt: null },
    });
    if (!suite) throw AppError.notFound('Suite');
    return this.prisma.$transaction(async (tx) => {
      const referenceCount = await tx.enquiry.count({ where: { suiteId: id } });
      if (referenceCount > 0) {
        const row = await tx.suite.update({
          where: { id }, data: { isActive: false },
        });
        await writeAudit(tx, {
          actorId, action: 'suite.deactivate', entityType: 'Suite',
          entityId: id, before: suite,
          after: { ...row, referenceCount },
        });
        return { id, deleted: false, deactivated: true, isActive: false, referenceCount };
      }
      await tx.suite.delete({ where: { id } });
      await writeAudit(tx, {
        actorId, action: 'suite.delete', entityType: 'Suite', entityId: id,
        before: suite, after: { deleted: true, referenceCount },
      });
      return { id, deleted: true, deactivated: false, referenceCount };
    });
  }

  // set menus --------------------------------------------------------------
  async adminListSetMenus(q: PaginationDto) {
    const [menus, total, counts] = await Promise.all([
      this.prisma.setMenu.findMany({
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip: q.skip, take: q.take,
      }),
      this.prisma.setMenu.count({ where: { deletedAt: null } }),
      this.prisma.enquiry.groupBy({
        by: ['setMenuId'], _count: { _all: true },
        where: { setMenuId: { not: null } },
      }),
    ]);
    const byId = new Map(counts.map((c) => [c.setMenuId, c._count._all]));
    return paginate(
      menus.map((m) => ({ ...m, referenceCount: byId.get(m.id) ?? 0 })),
      total, q.page, q.limit,
    );
  }

  async adminSetMenuDetail(id: string) {
    const menu = await this.prisma.setMenu.findFirst({
      where: { id, deletedAt: null },
    });
    if (!menu) throw AppError.notFound('Set menu');
    const referenceCount = await this.prisma.enquiry.count({
      where: { setMenuId: id },
    });
    return { ...menu, referenceCount };
  }

  async adminCreateSetMenu(dto: CreateSetMenuDto, actorId: string) {
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.setMenu.create({
        data: {
          name: dto.name,
          description: dto.description ?? null,
          coursesSummary: dto.coursesSummary ?? null,
          pricePerPersonCents: dto.pricePerPersonCents,
          winePairingCents: dto.winePairingCents ?? null,
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'set_menu.create', entityType: 'SetMenu',
        entityId: row.id, after: row,
      });
      return row;
    });
    return { ...created, referenceCount: 0 };
  }

  async adminUpdateSetMenu(id: string, dto: UpdateSetMenuDto, actorId: string) {
    const menu = await this.prisma.setMenu.findFirst({
      where: { id, deletedAt: null },
    });
    if (!menu) throw AppError.notFound('Set menu');
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.setMenu.update({
        where: { id }, data: this.definedOnly({ ...dto }),
      });
      await writeAudit(tx, {
        actorId, action: 'set_menu.update', entityType: 'SetMenu',
        entityId: id, before: menu, after: row,
      });
      return row;
    });
    const referenceCount = await this.prisma.enquiry.count({
      where: { setMenuId: id },
    });
    return { ...updated, referenceCount };
  }

  async adminDeleteSetMenu(id: string, actorId: string) {
    const menu = await this.prisma.setMenu.findFirst({
      where: { id, deletedAt: null },
    });
    if (!menu) throw AppError.notFound('Set menu');
    return this.prisma.$transaction(async (tx) => {
      const referenceCount = await tx.enquiry.count({
        where: { setMenuId: id },
      });
      if (referenceCount > 0) {
        const row = await tx.setMenu.update({
          where: { id }, data: { isActive: false },
        });
        await writeAudit(tx, {
          actorId, action: 'set_menu.deactivate', entityType: 'SetMenu',
          entityId: id, before: menu, after: { ...row, referenceCount },
        });
        return { id, deleted: false, deactivated: true, isActive: false, referenceCount };
      }
      await tx.setMenu.delete({ where: { id } });
      await writeAudit(tx, {
        actorId, action: 'set_menu.delete', entityType: 'SetMenu',
        entityId: id, before: menu, after: { deleted: true, referenceCount },
      });
      return { id, deleted: true, deactivated: false, referenceCount };
    });
  }

  // catering packages --------------------------------------------------------
  async adminListCateringPackages(q: PaginationDto) {
    const [packages, total, counts] = await Promise.all([
      this.prisma.cateringPackage.findMany({
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip: q.skip, take: q.take,
      }),
      this.prisma.cateringPackage.count({ where: { deletedAt: null } }),
      this.prisma.enquiry.groupBy({
        by: ['cateringPackageId'], _count: { _all: true },
        where: { cateringPackageId: { not: null } },
      }),
    ]);
    const byId = new Map(
      counts.map((c) => [c.cateringPackageId, c._count._all]),
    );
    return paginate(
      packages.map((p) => ({ ...p, referenceCount: byId.get(p.id) ?? 0 })),
      total, q.page, q.limit,
    );
  }

  async adminCateringPackageDetail(id: string) {
    const pkg = await this.prisma.cateringPackage.findFirst({
      where: { id, deletedAt: null },
    });
    if (!pkg) throw AppError.notFound('Catering package');
    const referenceCount = await this.prisma.enquiry.count({
      where: { cateringPackageId: id },
    });
    return { ...pkg, referenceCount };
  }

  async adminCreateCateringPackage(
    dto: CreateCateringPackageDto, actorId: string,
  ) {
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.cateringPackage.create({
        data: {
          name: dto.name,
          description: dto.description ?? null,
          serviceStyle: dto.serviceStyle,
          pricePerPersonCents: dto.pricePerPersonCents,
          minimumGuests: dto.minimumGuests ?? 10,
          includes: dto.includes ?? [],
          isPopular: dto.isPopular ?? false,
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'catering_package.create',
        entityType: 'CateringPackage', entityId: row.id, after: row,
      });
      return row;
    });
    return { ...created, referenceCount: 0 };
  }

  async adminUpdateCateringPackage(
    id: string, dto: UpdateCateringPackageDto, actorId: string,
  ) {
    const pkg = await this.prisma.cateringPackage.findFirst({
      where: { id, deletedAt: null },
    });
    if (!pkg) throw AppError.notFound('Catering package');
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.cateringPackage.update({
        where: { id }, data: this.definedOnly({ ...dto }),
      });
      await writeAudit(tx, {
        actorId, action: 'catering_package.update',
        entityType: 'CateringPackage', entityId: id,
        before: pkg, after: row,
      });
      return row;
    });
    const referenceCount = await this.prisma.enquiry.count({
      where: { cateringPackageId: id },
    });
    return { ...updated, referenceCount };
  }

  async adminDeleteCateringPackage(id: string, actorId: string) {
    const pkg = await this.prisma.cateringPackage.findFirst({
      where: { id, deletedAt: null },
    });
    if (!pkg) throw AppError.notFound('Catering package');
    return this.prisma.$transaction(async (tx) => {
      const referenceCount = await tx.enquiry.count({
        where: { cateringPackageId: id },
      });
      if (referenceCount > 0) {
        const row = await tx.cateringPackage.update({
          where: { id }, data: { isActive: false },
        });
        await writeAudit(tx, {
          actorId, action: 'catering_package.deactivate',
          entityType: 'CateringPackage', entityId: id,
          before: pkg, after: { ...row, referenceCount },
        });
        return { id, deleted: false, deactivated: true, isActive: false, referenceCount };
      }
      await tx.cateringPackage.delete({ where: { id } });
      await writeAudit(tx, {
        actorId, action: 'catering_package.delete',
        entityType: 'CateringPackage', entityId: id,
        before: pkg, after: { deleted: true, referenceCount },
      });
      return { id, deleted: true, deactivated: false, referenceCount };
    });
  }

  // enquiry add-ons ----------------------------------------------------------
  async adminListEnquiryAddOns(q: PaginationDto) {
    const [addOns, total] = await Promise.all([
      this.prisma.enquiryAddOn.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip: q.skip, take: q.take,
      }),
      this.prisma.enquiryAddOn.count(),
    ]);
    // Round-31C: one unnest aggregate for the whole page instead of
    // a count per add-on. COUNT(DISTINCT id) matches the previous
    // addOnSlugs-has count even if a stored array repeats a slug.
    const counts = addOns.length
      ? await this.prisma.$queryRaw<Array<{ slug: string; count: number }>>`
          SELECT slug, COUNT(DISTINCT e.id)::int AS count
          FROM "Enquiry" e, unnest(e."addOnSlugs") AS slug
          WHERE slug IN (${Prisma.join(addOns.map((a) => a.slug))})
          GROUP BY slug`
      : [];
    const bySlug = new Map(counts.map((c) => [c.slug, c.count]));
    return paginate(
      addOns.map((a) => ({ ...a, referenceCount: bySlug.get(a.slug) ?? 0 })),
      total, q.page, q.limit,
    );
  }

  async adminEnquiryAddOnDetail(id: string) {
    const addOn = await this.prisma.enquiryAddOn.findUnique({ where: { id } });
    if (!addOn) throw AppError.notFound('Enquiry add-on');
    const referenceCount = await this.prisma.enquiry.count({
      where: { addOnSlugs: { has: addOn.slug } },
    });
    return { ...addOn, referenceCount };
  }

  async adminCreateEnquiryAddOn(dto: CreateEnquiryAddOnDto, actorId: string) {
    const slug = this.catalogueSlug(dto.name, dto.slug);
    this.assertSlugFree(
      slug,
      Boolean(await this.prisma.enquiryAddOn.findUnique({ where: { slug } })),
    );
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.enquiryAddOn.create({
        data: {
          slug,
          name: dto.name,
          appliesTo: [...new Set(dto.appliesTo)],
          priceCents: dto.priceCents,
          isPerPerson: dto.isPerPerson ?? false,
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'enquiry_add_on.create',
        entityType: 'EnquiryAddOn', entityId: row.id, after: row,
      });
      return row;
    });
    return { ...created, referenceCount: 0 };
  }

  async adminUpdateEnquiryAddOn(
    id: string, dto: UpdateEnquiryAddOnDto, actorId: string,
  ) {
    const addOn = await this.prisma.enquiryAddOn.findUnique({ where: { id } });
    if (!addOn) throw AppError.notFound('Enquiry add-on');
    const referencing = await this.prisma.enquiry.findMany({
      where: { addOnSlugs: { has: addOn.slug } },
      select: { type: true },
      distinct: ['type'],
    });
    // Enquiries store the slug (and are re-quoted by resolving it), so a
    // referenced add-on cannot be renamed or narrowed away from a type
    // that already selected it.
    if (dto.slug !== undefined && dto.slug !== addOn.slug) {
      if (referencing.length > 0) {
        throw validationError(
          'slug cannot change once an enquiry references this add-on. Deactivate it and create a new add-on instead.',
          'slug',
        );
      }
      this.assertSlugFree(
        dto.slug,
        Boolean(
          await this.prisma.enquiryAddOn.findUnique({
            where: { slug: dto.slug },
          }),
        ),
      );
    }
    if (dto.appliesTo !== undefined) {
      const removedInUse = referencing
        .map((r) => r.type)
        .filter((t) => !dto.appliesTo?.includes(t));
      if (removedInUse.length > 0) {
        throw validationError(
          `appliesTo cannot drop ${removedInUse.join(', ')} while enquiries of that type reference this add-on.`,
          'appliesTo',
        );
      }
    }
    const data = this.definedOnly({ ...dto });
    if (data.appliesTo) data.appliesTo = [...new Set(data.appliesTo)];
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.enquiryAddOn.update({ where: { id }, data });
      await writeAudit(tx, {
        actorId, action: 'enquiry_add_on.update',
        entityType: 'EnquiryAddOn', entityId: id,
        before: addOn, after: row,
      });
      return row;
    });
    const referenceCount = await this.prisma.enquiry.count({
      where: { addOnSlugs: { has: updated.slug } },
    });
    return { ...updated, referenceCount };
  }

  async adminDeleteEnquiryAddOn(id: string, actorId: string) {
    const addOn = await this.prisma.enquiryAddOn.findUnique({ where: { id } });
    if (!addOn) throw AppError.notFound('Enquiry add-on');
    return this.prisma.$transaction(async (tx) => {
      const referenceCount = await tx.enquiry.count({
        where: { addOnSlugs: { has: addOn.slug } },
      });
      if (referenceCount > 0) {
        const row = await tx.enquiryAddOn.update({
          where: { id }, data: { isActive: false },
        });
        await writeAudit(tx, {
          actorId, action: 'enquiry_add_on.deactivate',
          entityType: 'EnquiryAddOn', entityId: id,
          before: addOn, after: { ...row, referenceCount },
        });
        return { id, deleted: false, deactivated: true, isActive: false, referenceCount };
      }
      await tx.enquiryAddOn.delete({ where: { id } });
      await writeAudit(tx, {
        actorId, action: 'enquiry_add_on.delete',
        entityType: 'EnquiryAddOn', entityId: id,
        before: addOn, after: { deleted: true, referenceCount },
      });
      return { id, deleted: true, deactivated: false, referenceCount };
    });
  }
}
