import { ApiProperty } from '@nestjs/swagger';

/**
 * Public content response DTOs (round 22A) — OpenAPI documentation of
 * PublicContentQueries (GET /public/content/:key, /public/gallery,
 * /public/faq, /public/story, /public/press).
 * Documentation only; nothing here runs at request time.
 *
 * Rows are returned verbatim (full Prisma rows, timestamps included),
 * published and non-deleted only. Enum values mirror
 * prisma/schema.prisma (ContentPageKey, GalleryCategory), spelled out
 * instead of imported, matching auth-response.dto.ts style. Nullable
 * means the key is always present with a null value.
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TIMESTAMP_EXAMPLE = '2026-12-18T00:00:00.000Z';

export const CONTENT_PAGE_KEY_VALUES = [
  'HOME',
  'STORY',
  'VISIT',
  'LOYALTY',
  'PRESS',
  'PRIVACY',
  'TERMS',
  'FOOTER',
  'ANNOUNCEMENT',
] as const;

export const GALLERY_CATEGORY_VALUES = ['FOOD', 'ROOM', 'BAR', 'EVENTS'] as const;

/** Full ContentBlock row (published, non-deleted; sortOrder ascending). */
export class PublicContentBlockDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ enum: CONTENT_PAGE_KEY_VALUES, example: 'HOME' })
  pageKey!: (typeof CONTENT_PAGE_KEY_VALUES)[number];

  @ApiProperty({ example: 'hero' })
  blockKey!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Wood-fired, seasonal' })
  title!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Cooked over oak, served family-style.' })
  body!: string | null;

  @ApiProperty({
    nullable: true,
    oneOf: [
      { type: 'object', additionalProperties: true },
      { type: 'array', items: {} },
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
    ],
    example: { ctaLabel: 'Book a table', ctaHref: '/reservations' },
    description: 'Admin-managed structured payload; shape depends on the block',
  })
  data!: unknown;

  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://images.example.com/hero.jpg' })
  imageUrl!: string | null;

  @ApiProperty({
    example: false,
    description: 'True = owner-supplied placeholder copy (e.g. press/legal), not final content',
  })
  isPlaceholder!: boolean;

  @ApiProperty({ example: true, description: 'Always true here (unpublished blocks are filtered out)' })
  isPublished!: boolean;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description: 'Always null here (soft-deleted blocks are filtered out)',
  })
  deletedAt!: string | null;
}

/** Full GalleryItem row (published, non-deleted). */
export class PublicGalleryItemDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ enum: GALLERY_CATEGORY_VALUES, example: 'FOOD' })
  category!: (typeof GALLERY_CATEGORY_VALUES)[number];

  @ApiProperty({ format: 'uri-reference', example: 'https://images.example.com/dish.jpg' })
  imageUrl!: string;

  @ApiProperty({ example: 'Wood-fired salmon on a plate' })
  imageAlt!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'From the oak fire' })
  caption!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Photo by Jane Doe' })
  credit!: string | null;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ example: true, description: 'Always true here (unpublished items are filtered out)' })
  isPublished!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description: 'Always null here (soft-deleted items are filtered out)',
  })
  deletedAt!: string | null;
}

/** Full Faq row (published, non-deleted). Category is free text. */
export class PublicFaqDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({
    example: 'booking',
    description: 'Free-text category (booking/deposit/allergen/parking/large-party/gift …)',
  })
  category!: string;

  @ApiProperty({ example: 'How far ahead can I book?' })
  question!: string;

  @ApiProperty({ example: 'Reservations open 30 days ahead.' })
  answer!: string;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ example: true, description: 'Always true here (unpublished FAQs are filtered out)' })
  isPublished!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description: 'Always null here (soft-deleted FAQs are filtered out)',
  })
  deletedAt!: string | null;
}

/** Full TeamMember row (published, non-deleted). */
export class PublicTeamMemberDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'Alex Morgan' })
  name!: string;

  @ApiProperty({ example: 'Head Chef' })
  roleTitle!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Twenty years over open fire.' })
  bio!: string | null;

  @ApiProperty({ format: 'uri-reference',
    type: 'string',
    nullable: true,
    example: 'https://images.example.com/chef.jpg',
    description: 'Null = render an initials avatar (no uncredited stock)',
  })
  photoUrl!: string | null;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ example: true, description: 'Always true here (unpublished members are filtered out)' })
  isPublished!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description: 'Always null here (soft-deleted members are filtered out)',
  })
  deletedAt!: string | null;
}

/** Full TimelineItem row (published only; no soft-delete column). */
export class PublicTimelineItemDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: '2019' })
  yearLabel!: string;

  @ApiProperty({ example: 'The oak oven arrives' })
  title!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'Built brick by brick in the dining room.' })
  body!: string | null;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ example: true, description: 'Always true here (unpublished items are filtered out)' })
  isPublished!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Full Supplier row (published only; no soft-delete column). */
export class PublicSupplierDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ example: 'Green Acre Farm' })
  name!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'farm' })
  kind!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: '12 miles away' })
  distanceLabel!: string | null;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ example: true, description: 'Always true here (unpublished suppliers are filtered out)' })
  isPublished!: boolean;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/**
 * Full PressItem row. Only verified coverage is returned
 * (isPublished true, isPlaceholder false); placeholder rows never leak.
 */
export class PublicPressItemDto {
  @ApiProperty({ example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ type: 'string', nullable: true, example: 'City Eats Magazine' })
  outletName!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'A masterclass in wood-fire cooking.' })
  quote!: string | null;

  @ApiProperty({ type: 'string', nullable: true, example: 'Best New Restaurant 2026' })
  awardLabel!: string | null;

  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/review' })
  url!: string | null;

  @ApiProperty({ example: false, description: 'Always false here (placeholders are filtered out)' })
  isPlaceholder!: boolean;

  @ApiProperty({ example: true, description: 'Always true here (unpublished items are filtered out)' })
  isPublished!: boolean;

  @ApiProperty({ type: 'integer', example: 0 })
  sortOrder!: number;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Pagination meta shared by list results (common/dto/pagination.dto.ts). */
export class PageMetaDto {
  @ApiProperty({ type: 'integer', example: 1 })
  page!: number;

  @ApiProperty({ type: 'integer', example: 20 })
  limit!: number;

  @ApiProperty({ type: 'integer', example: 42, description: 'Total matching rows across all pages' })
  total!: number;

  @ApiProperty({ type: 'integer', example: 3, description: '0 when total is 0' })
  totalPages!: number;

  @ApiProperty({ example: true })
  hasNextPage!: boolean;

  @ApiProperty({ example: false })
  hasPreviousPage!: boolean;
}

/** data of GET /public/content/:key. */
export class PublicContentPageResponseDto {
  @ApiProperty({
    enum: CONTENT_PAGE_KEY_VALUES,
    example: 'HOME',
    description: 'Normalised (upper-cased) page key that was requested',
  })
  pageKey!: (typeof CONTENT_PAGE_KEY_VALUES)[number];

  @ApiProperty({ type: [PublicContentBlockDto] })
  blocks!: PublicContentBlockDto[];
}

/** data of GET /public/gallery. */
export class PublicGalleryResponseDto {
  @ApiProperty({ type: [PublicGalleryItemDto] })
  items!: PublicGalleryItemDto[];

  @ApiProperty({ type: PageMetaDto })
  meta!: PageMetaDto;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { FOOD: 12, ROOM: 6 },
    description:
      'Published item count per category across the whole gallery ' +
      '(unfiltered); categories with no items are absent, not zero',
  })
  categoryCounts!: Record<string, number>;
}

/** data of GET /public/faq. */
export class PublicFaqResponseDto {
  @ApiProperty({ type: [PublicFaqDto] })
  items!: PublicFaqDto[];

  @ApiProperty({ type: PageMetaDto })
  meta!: PageMetaDto;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { booking: 5, parking: 2 },
    description:
      'Published FAQ count per category across all FAQs (unfiltered); ' +
      'categories with no FAQs are absent, not zero',
  })
  categoryCounts!: Record<string, number>;
}

/** data of GET /public/story. */
export class PublicStoryResponseDto {
  @ApiProperty({
    type: [PublicContentBlockDto],
    description: 'Published STORY page blocks',
  })
  blocks!: PublicContentBlockDto[];

  @ApiProperty({ type: [PublicTeamMemberDto] })
  team!: PublicTeamMemberDto[];

  @ApiProperty({ type: [PublicTimelineItemDto] })
  timeline!: PublicTimelineItemDto[];

  @ApiProperty({ type: [PublicSupplierDto] })
  suppliers!: PublicSupplierDto[];
}

/** data of GET /public/press (placeholder-honest). */
export class PublicPressResponseDto {
  @ApiProperty({
    type: [PublicPressItemDto],
    description: 'Verified published coverage only; empty until the owner supplies real press',
  })
  items!: PublicPressItemDto[];

  @ApiProperty({
    type: [PublicContentBlockDto],
    description: 'Published PRESS page blocks',
  })
  blocks!: PublicContentBlockDto[];

  @ApiProperty({
    example: true,
    description: 'True when no verified coverage exists yet (items is empty)',
  })
  isPlaceholder!: boolean;

  @ApiProperty({
    type: 'string',
    nullable: true,
    example: 'Press coverage has not been published yet.',
    description: 'Explanation when isPlaceholder is true; null once coverage exists',
  })
  message!: string | null;
}

/**
 * Contact + newsletter response DTOs (round 25A) — OpenAPI
 * documentation of PublicContentInbox.submitContact /
 * subscribeNewsletter / confirmNewsletter / unsubscribeNewsletter.
 * Documentation only. Status values mirror prisma/schema.prisma
 * (ContactMessageStatus).
 */

export const CONTACT_MESSAGE_STATUS_VALUES = [
  'NEW', 'READ', 'REPLIED', 'ARCHIVED', 'SPAM',
] as const;

/** data of POST /public/contact (201). */
export class ContactMessageResponseDto {
  @ApiProperty({ example: 'EO-MSG-M3K9X2A1B2C3', description: 'Human reference for the stored message' })
  code!: string;

  @ApiProperty({ enum: CONTACT_MESSAGE_STATUS_VALUES, example: 'NEW', description: 'Inbox status; NEW on submission' })
  status!: (typeof CONTACT_MESSAGE_STATUS_VALUES)[number];

  @ApiProperty({ example: 'Thanks — your message has been received. We will reply by email.' })
  message!: string;
}

/**
 * data of POST /public/newsletter. Double opt-in: a fresh signup is
 * subscribed=false / pendingConfirmation=true until the emailed
 * link is confirmed; an already-confirmed address returns
 * subscribed=true / alreadySubscribed=true and no email is sent.
 */
export class NewsletterSubscribeResponseDto {
  @ApiProperty({ format: 'email', example: 'jordan@example.com', description: 'Normalised (trimmed, lower-cased) address' })
  email!: string;

  @ApiProperty({ example: false, description: 'True only when already confirmed; a fresh signup is not subscribed until confirmed' })
  subscribed!: boolean;

  @ApiProperty({ example: false }) alreadySubscribed!: boolean;

  @ApiProperty({ example: true, description: 'True when a confirmation email was just sent' })
  pendingConfirmation!: boolean;

  @ApiProperty({ example: 'Almost there — please confirm via the email we just sent.' })
  message!: string;
}

/** data of POST /public/newsletter/confirm and GET /public/newsletter/confirm. */
export class NewsletterConfirmResponseDto {
  @ApiProperty({ format: 'email', example: 'jordan@example.com' })
  email!: string;

  @ApiProperty({ enum: [true], example: true, description: 'Always true on success' })
  subscribed!: true;

  @ApiProperty({ example: false, description: 'True when the address was already confirmed before this link was used' })
  alreadySubscribed!: boolean;

  @ApiProperty({ example: 'Subscription confirmed — welcome to the Ember & Oak list.' })
  message!: string;
}

/** data of POST /public/newsletter/unsubscribe and GET /public/newsletter/unsubscribe. */
export class NewsletterUnsubscribeResponseDto {
  @ApiProperty({ format: 'email', example: 'jordan@example.com' })
  email!: string;

  @ApiProperty({ enum: [false], example: false, description: 'Always false on success, including an unknown address' })
  subscribed!: false;

  @ApiProperty({ example: 'You have been unsubscribed.' })
  message!: string;
}
