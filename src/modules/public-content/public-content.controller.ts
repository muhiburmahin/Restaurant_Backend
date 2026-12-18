import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import {
  ApiCreatedTypedEnvelopeResponse,
  ApiErrorEnvelopeResponses,
  ApiFileDownloadResponse,
  ApiOkTypedEnvelopeResponse,
} from '../../common/decorators/api-envelope.decorator';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { InvalidatePublicCache, PublicCache } from '../../common/cache/public-cache.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { PublicContentService } from './public-content.service';
import {
  ContactMessageResponseDto,
  NewsletterConfirmResponseDto,
  NewsletterSubscribeResponseDto,
  NewsletterUnsubscribeResponseDto,
  PublicContentPageResponseDto,
  PublicFaqResponseDto,
  PublicGalleryResponseDto,
  PublicPressResponseDto,
  PublicStoryResponseDto,
} from './public-content-response.dto';
import {
  AdminContactMessageDto,
  AdminContactMessageListResponseDto,
  AdminContentBlockDto,
  AdminContentBlockListResponseDto,
  AdminFaqDto,
  AdminFaqListResponseDto,
  AdminGalleryItemDto,
  AdminGalleryItemListResponseDto,
  AdminNewsletterListResponseDto,
  AdminPressItemDto,
  AdminPressItemListResponseDto,
  AdminSupplierDto,
  AdminSupplierListResponseDto,
  AdminTeamMemberDto,
  AdminTeamMemberListResponseDto,
  AdminTimelineItemDto,
  AdminTimelineItemListResponseDto,
  ContentDeletedResponseDto,
} from './public-content-admin-response.dto';
import {
  ContactDto,
  ContactMessageQueryDto,
  ContentBlocksListQueryDto,
  CreateContentBlockDto,
  CreateFaqDto,
  CreateGalleryItemDto,
  CreatePressItemDto,
  CreateSupplierDto,
  CreateTeamMemberDto,
  CreateTimelineItemDto,
  FaqQueryDto,
  GalleryQueryDto,
  NewsletterDto,
  NewsletterQueryDto,
  NewsletterTokenDto,
  UpdateContactMessageDto,
  UpdateContentBlockDto,
  UpdateFaqDto,
  UpdateGalleryItemDto,
  UpdatePressItemDto,
  UpdateSupplierDto,
  UpdateTeamMemberDto,
  UpdateTimelineItemDto,
} from './dto';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  contactMessageQuerySchema,
  contactSchema,
  contentBlocksListQuerySchema,
  createContentBlockSchema,
  createFaqSchema,
  createGalleryItemSchema,
  createPressItemSchema,
  createSupplierSchema,
  createTeamMemberSchema,
  createTimelineItemSchema,
  faqQuerySchema,
  galleryQuerySchema,
  newsletterQuerySchema,
  newsletterSchema,
  newsletterTokenQuerySchema,
  newsletterTokenSchema,
  plainListQuerySchema,
  updateContactMessageSchema,
  updateContentBlockSchema,
  updateFaqSchema,
  updateGalleryItemSchema,
  updatePressItemSchema,
  updateSupplierSchema,
  updateTeamMemberSchema,
  updateTimelineItemSchema,
} from './public-content.validation';

@ApiTags('public-content')
@ApiErrorEnvelopeResponses()
@Controller('public')
export class PublicContentController {
  constructor(private readonly service: PublicContentService) {}

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicContentPageResponseDto)
  @Get('content/:key')
  @ApiOperation({
    summary:
      'Published CMS blocks for a page key (HOME, STORY, VISIT, LOYALTY, PRESS, PRIVACY, TERMS, FOOTER, ANNOUNCEMENT)',
  })
  @PublicCache({ namespace: 'content', maxTtlSeconds: 60 })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema,
  // enum and required still come from the DTO/@Param; values mirror
  // the Zod query/param schemas).
  @ApiParam({ name: 'key', example: 'HOME' })
  getContent(@Param('key', new ZodValidationPipe(idParamSchema)) key: string) {
    return this.service.getContentByKey(key);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicGalleryResponseDto)
  @Get('gallery')
  @ApiOperation({ summary: 'Published gallery items (paginated, category filter)' })
  @PublicCache({ namespace: 'content', maxTtlSeconds: 60 })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'dining' })
  @ApiQuery({ name: 'category', required: false, example: 'FOOD' })
  getGallery(@Query(new ZodValidationPipe(galleryQuerySchema)) query: GalleryQueryDto) {
    return this.service.getGallery(query);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicFaqResponseDto)
  @Get('faq')
  @ApiOperation({ summary: 'Published FAQs (paginated, category filter, search)' })
  @PublicCache({ namespace: 'content', maxTtlSeconds: 60 })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'parking' })
  getFaq(@Query(new ZodValidationPipe(faqQuerySchema)) query: FaqQueryDto) {
    return this.service.getFaq(query);
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicStoryResponseDto)
  @Get('story')
  @ApiOperation({ summary: 'Story page: content blocks, team, timeline, suppliers' })
  @PublicCache({ namespace: 'content', maxTtlSeconds: 60 })
  getStory() {
    return this.service.getStory();
  }

  @Public()
  @ApiOkTypedEnvelopeResponse(PublicPressResponseDto)
  @Get('press')
  @ApiOperation({
    summary:
      'Press page: verified published coverage only; placeholder-honest when none exists yet',
  })
  @PublicCache({ namespace: 'content', maxTtlSeconds: 60 })
  getPress() {
    return this.service.getPress();
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiCreatedTypedEnvelopeResponse(ContactMessageResponseDto)
  @Post('contact')
  @ApiOperation({ summary: 'Send a contact message (stored + staff notification via outbox)' })
  submitContact(@Body(new ZodValidationPipe(contactSchema)) dto: ContactDto, @Req() req: Request) {
    return this.service.submitContact(dto, { ipAddress: req.ip });
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(NewsletterSubscribeResponseDto)
  @Post('newsletter')
  @ApiOperation({
    summary:
      'Start newsletter double opt-in (confirmation email sent; not subscribed until confirmed)',
  })
  subscribeNewsletter(
    @Body(new ZodValidationPipe(newsletterSchema)) dto: NewsletterDto,
    @Req() req: Request,
  ) {
    return this.service.subscribeNewsletter(dto, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(NewsletterConfirmResponseDto)
  @Post('newsletter/confirm')
  @ApiOperation({ summary: 'Confirm newsletter subscription from the emailed token' })
  confirmNewsletter(
    @Body(new ZodValidationPipe(newsletterTokenSchema)) dto: NewsletterTokenDto,
    @Req() req: Request,
  ) {
    return this.service.confirmNewsletter(dto.token, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOkTypedEnvelopeResponse(NewsletterConfirmResponseDto)
  @Get('newsletter/confirm')
  @ApiOperation({ summary: 'Confirm newsletter subscription from the emailed link' })
  @ApiQuery({ name: 'token', required: true, example: 'example-token-1234567890' })
  confirmNewsletterLink(
    @Query('token', new ZodValidationPipe(newsletterTokenQuerySchema)) token: string,
    @Req() req: Request,
  ) {
    return this.service.confirmNewsletter(token ?? '', {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOkTypedEnvelopeResponse(NewsletterUnsubscribeResponseDto)
  @Post('newsletter/unsubscribe')
  @ApiOperation({ summary: 'Unsubscribe from the newsletter via signed token' })
  unsubscribeNewsletter(
    @Body(new ZodValidationPipe(newsletterTokenSchema)) dto: NewsletterTokenDto,
    @Req() req: Request,
  ) {
    return this.service.unsubscribeNewsletter(dto.token, { ipAddress: req.ip });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOkTypedEnvelopeResponse(NewsletterUnsubscribeResponseDto)
  @Get('newsletter/unsubscribe')
  @ApiOperation({ summary: 'Unsubscribe from the newsletter via the emailed link' })
  @ApiQuery({ name: 'token', required: true, example: 'example-token-1234567890' })
  unsubscribeNewsletterLink(
    @Query('token', new ZodValidationPipe(newsletterTokenQuerySchema)) token: string,
    @Req() req: Request,
  ) {
    return this.service.unsubscribeNewsletter(token ?? '', { ipAddress: req.ip });
  }
}

/**
 * Admin content management. Reads need content.read, writes
 * content.manage (per the phase brief; gallery.manage/faq.manage also
 * exist in the catalogue if the coordinator prefers finer splits).
 */
@ApiTags('admin-content')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@InvalidatePublicCache('content')
@Controller('admin/content')
export class AdminContentController {
  constructor(private readonly service: PublicContentService) {}

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(AdminContentBlockListResponseDto)
  @Get('content-blocks')
  @ApiOperation({ summary: 'List content blocks (admin, includes unpublished)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'welcome' })
  @ApiQuery({ name: 'pageKey', required: false, example: 'HOME' })
  listContentBlocks(
    @Query(new ZodValidationPipe(contentBlocksListQuerySchema)) query: ContentBlocksListQueryDto,
  ) {
    return this.service.listContentBlocks(query);
  }

  @RequirePermissions('content.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminContentBlockDto)
  @Post('content-blocks')
  @ApiOperation({ summary: 'Create content block' })
  createContentBlock(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createContentBlockSchema)) dto: CreateContentBlockDto,
  ) {
    return this.service.createContentBlock(dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(AdminContentBlockDto)
  @Patch('content-blocks/:id')
  @ApiOperation({ summary: 'Update content block' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateContentBlock(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateContentBlockSchema)) dto: UpdateContentBlockDto,
  ) {
    return this.service.updateContentBlock(id, dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(ContentDeletedResponseDto)
  @Delete('content-blocks/:id')
  @ApiOperation({ summary: 'Delete content block' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteContentBlock(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteContentBlock(id, user.id);
  }

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(AdminGalleryItemListResponseDto)
  @Get('gallery')
  @ApiOperation({ summary: 'List gallery items (admin, includes unpublished)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'dining' })
  @ApiQuery({ name: 'category', required: false, example: 'FOOD' })
  listGalleryItems(@Query(new ZodValidationPipe(galleryQuerySchema)) query: GalleryQueryDto) {
    return this.service.listGalleryItems(query);
  }

  @RequirePermissions('content.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminGalleryItemDto)
  @Post('gallery')
  @ApiOperation({ summary: 'Create gallery item' })
  createGalleryItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createGalleryItemSchema)) dto: CreateGalleryItemDto,
  ) {
    return this.service.createGalleryItem(dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(AdminGalleryItemDto)
  @Patch('gallery/:id')
  @ApiOperation({ summary: 'Update gallery item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateGalleryItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateGalleryItemSchema)) dto: UpdateGalleryItemDto,
  ) {
    return this.service.updateGalleryItem(id, dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(ContentDeletedResponseDto)
  @Delete('gallery/:id')
  @ApiOperation({ summary: 'Delete gallery item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteGalleryItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteGalleryItem(id, user.id);
  }

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(AdminFaqListResponseDto)
  @Get('faq')
  @ApiOperation({ summary: 'List faqs (admin, includes unpublished)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'parking' })
  listFaqs(@Query(new ZodValidationPipe(faqQuerySchema)) query: FaqQueryDto) {
    return this.service.listFaqs(query);
  }

  @RequirePermissions('content.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminFaqDto)
  @Post('faq')
  @ApiOperation({ summary: 'Create faq' })
  createFaq(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createFaqSchema)) dto: CreateFaqDto,
  ) {
    return this.service.createFaq(dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(AdminFaqDto)
  @Patch('faq/:id')
  @ApiOperation({ summary: 'Update faq' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateFaq(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateFaqSchema)) dto: UpdateFaqDto,
  ) {
    return this.service.updateFaq(id, dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(ContentDeletedResponseDto)
  @Delete('faq/:id')
  @ApiOperation({ summary: 'Delete faq' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteFaq(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteFaq(id, user.id);
  }

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(AdminTeamMemberListResponseDto)
  @Get('team')
  @ApiOperation({ summary: 'List team members (admin, includes unpublished)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  listTeamMembers(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listTeamMembers(query);
  }

  @RequirePermissions('content.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminTeamMemberDto)
  @Post('team')
  @ApiOperation({ summary: 'Create team member' })
  createTeamMember(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createTeamMemberSchema)) dto: CreateTeamMemberDto,
  ) {
    return this.service.createTeamMember(dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(AdminTeamMemberDto)
  @Patch('team/:id')
  @ApiOperation({ summary: 'Update team member' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateTeamMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateTeamMemberSchema)) dto: UpdateTeamMemberDto,
  ) {
    return this.service.updateTeamMember(id, dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(ContentDeletedResponseDto)
  @Delete('team/:id')
  @ApiOperation({ summary: 'Delete team member' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteTeamMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteTeamMember(id, user.id);
  }

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(AdminTimelineItemListResponseDto)
  @Get('timeline')
  @ApiOperation({ summary: 'List timeline items (admin, includes unpublished)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'opened' })
  listTimelineItems(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listTimelineItems(query);
  }

  @RequirePermissions('content.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminTimelineItemDto)
  @Post('timeline')
  @ApiOperation({ summary: 'Create timeline item' })
  createTimelineItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createTimelineItemSchema)) dto: CreateTimelineItemDto,
  ) {
    return this.service.createTimelineItem(dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(AdminTimelineItemDto)
  @Patch('timeline/:id')
  @ApiOperation({ summary: 'Update timeline item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateTimelineItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateTimelineItemSchema)) dto: UpdateTimelineItemDto,
  ) {
    return this.service.updateTimelineItem(id, dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(ContentDeletedResponseDto)
  @Delete('timeline/:id')
  @ApiOperation({ summary: 'Delete timeline item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteTimelineItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteTimelineItem(id, user.id);
  }

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(AdminSupplierListResponseDto)
  @Get('suppliers')
  @ApiOperation({ summary: 'List suppliers (admin, includes unpublished)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'fresh' })
  listSuppliers(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listSuppliers(query);
  }

  @RequirePermissions('content.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminSupplierDto)
  @Post('suppliers')
  @ApiOperation({ summary: 'Create supplier' })
  createSupplier(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createSupplierSchema)) dto: CreateSupplierDto,
  ) {
    return this.service.createSupplier(dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(AdminSupplierDto)
  @Patch('suppliers/:id')
  @ApiOperation({ summary: 'Update supplier' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateSupplier(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateSupplierSchema)) dto: UpdateSupplierDto,
  ) {
    return this.service.updateSupplier(id, dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(ContentDeletedResponseDto)
  @Delete('suppliers/:id')
  @ApiOperation({ summary: 'Delete supplier' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deleteSupplier(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deleteSupplier(id, user.id);
  }

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(AdminPressItemListResponseDto)
  @Get('press')
  @ApiOperation({ summary: 'List press items (admin, includes unpublished)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'award' })
  listPressItems(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.listPressItems(query);
  }

  @RequirePermissions('content.manage')
  @ApiCreatedTypedEnvelopeResponse(AdminPressItemDto)
  @Post('press')
  @ApiOperation({ summary: 'Create press item' })
  createPressItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createPressItemSchema)) dto: CreatePressItemDto,
  ) {
    return this.service.createPressItem(dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(AdminPressItemDto)
  @Patch('press/:id')
  @ApiOperation({ summary: 'Update press item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updatePressItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updatePressItemSchema)) dto: UpdatePressItemDto,
  ) {
    return this.service.updatePressItem(id, dto, user.id);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(ContentDeletedResponseDto)
  @Delete('press/:id')
  @ApiOperation({ summary: 'Delete press item' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  deletePressItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.deletePressItem(id, user.id);
  }

  @RequirePermissions('newsletter.read')
  @ApiOkTypedEnvelopeResponse(AdminNewsletterListResponseDto)
  @Get('newsletter')
  @ApiOperation({ summary: 'Newsletter subscribers (pending/confirmed/unsubscribed)' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava@example.com' })
  @ApiQuery({ name: 'status', required: false, example: 'confirmed' })
  listNewsletter(@Query(new ZodValidationPipe(newsletterQuerySchema)) query: NewsletterQueryDto) {
    return this.service.adminNewsletterList(query);
  }

  @RequirePermissions('newsletter.export')
  @ApiFileDownloadResponse()
  @Get('newsletter/export')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Export confirmed newsletter subscribers as CSV (audited)' })
  async exportNewsletter(@CurrentUser() user: AuthenticatedUser): Promise<StreamableFile> {
    const csv = await this.service.adminNewsletterExport(user.id);
    return new StreamableFile(Buffer.from(csv, 'utf8'), {
      type: 'text/csv',
      disposition: 'attachment; filename="newsletter-subscribers.csv"',
    });
  }

  @RequirePermissions('enquiries.read')
  @ApiOkTypedEnvelopeResponse(AdminContactMessageListResponseDto)
  @Get('contact-messages')
  @ApiOperation({ summary: 'Contact-form inbox' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'search', required: false, example: 'ava' })
  @ApiQuery({ name: 'status', required: false, example: 'NEW' })
  @ApiQuery({ name: 'topic', required: false, example: 'RESERVATION_HELP' })
  listContactMessages(
    @Query(new ZodValidationPipe(contactMessageQuerySchema)) query: ContactMessageQueryDto,
  ) {
    return this.service.adminContactList(query);
  }

  @RequirePermissions('enquiries.read')
  @ApiOkTypedEnvelopeResponse(AdminContactMessageDto)
  @Get('contact-messages/:id')
  @ApiOperation({ summary: 'Contact-form message detail' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  getContactMessage(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.adminContactDetail(id);
  }

  @RequirePermissions('enquiries.update')
  @ApiOkTypedEnvelopeResponse(AdminContactMessageDto)
  @Patch('contact-messages/:id')
  @ApiOperation({ summary: 'Update a contact-form message status' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  updateContactMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateContactMessageSchema)) dto: UpdateContactMessageDto,
  ) {
    return this.service.adminContactUpdate(id, dto.status, user.id);
  }
}
