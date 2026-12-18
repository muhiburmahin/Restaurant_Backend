import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CONTENT_PAGE_KEY_VALUES,
  GALLERY_CATEGORY_VALUES,
  PageMetaDto,
} from './public-content-response.dto';

/**
 * Admin public-content response DTOs (round 24B) — OpenAPI
 * documentation of the exact shapes returned by PublicContentAdmin /
 * PublicContentInbox admin methods. Documentation only; nothing here
 * runs at request time.
 *
 * Admin reads/writes return full Prisma rows: unpublished drafts
 * (isPublished false), placeholder flags, soft-delete markers and
 * timestamps included, unlike the published-only public projection.
 * Nullable means the key is always present with a null value.
 */

export const CONTACT_TOPIC_VALUES = [
  'RESERVATION_HELP',
  'PRIVATE_DINING',
  'CATERING',
  'LOST_AND_FOUND',
  'FEEDBACK',
  'OTHER',
] as const;

export const CONTACT_MESSAGE_STATUS_VALUES = [
  'NEW',
  'READ',
  'REPLIED',
  'ARCHIVED',
  'SPAM',
] as const;

/** Derived newsletter state (pending double opt-in vs confirmed vs unsubscribed). */
export const NEWSLETTER_STATUS_VALUES = ['pending', 'confirmed', 'unsubscribed'] as const;

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';
const TIMESTAMP_EXAMPLE = '2026-12-18T00:00:00.000Z';

/** Full ContentBlock row, draft/placeholder state included. */
export class AdminContentBlockDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: CONTENT_PAGE_KEY_VALUES, example: 'HOME' })
  pageKey!: (typeof CONTENT_PAGE_KEY_VALUES)[number];
  @ApiProperty({ type: 'string', example: 'hero' }) blockKey!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Welcome' }) title!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) body!: string | null;
  @ApiProperty({
    description: 'Free-form JSON value (object, array, string, number, boolean, or null)',
    oneOf: [
      { type: 'object', additionalProperties: true },
      { type: 'array', items: {} },
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
    ],
    nullable: true,
  })
  data!: unknown;
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/image.jpg' })
  imageUrl!: string | null;
  @ApiProperty({ example: false }) isPlaceholder!: boolean;
  @ApiProperty({ example: true }) isPublished!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** data of the admin ContentBlock list endpoint. */
export class AdminContentBlockListResponseDto {
  @ApiProperty({ type: [AdminContentBlockDto] }) items!: AdminContentBlockDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full GalleryItem row, unpublished included. */
export class AdminGalleryItemDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ enum: GALLERY_CATEGORY_VALUES, example: 'FOOD' })
  category!: (typeof GALLERY_CATEGORY_VALUES)[number];
  @ApiProperty({ format: 'uri-reference', type: 'string', example: 'https://example.com/image.jpg' }) imageUrl!: string;
  @ApiProperty({ type: 'string', example: 'Wood-fired salmon' }) imageAlt!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'The dining room' }) caption!:
    string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Photo credit' }) credit!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isPublished!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** data of the admin GalleryItem list endpoint. */
export class AdminGalleryItemListResponseDto {
  @ApiProperty({ type: [AdminGalleryItemDto] }) items!: AdminGalleryItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full Faq row, unpublished included. */
export class AdminFaqDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'booking' }) category!: string;
  @ApiProperty({ type: 'string', example: 'Do you take walk-ins?' }) question!: string;
  @ApiProperty({ type: 'string', example: 'Yes, at the bar.' }) answer!: string;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isPublished!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** data of the admin Faq list endpoint. */
export class AdminFaqListResponseDto {
  @ApiProperty({ type: [AdminFaqDto] }) items!: AdminFaqDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full TeamMember row, unpublished included. */
export class AdminTeamMemberDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', example: 'Head Chef' }) roleTitle!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) bio!: string | null;
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/image.jpg' })
  photoUrl!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isPublished!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  deletedAt!: string | null;
}

/** data of the admin TeamMember list endpoint. */
export class AdminTeamMemberListResponseDto {
  @ApiProperty({ type: [AdminTeamMemberDto] }) items!: AdminTeamMemberDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full TimelineItem row, unpublished included. */
export class AdminTimelineItemDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: '2016' }) yearLabel!: string;
  @ApiProperty({ type: 'string', example: 'Welcome' }) title!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) body!: string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isPublished!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of the admin TimelineItem list endpoint. */
export class AdminTimelineItemListResponseDto {
  @ApiProperty({ type: [AdminTimelineItemDto] }) items!: AdminTimelineItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full Supplier row, unpublished included. */
export class AdminSupplierDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'farm' }) kind!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: '12 miles' }) distanceLabel!:
    string | null;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ example: true }) isPublished!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of the admin Supplier list endpoint. */
export class AdminSupplierListResponseDto {
  @ApiProperty({ type: [AdminSupplierDto] }) items!: AdminSupplierDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full PressItem row, placeholder/unpublished included. */
export class AdminPressItemDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'City Eats' }) outletName!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Example' }) quote!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'Best New Restaurant' }) awardLabel!:
    string | null;
  @ApiProperty({ format: 'uri-reference', type: 'string', nullable: true, example: 'https://example.com/image.jpg' }) url!:
    string | null;
  @ApiProperty({ example: false }) isPlaceholder!: boolean;
  @ApiProperty({ example: true }) isPublished!: boolean;
  @ApiProperty({ type: 'integer', example: 0 }) sortOrder!: number;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** data of the admin PressItem list endpoint. */
export class AdminPressItemListResponseDto {
  @ApiProperty({ type: [AdminPressItemDto] }) items!: AdminPressItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** Full NewsletterSubscriber row plus its derived status. */
export class AdminNewsletterSubscriberDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', type: 'string', example: 'hello@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Ember & Oak' }) name!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  consentAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  unsubscribedAt!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'footer' }) source!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
  @ApiProperty({ enum: NEWSLETTER_STATUS_VALUES, example: 'confirmed' })
  status!: (typeof NEWSLETTER_STATUS_VALUES)[number];
}

/** Subscriber counts by derived status (whole list, unfiltered). */
export class AdminNewsletterCountsDto {
  @ApiProperty({ type: 'integer', example: 42 }) confirmed!: number;
  @ApiProperty({ type: 'integer', example: 42 }) pending!: number;
  @ApiProperty({ type: 'integer', example: 42 }) unsubscribed!: number;
}

/** data of GET /admin/content/newsletter. */
export class AdminNewsletterListResponseDto {
  @ApiProperty({ type: [AdminNewsletterSubscriberDto] }) items!: AdminNewsletterSubscriberDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: AdminNewsletterCountsDto }) counts!: AdminNewsletterCountsDto;
}

/** Full ContactMessage row (admin inbox). */
export class AdminContactMessageDto {
  @ApiProperty({ type: 'string', example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ type: 'string', example: 'EO-MSG-0001' }) code!: string;
  @ApiProperty({ type: 'string', nullable: true, example: ID_EXAMPLE }) userId!: string | null;
  @ApiProperty({ type: 'string', example: 'Ember & Oak' }) name!: string;
  @ApiProperty({ format: 'email', type: 'string', example: 'hello@example.com' }) email!: string;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
  @ApiProperty({ enum: CONTACT_TOPIC_VALUES, example: 'RESERVATION_HELP' })
  topic!: (typeof CONTACT_TOPIC_VALUES)[number];
  @ApiProperty({ type: 'string', nullable: true, example: 'Table for Friday' }) subject!:
    string | null;
  @ApiProperty({ type: 'string', example: 'Hello, a quick question.' }) message!: string;
  @ApiProperty({ enum: CONTACT_MESSAGE_STATUS_VALUES, example: 'NEW' })
  status!: (typeof CONTACT_MESSAGE_STATUS_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, example: TIMESTAMP_EXAMPLE })
  repliedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', example: TIMESTAMP_EXAMPLE })
  updatedAt!: string;
}

/** Message count per status; only statuses with at least one message are present (not zero-filled). */
export class AdminContactStatusCountsDto {
  @ApiPropertyOptional({ type: 'integer', example: 3 }) NEW?: number;
  @ApiPropertyOptional({ type: 'integer', example: 3 }) READ?: number;
  @ApiPropertyOptional({ type: 'integer', example: 3 }) REPLIED?: number;
  @ApiPropertyOptional({ type: 'integer', example: 3 }) ARCHIVED?: number;
  @ApiPropertyOptional({ type: 'integer', example: 3 }) SPAM?: number;
}

/** data of GET /admin/content/contact-messages. */
export class AdminContactMessageListResponseDto {
  @ApiProperty({ type: [AdminContactMessageDto] }) items!: AdminContactMessageDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ type: AdminContactStatusCountsDto }) statusCounts!: AdminContactStatusCountsDto;
}

/** data of the admin content DELETE endpoints (soft or hard delete). */
export class ContentDeletedResponseDto {
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
}
