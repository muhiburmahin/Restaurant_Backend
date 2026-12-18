/** Public (guest) content reads: page blocks, gallery, FAQ, story,
 * press (round-11 split from PublicContentService). */
import { ContentPageKey, Prisma } from '@prisma/client';
import { paginate } from '../../common/dto/pagination.dto';
import { parseSort } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import type { FaqQueryDto, GalleryQueryDto } from './dto';
import { bad, PAGE_KEYS, PUBLIC_CONTENT_CAP } from './public-content-helpers';

export class PublicContentQueries {
  constructor(private readonly prisma: PrismaService) {}

  // ----------------------------------------------------------------- public
  async getContentByKey(key: string) {
    const pageKey = key.trim().toUpperCase() as ContentPageKey;
    if (!PAGE_KEYS.includes(pageKey)) {
      throw bad(
        `content key "${key}" is not valid. Allowed keys: ${PAGE_KEYS.join(', ')}.`,
      );
    }
    const blocks = await this.prisma.contentBlock.findMany({
      where: { pageKey, isPublished: true, deletedAt: null },
      orderBy: { sortOrder: 'asc' },
      take: PUBLIC_CONTENT_CAP,
    });
    return { pageKey, blocks };
  }

  async getGallery(query: GalleryQueryDto) {
    const where: Prisma.GalleryItemWhereInput = {
      isPublished: true,
      deletedAt: null,
      ...(query.category ? { category: query.category } : {}),
      ...(query.search
        ? {
            OR: [
              { caption: { contains: query.search, mode: 'insensitive' as const } },
              { imageAlt: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    // Category counts are independent of the page query: run all three
    // in parallel instead of serialising the groupBy after them.
    const [items, total, grouped] = await Promise.all([
      this.prisma.galleryItem.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'category', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.galleryItem.count({ where }),
      this.prisma.galleryItem.groupBy({
        by: ['category'],
        where: { isPublished: true, deletedAt: null },
        _count: { _all: true },
      }),
    ]);
    return {
      ...paginate(items, total, query.page, query.limit),
      categoryCounts: Object.fromEntries(grouped.map((g) => [g.category, g._count._all])),
    };
  }

  async getFaq(query: FaqQueryDto) {
    const where: Prisma.FaqWhereInput = {
      isPublished: true,
      deletedAt: null,
      ...(query.category ? { category: query.category } : {}),
      ...(query.search
        ? {
            OR: [
              { question: { contains: query.search, mode: 'insensitive' as const } },
              { answer: { contains: query.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    // Category counts are independent of the page query: run all three
    // in parallel instead of serialising the groupBy after them.
    const [items, total, grouped] = await Promise.all([
      this.prisma.faq.findMany({
        where,
        orderBy: parseSort(query.sort, ['sortOrder', 'category', 'createdAt'], { sortOrder: 'asc' }),
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.faq.count({ where }),
      this.prisma.faq.groupBy({
        by: ['category'],
        where: { isPublished: true, deletedAt: null },
        _count: { _all: true },
      }),
    ]);
    return {
      ...paginate(items, total, query.page, query.limit),
      categoryCounts: Object.fromEntries(grouped.map((g) => [g.category, g._count._all])),
    };
  }

  async getStory() {
    const [blocks, team, timeline, suppliers] = await Promise.all([
      this.prisma.contentBlock.findMany({
        where: { pageKey: 'STORY', isPublished: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        take: PUBLIC_CONTENT_CAP,
      }),
      this.prisma.teamMember.findMany({
        where: { isPublished: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        take: PUBLIC_CONTENT_CAP,
      }),
      this.prisma.timelineItem.findMany({
        where: { isPublished: true },
        orderBy: { sortOrder: 'asc' },
        take: PUBLIC_CONTENT_CAP,
      }),
      this.prisma.supplier.findMany({
        where: { isPublished: true },
        orderBy: { sortOrder: 'asc' },
        take: PUBLIC_CONTENT_CAP,
      }),
    ]);
    return { blocks, team, timeline, suppliers };
  }

  /**
   * Press is placeholder-honest: only published, non-placeholder items
   * are returned as coverage. Until the owner supplies verified
   * quotes/awards the payload says so instead of inventing any.
   */
  async getPress() {
    const [items, blocks] = await Promise.all([
      this.prisma.pressItem.findMany({
        where: { isPublished: true, isPlaceholder: false },
        orderBy: { sortOrder: 'asc' },
        take: PUBLIC_CONTENT_CAP,
      }),
      this.prisma.contentBlock.findMany({
        where: { pageKey: 'PRESS', isPublished: true, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        take: PUBLIC_CONTENT_CAP,
      }),
    ]);
    return {
      items,
      blocks,
      isPlaceholder: items.length === 0,
      message:
        items.length === 0
          ? 'Press coverage has not been published yet.'
          : null,
    };
  }
}
