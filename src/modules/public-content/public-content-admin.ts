/** Admin CMS catalogue CRUD: content blocks, gallery, FAQs, team,
 * timeline, suppliers, press items (round-11 split). */
import { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort, type ListQueryDto } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import { definedOnly } from '../restaurant-config/shared';
import { writeAudit } from '../audit-logs/shared.util';
import type { ContentBlocksListQueryDto, CreateContentBlockDto, CreateFaqDto, CreateGalleryItemDto, CreatePressItemDto, CreateSupplierDto, CreateTeamMemberDto, CreateTimelineItemDto, FaqQueryDto, GalleryQueryDto, UpdateContentBlockDto, UpdateFaqDto, UpdateGalleryItemDto, UpdatePressItemDto, UpdateSupplierDto, UpdateTeamMemberDto, UpdateTimelineItemDto } from './dto';
import { bad, validateContentDto } from './public-content-helpers';

export class PublicContentAdminCatalogue {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------- admin: content blocks
  async listContentBlocks(query: ContentBlocksListQueryDto) {
    const where = {
      deletedAt: null,
      ...(query.pageKey ? { pageKey: query.pageKey } : {}),
      ...(query.search ? { OR: [{ title: { contains: query.search, mode: 'insensitive' as const } }, { blockKey: { contains: query.search, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.contentBlock.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'pageKey', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.contentBlock.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createContentBlock(dto: CreateContentBlockDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.contentBlock.create({ data: { ...definedOnly(dto), data: dto.data as Prisma.InputJsonValue | undefined } });
      await writeAudit(tx, {
      actorId, action: 'contentblock.create', entityType: 'ContentBlock',
      entityId: item.id, after: item,
    });
      return item;
    });
  }

  async updateContentBlock(id: string, dto: UpdateContentBlockDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    const before = await this.prisma.contentBlock.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Content block');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.contentBlock.update({
      where: { id },
      data: { ...definedOnly(dto), data: dto.data as Prisma.InputJsonValue | undefined },
    });
      await writeAudit(tx, {
      actorId, action: 'contentblock.update', entityType: 'ContentBlock',
      entityId: id, before, after: item,
    });
      return item;
    });
  }

  async deleteContentBlock(id: string, actorId: string) {
    const before = await this.prisma.contentBlock.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Content block');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.contentBlock.update({
      where: { id },
      data: { deletedAt: new Date(), isPublished: false },
    });
      await writeAudit(tx, {
      actorId, action: 'contentblock.delete', entityType: 'ContentBlock',
      entityId: id, before, after: item,
    });
      return { deleted: true, id };
    });
  }

  // ---------------------------------------------------------- admin: gallery items
  async listGalleryItems(query: GalleryQueryDto) {
    const where = {
      deletedAt: null,
      ...(query.category ? { category: query.category } : {}),
      ...(query.search ? { OR: [{ caption: { contains: query.search, mode: 'insensitive' as const } }, { imageAlt: { contains: query.search, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.galleryItem.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'category', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.galleryItem.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createGalleryItem(dto: CreateGalleryItemDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.galleryItem.create({ data: definedOnly(dto) });
      await writeAudit(tx, {
      actorId, action: 'galleryitem.create', entityType: 'GalleryItem',
      entityId: item.id, after: item,
    });
      return item;
    });
  }

  async updateGalleryItem(id: string, dto: UpdateGalleryItemDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    const before = await this.prisma.galleryItem.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Gallery item');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.galleryItem.update({
      where: { id },
      data: definedOnly(dto),
    });
      await writeAudit(tx, {
      actorId, action: 'galleryitem.update', entityType: 'GalleryItem',
      entityId: id, before, after: item,
    });
      return item;
    });
  }

  async deleteGalleryItem(id: string, actorId: string) {
    const before = await this.prisma.galleryItem.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Gallery item');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.galleryItem.update({
      where: { id },
      data: { deletedAt: new Date(), isPublished: false },
    });
      await writeAudit(tx, {
      actorId, action: 'galleryitem.delete', entityType: 'GalleryItem',
      entityId: id, before, after: item,
    });
      return { deleted: true, id };
    });
  }

  // ---------------------------------------------------------- admin: faqs
  async listFaqs(query: FaqQueryDto) {
    const where = {
      deletedAt: null,
      ...(query.category ? { category: query.category } : {}),
      ...(query.search ? { OR: [{ question: { contains: query.search, mode: 'insensitive' as const } }, { answer: { contains: query.search, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.faq.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'category', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.faq.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createFaq(dto: CreateFaqDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.faq.create({ data: definedOnly(dto) });
      await writeAudit(tx, {
      actorId, action: 'faq.create', entityType: 'Faq',
      entityId: item.id, after: item,
    });
      return item;
    });
  }

  async updateFaq(id: string, dto: UpdateFaqDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    const before = await this.prisma.faq.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('FAQ');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.faq.update({
      where: { id },
      data: definedOnly(dto),
    });
      await writeAudit(tx, {
      actorId, action: 'faq.update', entityType: 'Faq',
      entityId: id, before, after: item,
    });
      return item;
    });
  }

  async deleteFaq(id: string, actorId: string) {
    const before = await this.prisma.faq.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('FAQ');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.faq.update({
      where: { id },
      data: { deletedAt: new Date(), isPublished: false },
    });
      await writeAudit(tx, {
      actorId, action: 'faq.delete', entityType: 'Faq',
      entityId: id, before, after: item,
    });
      return { deleted: true, id };
    });
  }

  // ---------------------------------------------------------- admin: team members
  async listTeamMembers(query: ListQueryDto) {
    const where = {
      deletedAt: null,
      ...(query.search ? { OR: [{ name: { contains: query.search, mode: 'insensitive' as const } }, { roleTitle: { contains: query.search, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.teamMember.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'name', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.teamMember.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createTeamMember(dto: CreateTeamMemberDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.teamMember.create({ data: definedOnly(dto) });
      await writeAudit(tx, {
      actorId, action: 'teammember.create', entityType: 'TeamMember',
      entityId: item.id, after: item,
    });
      return item;
    });
  }

  async updateTeamMember(id: string, dto: UpdateTeamMemberDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    const before = await this.prisma.teamMember.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Team member');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.teamMember.update({
      where: { id },
      data: definedOnly(dto),
    });
      await writeAudit(tx, {
      actorId, action: 'teammember.update', entityType: 'TeamMember',
      entityId: id, before, after: item,
    });
      return item;
    });
  }

  async deleteTeamMember(id: string, actorId: string) {
    const before = await this.prisma.teamMember.findFirst({ where: { id, deletedAt: null } });
    if (!before) throw AppError.notFound('Team member');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.teamMember.update({
      where: { id },
      data: { deletedAt: new Date(), isPublished: false },
    });
      await writeAudit(tx, {
      actorId, action: 'teammember.delete', entityType: 'TeamMember',
      entityId: id, before, after: item,
    });
      return { deleted: true, id };
    });
  }

  // ---------------------------------------------------------- admin: timeline items
  async listTimelineItems(query: ListQueryDto) {
    const where = {
      ...(query.search ? { OR: [{ title: { contains: query.search, mode: 'insensitive' as const } }, { yearLabel: { contains: query.search, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.timelineItem.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.timelineItem.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createTimelineItem(dto: CreateTimelineItemDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.timelineItem.create({ data: definedOnly(dto) });
      await writeAudit(tx, {
      actorId, action: 'timelineitem.create', entityType: 'TimelineItem',
      entityId: item.id, after: item,
    });
      return item;
    });
  }

  async updateTimelineItem(id: string, dto: UpdateTimelineItemDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    const before = await this.prisma.timelineItem.findFirst({ where: { id } });
    if (!before) throw AppError.notFound('Timeline item');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.timelineItem.update({
      where: { id },
      data: definedOnly(dto),
    });
      await writeAudit(tx, {
      actorId, action: 'timelineitem.update', entityType: 'TimelineItem',
      entityId: id, before, after: item,
    });
      return item;
    });
  }

  async deleteTimelineItem(id: string, actorId: string) {
    const before = await this.prisma.timelineItem.findFirst({ where: { id } });
    if (!before) throw AppError.notFound('Timeline item');
    await this.prisma.$transaction(async (tx) => {
      await tx.timelineItem.delete({ where: { id } });
      const item = before;
      await writeAudit(tx, {
      actorId, action: 'timelineitem.delete', entityType: 'TimelineItem',
      entityId: id, before, after: item,
    });
    });
    return { deleted: true, id };
  }

  // ---------------------------------------------------------- admin: suppliers
  async listSuppliers(query: ListQueryDto) {
    const where = {
      ...(query.search ? { OR: [{ name: { contains: query.search, mode: 'insensitive' as const } }, { kind: { contains: query.search, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.supplier.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'name', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.supplier.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createSupplier(dto: CreateSupplierDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.supplier.create({ data: definedOnly(dto) });
      await writeAudit(tx, {
      actorId, action: 'supplier.create', entityType: 'Supplier',
      entityId: item.id, after: item,
    });
      return item;
    });
  }

  async updateSupplier(id: string, dto: UpdateSupplierDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    const before = await this.prisma.supplier.findFirst({ where: { id } });
    if (!before) throw AppError.notFound('Supplier');
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.supplier.update({
      where: { id },
      data: definedOnly(dto),
    });
      await writeAudit(tx, {
      actorId, action: 'supplier.update', entityType: 'Supplier',
      entityId: id, before, after: item,
    });
      return item;
    });
  }

  async deleteSupplier(id: string, actorId: string) {
    const before = await this.prisma.supplier.findFirst({ where: { id } });
    if (!before) throw AppError.notFound('Supplier');
    await this.prisma.$transaction(async (tx) => {
      await tx.supplier.delete({ where: { id } });
      const item = before;
      await writeAudit(tx, {
      actorId, action: 'supplier.delete', entityType: 'Supplier',
      entityId: id, before, after: item,
    });
    });
    return { deleted: true, id };
  }

  // ---------------------------------------------------------- admin: press items
  async listPressItems(query: ListQueryDto) {
    const where = {
      ...(query.search ? { OR: [{ outletName: { contains: query.search, mode: 'insensitive' as const } }, { awardLabel: { contains: query.search, mode: 'insensitive' as const } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.pressItem.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.pressItem.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async createPressItem(dto: CreatePressItemDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    this.validatePressItem({
      outletName: dto.outletName ?? null,
      quote: dto.quote ?? null,
      awardLabel: dto.awardLabel ?? null,
      isPlaceholder: dto.isPlaceholder ?? true,
      isPublished: dto.isPublished ?? false,
    });
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.pressItem.create({ data: definedOnly(dto) });
      await writeAudit(tx, {
      actorId, action: 'pressitem.create', entityType: 'PressItem',
      entityId: item.id, after: item,
    });
      return item;
    });
  }

  async updatePressItem(id: string, dto: UpdatePressItemDto, actorId: string) {
    validateContentDto(dto as unknown as Record<string, unknown>);
    const before = await this.prisma.pressItem.findFirst({ where: { id } });
    if (!before) throw AppError.notFound('Press item');
    this.validatePressItem({
      outletName: dto.outletName === undefined ? before.outletName : dto.outletName,
      quote: dto.quote === undefined ? before.quote : dto.quote,
      awardLabel: dto.awardLabel === undefined ? before.awardLabel : dto.awardLabel,
      isPlaceholder: dto.isPlaceholder ?? before.isPlaceholder,
      isPublished: dto.isPublished ?? before.isPublished,
    });
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.pressItem.update({
      where: { id },
      data: definedOnly(dto),
    });
      await writeAudit(tx, {
      actorId, action: 'pressitem.update', entityType: 'PressItem',
      entityId: id, before, after: item,
    });
      return item;
    });
  }

  async deletePressItem(id: string, actorId: string) {
    const before = await this.prisma.pressItem.findFirst({ where: { id } });
    if (!before) throw AppError.notFound('Press item');
    await this.prisma.$transaction(async (tx) => {
      await tx.pressItem.delete({ where: { id } });
      const item = before;
      await writeAudit(tx, {
      actorId, action: 'pressitem.delete', entityType: 'PressItem',
      entityId: id, before, after: item,
    });
    });
    return { deleted: true, id };
  }

  private validatePressItem(item: {
    outletName: string | null;
    quote: string | null;
    awardLabel: string | null;
    isPlaceholder: boolean;
    isPublished: boolean;
  }) {
    if (item.isPublished && item.isPlaceholder) {
      throw bad(
        'A placeholder press item cannot be published. Add the verified outlet and quote/award, set isPlaceholder=false, then publish.',
      );
    }
    if (!item.isPlaceholder && !item.outletName?.trim()) {
      throw bad('outletName is required for a verified (non-placeholder) press item.');
    }
    if (!item.isPlaceholder && !item.quote?.trim() && !item.awardLabel?.trim()) {
      throw bad('A verified press item needs a quote or an awardLabel.');
    }
  }
}
