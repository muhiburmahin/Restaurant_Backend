/**
 * Enquiries service — private-dining and catering enquiries: guests ask and
 * get an estimate, admins quote and reply.
 */
import { Injectable } from '@nestjs/common';
import type { Enquiry, EnquiryStatus, EnquiryType, Prisma } from '@prisma/client';
import { parseSort } from '../../common/dto/list-query.dto';
import { paginate, type PaginationDto } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../database/prisma.service';
import { codeRef } from '../../config/brand';
import {
  assertEnumFilter,
  assertPhone,
  createWithReferenceCode,
  enqueueOutbox,
  getSetting,
  parseReferenceSuffix,
  validationError,
  writeAudit,
} from '../audit-logs/shared.util';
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
import { EnquiriesCatalogueService } from './enquiries-catalogue.service';
import { presentPayment } from '../payments/payments-shared';
import type {
  CreateEnquiryDto, EnquiriesConfigDto, EnquiryQueryDto, EstimateDto,
  QuoteDto, UpdateEnquiryDto,
} from './enquiries.dto';
import {
  ENQUIRIES_DEFAULTS, TRANSITIONS, assertEnquiryTransition, computeEstimate,
  sanitizeEnquiriesConfig,
  type EnquiriesConfig, type Estimate,
} from './enquiries-estimate';

export {
  CreateEnquiryDto, EnquiriesConfigDto, EnquiryQueryDto, EnquiryTypeDto,
  EstimateDto, QuoteDto, UpdateEnquiryDto,
} from './enquiries.dto';
export {
  ENQUIRIES_DEFAULTS, assertEnquiryTransition, computeEstimate,
  type EnquiriesConfig, type Estimate, type EstimateInput,
} from './enquiries-estimate';

/** Reference-code kind per enquiry type; full prefix via codeRef(). */
const CODE_KIND: Record<EnquiryType, string> = {
  PRIVATE_DINING: 'PD',
  CATERING: 'CAT',
  EVENT_HOSTING: 'PD',
  CORPORATE_GIFT: 'CORP',
  MEDIA_PRESS: 'MSG',
  CONTACT: 'MSG',
};

@Injectable()
export class EnquiriesService {
  private readonly catalogue: EnquiriesCatalogueService;

  constructor(private readonly prisma: PrismaService) {
    this.catalogue = new EnquiriesCatalogueService(prisma);
  }

  async getConfig(): Promise<EnquiriesConfig> {
    const raw = await getSetting(this.prisma, 'enquiries.config', ENQUIRIES_DEFAULTS);
    return sanitizeEnquiriesConfig(raw as Record<string, unknown>);
  }

  async privateDiningData() {
    const [suites, setMenus, addOns] = await Promise.all([
      this.prisma.suite.findMany({
        where: { isActive: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.setMenu.findMany({
        where: { isActive: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.enquiryAddOn.findMany({
        where: { isActive: true, appliesTo: { has: 'PRIVATE_DINING' } },
        orderBy: { sortOrder: 'asc' },
      }),
    ]);
    return { suites, setMenus, addOns };
  }

  async cateringData() {
    const [packages, addOns] = await Promise.all([
      this.prisma.cateringPackage.findMany({
        where: { isActive: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.enquiryAddOn.findMany({
        where: { isActive: true, appliesTo: { has: 'CATERING' } },
        orderBy: { sortOrder: 'asc' },
      }),
    ]);
    return { packages, addOns };
  }

  private async resolveAddOns(slugs: string[] | undefined, type: EnquiryType) {
    if (!slugs?.length) return [];
    const addOns = await this.prisma.enquiryAddOn.findMany({
      where: { slug: { in: slugs }, isActive: true },
    });
    const found = new Set(addOns.map((a) => a.slug));
    const missing = slugs.filter((s) => !found.has(s));
    if (missing.length) {
      throw validationError(`Unknown add-on(s): ${missing.join(', ')}.`, 'addOnSlugs');
    }
    const wrongType = addOns.filter((a) => !a.appliesTo.includes(type));
    if (wrongType.length) {
      throw validationError(
        `Add-on(s) not available for ${type}: ${wrongType.map((a) => a.slug).join(', ')}.`,
        'addOnSlugs',
      );
    }
    return addOns;
  }

  async estimate(dto: EstimateDto): Promise<Estimate & { packageName: string | null }> {
    const config = await this.getConfig();
    const addOns = await this.resolveAddOns(dto.addOnSlugs, dto.type as EnquiryType);
    if (dto.type === 'PRIVATE_DINING' || dto.type === 'EVENT_HOSTING') {
      if (!dto.suiteId) throw validationError('suiteId is required for a private-dining estimate.', 'suiteId');
      if (!dto.setMenuId) throw validationError('setMenuId is required for a private-dining estimate.', 'setMenuId');
      const [suite, setMenu] = await Promise.all([
        this.prisma.suite.findFirst({ where: { id: dto.suiteId, isActive: true, deletedAt: null } }),
        this.prisma.setMenu.findFirst({ where: { id: dto.setMenuId, isActive: true, deletedAt: null } }),
      ]);
      if (!suite) throw validationError('suiteId does not match an available suite.', 'suiteId');
      if (!setMenu) throw validationError('setMenuId does not match an available set menu.', 'setMenuId');
      // Private dining is seated: seated capacity is the binding limit.
      if (dto.guests > suite.seatedCapacity) {
        const bigger = await this.prisma.suite.findFirst({
          where: { isActive: true, deletedAt: null, seatedCapacity: { gte: dto.guests } },
          orderBy: { seatedCapacity: 'asc' },
        });
        throw validationError(
          `${suite.name} seats up to ${suite.seatedCapacity} guests (${suite.standingCapacity} standing for a reception); ${dto.guests} seated guests will not fit.` +
            (bigger
              ? ` Try ${bigger.name} (seats ${bigger.seatedCapacity}).`
              : ' Please contact us about a standing reception or full buyout.'),
          'guests',
        );
      }
      const perPersonCents = setMenu.pricePerPersonCents
        + (dto.winePairing ? (setMenu.winePairingCents ?? 0) : 0);
      if (dto.winePairing && setMenu.winePairingCents === null) {
        throw validationError(`Wine pairing is not offered with ${setMenu.name}.`, 'winePairing');
      }
      return {
        ...computeEstimate({
          guests: dto.guests,
          perPersonCents,
          roomFeeCents: suite.roomFeeCents,
          minimumSpendCents: suite.minimumSpendCents,
          depositPercent: config.depositPercent,
          addOns,
        }),
        packageName: setMenu.name,
      };
    }
    if (dto.type === 'CATERING') {
      if (!dto.cateringPackageId) {
        throw validationError('cateringPackageId is required for a catering estimate.', 'cateringPackageId');
      }
      const pkg = await this.prisma.cateringPackage.findFirst({
        where: { id: dto.cateringPackageId, isActive: true, deletedAt: null },
      });
      if (!pkg) throw validationError('cateringPackageId does not match an available package.', 'cateringPackageId');
      if (dto.guests < pkg.minimumGuests) {
        throw validationError(
          `${pkg.name} needs at least ${pkg.minimumGuests} guests; you entered ${dto.guests}.`,
          'guests',
        );
      }
      return {
        ...computeEstimate({
          guests: dto.guests,
          perPersonCents: pkg.pricePerPersonCents,
          serviceFeePercent: config.cateringServiceFeePercent,
          depositPercent: config.depositPercent,
          addOns,
        }),
        packageName: pkg.name,
      };
    }
    throw validationError(`Estimates are not available for ${dto.type} enquiries.`, 'type');
  }

  async create(dto: CreateEnquiryDto) {
    const type = dto.type as EnquiryType;
    const isEventEnquiry = type === 'PRIVATE_DINING' || type === 'CATERING' || type === 'EVENT_HOSTING';
    if (dto.guestPhone) assertPhone(dto.guestPhone, 'guestPhone');
    if (isEventEnquiry) {
      if (!dto.guestPhone) throw validationError('guestPhone is required so we can reply about your event.', 'guestPhone');
      if (!dto.eventDate) throw validationError('eventDate is required.', 'eventDate');
      if (!dto.guests) throw validationError('guests is required.', 'guests');
    }
    let eventDate: Date | null = null;
    if (dto.eventDate) {
      eventDate = new Date(dto.eventDate);
      if (Number.isNaN(eventDate.getTime())) {
        throw validationError('eventDate must be a valid date.', 'eventDate');
      }
      if (isEventEnquiry && eventDate.getTime() < Date.now() - 24 * 3600 * 1000) {
        throw validationError('eventDate cannot be in the past.', 'eventDate');
      }
    }
    if (type === 'CONTACT' || type === 'MEDIA_PRESS') {
      if (!dto.message || dto.message.trim().length < 10) {
        throw validationError('message must be at least 10 characters so we can help.', 'message');
      }
    }
    let estimate: (Estimate & { packageName: string | null }) | null = null;
    if ((type === 'PRIVATE_DINING' || type === 'EVENT_HOSTING') && dto.suiteId && dto.setMenuId && dto.guests) {
      estimate = await this.estimate({
        type: dto.type, guests: dto.guests, suiteId: dto.suiteId,
        setMenuId: dto.setMenuId, winePairing: dto.winePairing, addOnSlugs: dto.addOnSlugs,
      });
    } else if (type === 'CATERING' && dto.cateringPackageId && dto.guests) {
      estimate = await this.estimate({
        type: dto.type, guests: dto.guests,
        cateringPackageId: dto.cateringPackageId, addOnSlugs: dto.addOnSlugs,
      });
    } else if (dto.suiteId) {
      const suite = await this.prisma.suite.findFirst({
        where: { id: dto.suiteId, isActive: true, deletedAt: null },
      });
      if (!suite) throw validationError('suiteId does not match an available suite.', 'suiteId');
      if (dto.guests && dto.guests > suite.seatedCapacity) {
        throw validationError(
          `${suite.name} seats up to ${suite.seatedCapacity} guests; ${dto.guests} seated guests will not fit.`,
          'guests',
        );
      }
    }

    if (dto.addOnSlugs?.length && !estimate) {
      await this.resolveAddOns(dto.addOnSlugs, type);
    }
    const prefix = codeRef(CODE_KIND[type]);
    const enquiry = await createWithReferenceCode(
      prefix,
      async () => {
        const last = await this.prisma.enquiry.findFirst({
          where: { code: { startsWith: `${prefix}-` } },
          orderBy: { code: 'desc' }, select: { code: true },
        });
        return parseReferenceSuffix(last?.code, prefix);
      },
      (code) =>
        this.prisma.$transaction(async (tx) => {
          const created = await tx.enquiry.create({
            data: {
              code,
              type,
              guestName: dto.guestName.trim(),
              guestEmail: dto.guestEmail.toLowerCase(),
              guestPhone: dto.guestPhone ?? null,
              companyName: dto.companyName ?? null,
              eventDate,
              guests: dto.guests ?? null,
              occasion: dto.occasion ?? null,
              budgetRange: dto.budgetRange ?? null,
              suiteId: dto.suiteId ?? null,
              setMenuId: dto.setMenuId ?? null,
              cateringPackageId: dto.cateringPackageId ?? null,
              addOnSlugs: dto.addOnSlugs ?? [],
              packageName: estimate?.packageName ?? null,
              venueArea: dto.venueArea ?? null,
              dietaryNote: dto.dietaryNote ?? null,
              message: dto.message ?? null,
              estimate: estimate
                ? (estimate as unknown as Prisma.InputJsonValue)
                : undefined,
              quoteTotalCents: estimate?.estimatedTotalCents ?? null,
              depositDueCents: estimate?.depositCents ?? null,
            },
          });
          // Round 53C: id + enum only; recipient/name/code derive
          // from the Enquiry row at drain time.
          await enqueueOutbox(tx, 'Enquiry', created.id, 'enquiry.received', {
            enquiryId: created.id, type,
          });
          return created;
        }),
    );
    const config = await this.getConfig();
    return {
      reference: enquiry.code,
      type: enquiry.type,
      status: enquiry.status,
      estimate,
      replyPromise:
        type === 'CONTACT'
          ? 'We reply within 1 business day.'
          : `We reply within ${config.slaHours} hours.`,
      nextSteps: [
        'We review your enquiry and check availability.',
        'We send a quote with the deposit due.',
        'Your date is held once the deposit is paid.',
      ],
    };
  }

  private withSla<T extends Enquiry>(enquiry: T, slaHours: number, now = new Date()) {
    const slaDueAt = new Date(enquiry.createdAt.getTime() + slaHours * 3600 * 1000);
    const awaitingFirstReply = !enquiry.firstReplyAt
      && ['NEW', 'CONTACTED'].includes(enquiry.status);
    return {
      ...enquiry,
      slaDueAt,
      slaHours,
      isOverdue: awaitingFirstReply && now > slaDueAt,
      elapsedMinutes: Math.max(
        0, Math.floor((now.getTime() - enquiry.createdAt.getTime()) / 60000),
      ),
      firstReplyMinutes: enquiry.firstReplyAt
        ? Math.floor((enquiry.firstReplyAt.getTime() - enquiry.createdAt.getTime()) / 60000)
        : null,
    };
  }

  async adminList(q: EnquiryQueryDto) {
    const config = await this.getConfig();
    const type = assertEnumFilter(q.type, [
      'PRIVATE_DINING', 'CATERING', 'EVENT_HOSTING', 'CORPORATE_GIFT', 'MEDIA_PRESS', 'CONTACT',
    ], 'type');
    const status = assertEnumFilter(q.status, [
      'NEW', 'CONTACTED', 'QUOTED', 'BOOKED', 'LOST', 'SPAM', 'ARCHIVED',
    ], 'status');
    if (q.overdue !== undefined && !['true', 'false'].includes(q.overdue)) {
      throw validationError('overdue must be true or false.', 'overdue');
    }
    const where: Prisma.EnquiryWhereInput = {
      ...(type ? { type } : {}),
      ...(status ? { status } : {}),
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
      ...(q.overdue === 'true'
        ? {
            firstReplyAt: null,
            ...(status ? {} : { status: { in: ['NEW', 'CONTACTED'] as EnquiryStatus[] } }),
            createdAt: { lt: new Date(Date.now() - config.slaHours * 3600 * 1000) },
          }
        : {}),
      ...(q.search
        ? {
            OR: [
              { code: { contains: q.search, mode: 'insensitive' } },
              { guestName: { contains: q.search, mode: 'insensitive' } },
              { guestEmail: { contains: q.search, mode: 'insensitive' } },
              { companyName: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total, counts] = await Promise.all([
      this.prisma.enquiry.findMany({
        where,
        orderBy: parseSort(q.sort, ['createdAt', 'eventDate', 'guests']),
        skip: q.skip, take: q.take,
        include: {
          suite: { select: { id: true, name: true } },
          assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
      }),
      this.prisma.enquiry.count({ where }),
      this.prisma.enquiry.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    return {
      ...paginate(items.map((i) => this.withSla(i, config.slaHours)), total, q.page, q.limit),
      statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    };
  }

  async adminDetail(id: string) {
    const enquiry = await this.prisma.enquiry.findUnique({
      where: { id },
      include: {
        suite: true,
        assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
        payments: true,
      },
    });
    if (!enquiry) throw AppError.notFound('Enquiry');
    const config = await this.getConfig();
    return this.withSla(
      { ...enquiry, payments: enquiry.payments.map(presentPayment) },
      config.slaHours,
    );
  }

  async adminUpdate(id: string, dto: UpdateEnquiryDto, actorId: string) {
    const enquiry = await this.prisma.enquiry.findUnique({ where: { id } });
    if (!enquiry) throw AppError.notFound('Enquiry');
    const nextStatus = dto.status as EnquiryStatus | undefined;
    if (nextStatus && !Object.keys(TRANSITIONS).includes(nextStatus)) {
      throw validationError(`Unknown enquiry status "${nextStatus}".`, 'status');
    }
    if (dto.assignedToId) {
      const assignee = await this.prisma.user.findFirst({
        where: { id: dto.assignedToId, deletedAt: null, role: { not: 'CUSTOMER' } },
      });
      if (!assignee) throw validationError('assignedToId must be a staff member.', 'assignedToId');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      // Round-18C: transition + lostReason checked on the locked fresh
      // row; concurrent admin updates both passed the stale check.
      await tx.$queryRaw`SELECT id FROM "Enquiry" WHERE id = ${id} FOR UPDATE`;
      const fresh = await tx.enquiry.findUnique({ where: { id } });
      if (!fresh) throw AppError.notFound('Enquiry');
      if (nextStatus) {
        assertEnquiryTransition(fresh.status, nextStatus);
        if (nextStatus === 'LOST' && !dto.lostReason && !fresh.lostReason) {
          throw validationError('lostReason is required when marking an enquiry lost (price/date/no-reply/other).', 'lostReason');
        }
      }
      // firstReplyAt marks an actual reply (contacted/quoted/booked), not
      // admin triage to LOST/SPAM/ARCHIVED.
      const leavesNew = nextStatus !== undefined
        && ['CONTACTED', 'QUOTED', 'BOOKED'].includes(nextStatus)
        && !fresh.firstReplyAt;
      const u = await tx.enquiry.update({
        where: { id },
        data: {
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(dto.assignedToId !== undefined ? { assignedToId: dto.assignedToId } : {}),
          ...(dto.lostReason !== undefined ? { lostReason: dto.lostReason } : {}),
          ...(leavesNew ? { firstReplyAt: new Date() } : {}),
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, {
        actorId, action: 'enquiry.update', entityType: 'Enquiry', entityId: id,
        before: { status: fresh.status, assignedToId: fresh.assignedToId },
        after: { status: u.status, assignedToId: u.assignedToId, lostReason: u.lostReason },
      });
      return u;
    });
    const config = await this.getConfig();
    return this.withSla(updated, config.slaHours);
  }

  /** Admin quote builder — same estimator maths as the public page. */
  async adminQuote(id: string, dto: QuoteDto, actorId: string) {
    const enquiry = await this.prisma.enquiry.findUnique({
      where: { id },
      include: { suite: true },
    });
    if (!enquiry) throw AppError.notFound('Enquiry');
    const config = await this.getConfig();
    const prior = (enquiry.estimate ?? {}) as Partial<Estimate>;
    // Re-quote preserves the guest's stored add-on selections unless the
    // admin explicitly replaces them.
    const addOnSlugs = dto.addOnSlugs ?? enquiry.addOnSlugs ?? [];
    const addOns = await this.resolveAddOns(addOnSlugs, enquiry.type);
    let perPersonCents = dto.perPersonCents ?? prior.perPersonCents ?? 0;
    if (perPersonCents === 0 && enquiry.setMenuId) {
      const setMenu = await this.prisma.setMenu.findUnique({
        where: { id: enquiry.setMenuId }, select: { pricePerPersonCents: true },
      });
      perPersonCents = setMenu?.pricePerPersonCents ?? 0;
    }
    if (perPersonCents === 0 && enquiry.cateringPackageId) {
      const pkg = await this.prisma.cateringPackage.findUnique({
        where: { id: enquiry.cateringPackageId }, select: { pricePerPersonCents: true },
      });
      perPersonCents = pkg?.pricePerPersonCents ?? 0;
    }
    const estimate = computeEstimate({
      guests: dto.guests ?? enquiry.guests ?? prior.guests ?? 1,
      perPersonCents,
      roomFeeCents: dto.roomFeeCents ?? prior.roomFeeCents ?? enquiry.suite?.roomFeeCents ?? 0,
      minimumSpendCents:
        dto.minimumSpendCents ?? prior.minimumSpendCents ?? enquiry.suite?.minimumSpendCents ?? 0,
      serviceFeePercent:
        dto.serviceFeePercent
        ?? prior.serviceFeePercent
        ?? (enquiry.type === 'CATERING' ? config.cateringServiceFeePercent : 0),
      depositPercent: dto.depositPercent ?? prior.depositPercent ?? config.depositPercent,
      addOns,
    });
    if (estimate.estimatedTotalCents <= 0) {
      throw validationError(
        'Quote total is $0 — set a per-person price (or minimum spend) before quoting.',
        'perPersonCents',
      );
    }
    assertEnquiryTransition(enquiry.status, 'QUOTED');
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Enquiry" WHERE id = ${id} FOR UPDATE`;
      const fresh = await tx.enquiry.findUnique({ where: { id }, select: { status: true } });
      if (!fresh) throw AppError.notFound('Enquiry');
      assertEnquiryTransition(fresh.status, 'QUOTED');
      const u = await tx.enquiry.update({
        where: { id },
        data: {
          status: 'QUOTED',
          estimate: estimate as unknown as Prisma.InputJsonValue,
          quoteTotalCents: estimate.estimatedTotalCents,
          depositDueCents: estimate.depositCents,
          guests: estimate.guests,
          addOnSlugs,
          firstReplyAt: enquiry.firstReplyAt ?? new Date(),
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, {
        actorId, action: 'enquiry.quote', entityType: 'Enquiry', entityId: id,
        before: { quoteTotalCents: enquiry.quoteTotalCents },
        after: { quoteTotalCents: estimate.estimatedTotalCents, depositCents: estimate.depositCents },
      });
      if (dto.sendToGuest) {
        await enqueueOutbox(tx, 'Enquiry', id, 'enquiry.quoted', {
          enquiryId: id,
          quoteTotalCents: estimate.estimatedTotalCents,
          depositCents: estimate.depositCents,
        });
      }
      return u;
    });
    return { ...this.withSla(updated, config.slaHours), estimate };
  }

  async adminUpdateConfig(dto: EnquiriesConfigDto, actorId: string) {
    const current = await this.getConfig();
    const next = { ...current, ...dto };
    await this.prisma.$transaction(async (tx) => {
      await tx.siteSetting.upsert({
        where: { key: 'enquiries.config' },
        update: {
          value: next as Prisma.InputJsonValue, updatedById: actorId,
          version: { increment: 1 },
        },
        create: {
          key: 'enquiries.config', group: 'enquiries',
          label: 'Enquiry estimator + SLA', isPublic: false,
          updatedById: actorId, value: next as Prisma.InputJsonValue,
        },
      });
      await writeAudit(tx, {
        actorId, action: 'enquiry.config_update', entityType: 'SiteSetting',
        entityId: 'enquiries.config', before: current, after: next,
      });
    });
    return next;
  }

  // Admin catalogue delegates (implementation: EnquiriesCatalogueService).

  adminListSuites(q: PaginationDto) {
    return this.catalogue.adminListSuites(q);
  }

  adminSuiteDetail(id: string) {
    return this.catalogue.adminSuiteDetail(id);
  }

  adminCreateSuite(dto: CreateSuiteDto, actorId: string) {
    return this.catalogue.adminCreateSuite(dto, actorId);
  }

  adminUpdateSuite(id: string, dto: UpdateSuiteDto, actorId: string) {
    return this.catalogue.adminUpdateSuite(id, dto, actorId);
  }

  adminDeleteSuite(id: string, actorId: string) {
    return this.catalogue.adminDeleteSuite(id, actorId);
  }

  adminListSetMenus(q: PaginationDto) {
    return this.catalogue.adminListSetMenus(q);
  }

  adminSetMenuDetail(id: string) {
    return this.catalogue.adminSetMenuDetail(id);
  }

  adminCreateSetMenu(dto: CreateSetMenuDto, actorId: string) {
    return this.catalogue.adminCreateSetMenu(dto, actorId);
  }

  adminUpdateSetMenu(id: string, dto: UpdateSetMenuDto, actorId: string) {
    return this.catalogue.adminUpdateSetMenu(id, dto, actorId);
  }

  adminDeleteSetMenu(id: string, actorId: string) {
    return this.catalogue.adminDeleteSetMenu(id, actorId);
  }

  adminListCateringPackages(q: PaginationDto) {
    return this.catalogue.adminListCateringPackages(q);
  }

  adminCateringPackageDetail(id: string) {
    return this.catalogue.adminCateringPackageDetail(id);
  }

  adminCreateCateringPackage(dto: CreateCateringPackageDto, actorId: string,) {
    return this.catalogue.adminCreateCateringPackage(dto, actorId);
  }

  adminUpdateCateringPackage(id: string, dto: UpdateCateringPackageDto, actorId: string,) {
    return this.catalogue.adminUpdateCateringPackage(id, dto, actorId);
  }

  adminDeleteCateringPackage(id: string, actorId: string) {
    return this.catalogue.adminDeleteCateringPackage(id, actorId);
  }

  adminListEnquiryAddOns(q: PaginationDto) {
    return this.catalogue.adminListEnquiryAddOns(q);
  }

  adminEnquiryAddOnDetail(id: string) {
    return this.catalogue.adminEnquiryAddOnDetail(id);
  }

  adminCreateEnquiryAddOn(dto: CreateEnquiryAddOnDto, actorId: string) {
    return this.catalogue.adminCreateEnquiryAddOn(dto, actorId);
  }

  adminUpdateEnquiryAddOn(id: string, dto: UpdateEnquiryAddOnDto, actorId: string,) {
    return this.catalogue.adminUpdateEnquiryAddOn(id, dto, actorId);
  }

  adminDeleteEnquiryAddOn(id: string, actorId: string) {
    return this.catalogue.adminDeleteEnquiryAddOn(id, actorId);
  }
}
