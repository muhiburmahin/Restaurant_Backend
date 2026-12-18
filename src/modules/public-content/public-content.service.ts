/**
 * Public-content service — website content guests can read (pages, gallery,
 * FAQ, story, press) plus contact messages and newsletter signup.
 */
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import type { ListQueryDto } from '../../common/dto/list-query.dto';
import { PrismaService } from '../../database/prisma.service';
import type { ContactDto, ContactMessageQueryDto, NewsletterQueryDto, ContentBlocksListQueryDto, CreateContentBlockDto, CreateFaqDto, CreateGalleryItemDto, CreatePressItemDto, CreateSupplierDto, CreateTeamMemberDto, CreateTimelineItemDto, FaqQueryDto, GalleryQueryDto, NewsletterDto, UpdateContentBlockDto, UpdateFaqDto, UpdateGalleryItemDto, UpdatePressItemDto, UpdateSupplierDto, UpdateTeamMemberDto, UpdateTimelineItemDto } from './dto';
import { PublicContentQueries } from './public-content-queries';
import { PublicContentInbox } from './public-content-inbox';
import { PublicContentAdminCatalogue } from './public-content-admin';

export {
  CONTENT_DATA_MAX_BYTES,
  PUBLIC_CONTENT_CAP,
  assertSafeContentUrl,
  makeNewsletterToken,
  validateContentDto,
  verifyNewsletterToken,
} from './public-content-helpers';

/**
 * PublicContentService — facade over the round-11 split collaborators:
 * - PublicContentQueries: guest page/gallery/FAQ/story/press reads.
 * - PublicContentInbox: contact form + newsletter lifecycle/admin.
 * - PublicContentAdminCatalogue: admin CMS CRUD.
 * - public-content-helpers.ts: URL/data validation, newsletter tokens.
 *
 * Public API is identical to the pre-split service;
 * collaborators are composed here (not Nest providers) sharing the
 * same Prisma instance.
 */
@Injectable()
export class PublicContentService {
  private readonly queries: PublicContentQueries;
  private readonly inbox: PublicContentInbox;
  private readonly admin: PublicContentAdminCatalogue;

  constructor(
    private readonly prisma: PrismaService,
    // Round 35B: forwarded to the inbox for newsletter token signing
    // (ConfigModule is global, so Nest always injects it; @Optional
    // only keeps direct unit-test construction working, and the
    // newsletter paths fail closed without it).
    @Optional() config?: ConfigService<Env, true>,
  ) {
    this.queries = new PublicContentQueries(prisma);
    this.inbox = new PublicContentInbox(prisma, config);
    this.admin = new PublicContentAdminCatalogue(prisma);
  }

  // Delegates: public API unchanged; implementation lives in the
  // queries / inbox / admin collaborators wired above.

  async getContentByKey(key: string) {
    return this.queries.getContentByKey(key);
  }

  async getGallery(query: GalleryQueryDto) {
    return this.queries.getGallery(query);
  }

  async getFaq(query: FaqQueryDto) {
    return this.queries.getFaq(query);
  }

  async getStory() {
    return this.queries.getStory();
  }

  async getPress() {
    return this.queries.getPress();
  }

  async submitContact(dto: ContactDto, meta: { ipAddress?: string }) {
    return this.inbox.submitContact(dto, meta);
  }

  async subscribeNewsletter(
    dto: NewsletterDto,
    meta: { ipAddress?: string; userAgent?: string },
  ) {
    return this.inbox.subscribeNewsletter(dto, meta);
  }

  async confirmNewsletter(token: string, meta: { ipAddress?: string; userAgent?: string }) {
    return this.inbox.confirmNewsletter(token, meta);
  }

  async unsubscribeNewsletter(token: string, meta: { ipAddress?: string }) {
    return this.inbox.unsubscribeNewsletter(token, meta);
  }

  async adminNewsletterList(query: NewsletterQueryDto) {
    return this.inbox.adminNewsletterList(query);
  }

  async adminNewsletterExport(actorId: string): Promise<string> {
    return this.inbox.adminNewsletterExport(actorId);
  }

  async adminContactList(query: ContactMessageQueryDto) {
    return this.inbox.adminContactList(query);
  }

  async adminContactDetail(id: string) {
    return this.inbox.adminContactDetail(id);
  }

  async adminContactUpdate(id: string, statusRaw: string, actorId: string) {
    return this.inbox.adminContactUpdate(id, statusRaw, actorId);
  }

  async listContentBlocks(query: ContentBlocksListQueryDto) {
    return this.admin.listContentBlocks(query);
  }

  async createContentBlock(dto: CreateContentBlockDto, actorId: string) {
    return this.admin.createContentBlock(dto, actorId);
  }

  async updateContentBlock(id: string, dto: UpdateContentBlockDto, actorId: string) {
    return this.admin.updateContentBlock(id, dto, actorId);
  }

  async deleteContentBlock(id: string, actorId: string) {
    return this.admin.deleteContentBlock(id, actorId);
  }

  async listGalleryItems(query: GalleryQueryDto) {
    return this.admin.listGalleryItems(query);
  }

  async createGalleryItem(dto: CreateGalleryItemDto, actorId: string) {
    return this.admin.createGalleryItem(dto, actorId);
  }

  async updateGalleryItem(id: string, dto: UpdateGalleryItemDto, actorId: string) {
    return this.admin.updateGalleryItem(id, dto, actorId);
  }

  async deleteGalleryItem(id: string, actorId: string) {
    return this.admin.deleteGalleryItem(id, actorId);
  }

  async listFaqs(query: FaqQueryDto) {
    return this.admin.listFaqs(query);
  }

  async createFaq(dto: CreateFaqDto, actorId: string) {
    return this.admin.createFaq(dto, actorId);
  }

  async updateFaq(id: string, dto: UpdateFaqDto, actorId: string) {
    return this.admin.updateFaq(id, dto, actorId);
  }

  async deleteFaq(id: string, actorId: string) {
    return this.admin.deleteFaq(id, actorId);
  }

  async listTeamMembers(query: ListQueryDto) {
    return this.admin.listTeamMembers(query);
  }

  async createTeamMember(dto: CreateTeamMemberDto, actorId: string) {
    return this.admin.createTeamMember(dto, actorId);
  }

  async updateTeamMember(id: string, dto: UpdateTeamMemberDto, actorId: string) {
    return this.admin.updateTeamMember(id, dto, actorId);
  }

  async deleteTeamMember(id: string, actorId: string) {
    return this.admin.deleteTeamMember(id, actorId);
  }

  async listTimelineItems(query: ListQueryDto) {
    return this.admin.listTimelineItems(query);
  }

  async createTimelineItem(dto: CreateTimelineItemDto, actorId: string) {
    return this.admin.createTimelineItem(dto, actorId);
  }

  async updateTimelineItem(id: string, dto: UpdateTimelineItemDto, actorId: string) {
    return this.admin.updateTimelineItem(id, dto, actorId);
  }

  async deleteTimelineItem(id: string, actorId: string) {
    return this.admin.deleteTimelineItem(id, actorId);
  }

  async listSuppliers(query: ListQueryDto) {
    return this.admin.listSuppliers(query);
  }

  async createSupplier(dto: CreateSupplierDto, actorId: string) {
    return this.admin.createSupplier(dto, actorId);
  }

  async updateSupplier(id: string, dto: UpdateSupplierDto, actorId: string) {
    return this.admin.updateSupplier(id, dto, actorId);
  }

  async deleteSupplier(id: string, actorId: string) {
    return this.admin.deleteSupplier(id, actorId);
  }

  async listPressItems(query: ListQueryDto) {
    return this.admin.listPressItems(query);
  }

  async createPressItem(dto: CreatePressItemDto, actorId: string) {
    return this.admin.createPressItem(dto, actorId);
  }

  async updatePressItem(id: string, dto: UpdatePressItemDto, actorId: string) {
    return this.admin.updatePressItem(id, dto, actorId);
  }

  async deletePressItem(id: string, actorId: string) {
    return this.admin.deletePressItem(id, actorId);
  }
}
