import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Allow, IsBoolean, IsEmail, IsEnum, IsInt, IsOptional, IsString, Matches, MaxLength, Min, MinLength, Max } from 'class-validator';
import { ContactTopic, ContentPageKey, GalleryCategory } from '@prisma/client';
import { ListQueryDto } from '../../common/dto/list-query.dto';

// ------------------------------------------------------------------- public
export class GalleryQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: GalleryCategory })
  @IsOptional()
  @IsEnum(GalleryCategory, { message: 'category must be FOOD, ROOM, BAR or EVENTS' })
  category?: GalleryCategory;
}

export class FaqQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ example: 'booking' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;
}

export class ContactDto {
  @ApiProperty({ example: 'Alex Morgan' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiProperty({ format: 'email', example: 'alex@example.com' })
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ example: '+12125550123' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional({ enum: ContactTopic, default: ContactTopic.OTHER, example: ContactTopic.PRIVATE_DINING })
  @IsOptional()
  @IsEnum(ContactTopic, {
    message:
      'topic must be RESERVATION_HELP, PRIVATE_DINING, CATERING, LOST_AND_FOUND, FEEDBACK or OTHER',
  })
  topic?: ContactTopic;

  @ApiPropertyOptional({ example: 'Private dining for 14 guests' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @ApiProperty({ example: 'Hello, we would like to book private dining for 14 guests on Saturday evening. Please let us know what menus are available.' })
  @IsString()
  @MinLength(10, { message: 'message must be at least 10 characters' })
  @MaxLength(5000, { message: 'message must be at most 5,000 characters' })
  message!: string;
}

export class NewsletterDto {
  @ApiProperty({ format: 'email', example: 'alex@example.com' })
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ example: 'Alex Morgan' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'footer' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  source?: string;

  @ApiProperty({ example: true, description: 'Explicit marketing consent; must be true' })
  @IsBoolean({ message: 'consent must be true to subscribe' })
  consent!: boolean;
}

export class NewsletterTokenDto {
  @ApiProperty({ example: 'example-token-1234567890', maxLength: 1000, description: 'Signed token from the newsletter email' })
  @IsString()
  @MaxLength(1000, { message: 'token must be at most 1,000 characters' })
  token!: string;
}

export class ContactMessageQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) topic?: string;
}

export class UpdateContactMessageDto {
  @ApiProperty({ example: 'REPLIED', maxLength: 40 })
  @IsString() @MaxLength(40) status!: string;
}

export class NewsletterQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ description: 'pending | confirmed | unsubscribed' })
  @IsOptional() @IsString() @MaxLength(64) status?: string;
}

// ------------------------------------------------------------ content blocks
export class CreateContentBlockDto {
  @ApiProperty({ example: 'HOME', enum: ContentPageKey })
  @IsEnum(ContentPageKey, {
    message: 'pageKey must be HOME, STORY, VISIT, LOYALTY, PRESS, PRIVACY, TERMS, FOOTER or ANNOUNCEMENT',
  })
  pageKey!: ContentPageKey;

  @ApiProperty({ example: 'hero' })
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'blockKey must use lowercase letters, numbers and single hyphens',
  })
  @MaxLength(80)
  blockKey!: string;

  @ApiPropertyOptional({ example: 'Dinner, nightly from 5pm' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string | null;

  @ApiPropertyOptional({ example: 'Seasonal cooking over oak fire, in the heart of the neighbourhood.' })
  @IsOptional()
  @IsString()
  @MaxLength(20000, { message: 'body must be at most 20,000 characters' })
  body?: string | null;

  @ApiPropertyOptional({ example: { heading: 'Dinner, nightly from 5pm', ctaLabel: 'Book a table' }, description: 'Structured JSON payload for the block' })
  @IsOptional()
  @Allow()
  data?: unknown;

  @ApiPropertyOptional({ example: 'https://example.com/images/hero.jpg', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'imageUrl must be at most 1,000 characters' })
  imageUrl?: string | null;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isPlaceholder?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdateContentBlockDto {
  @ApiPropertyOptional({ example: 'HOME', enum: ContentPageKey })
  @IsOptional()
  @IsEnum(ContentPageKey, {
    message: 'pageKey must be HOME, STORY, VISIT, LOYALTY, PRESS, PRIVACY, TERMS, FOOTER or ANNOUNCEMENT',
  })
  pageKey?: ContentPageKey;

  @ApiPropertyOptional({ example: 'hero' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'blockKey must use lowercase letters, numbers and single hyphens',
  })
  @MaxLength(80)
  blockKey?: string;

  @ApiPropertyOptional({ example: 'Dinner, nightly from 5pm' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  title?: string | null;

  @ApiPropertyOptional({ example: 'Seasonal cooking over oak fire, in the heart of the neighbourhood.' })
  @IsOptional()
  @IsString()
  @MaxLength(20000, { message: 'body must be at most 20,000 characters' })
  body?: string | null;

  @ApiPropertyOptional({ example: { heading: 'Dinner, nightly from 5pm', ctaLabel: 'Book a table' } })
  @IsOptional()
  @Allow()
  data?: unknown;

  @ApiPropertyOptional({ example: 'https://example.com/images/hero.jpg', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'imageUrl must be at most 1,000 characters' })
  imageUrl?: string | null;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isPlaceholder?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class ContentBlocksListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: ContentPageKey })
  @IsOptional()
  @IsEnum(ContentPageKey, {
    message: 'pageKey must be HOME, STORY, VISIT, LOYALTY, PRESS, PRIVACY, TERMS, FOOTER or ANNOUNCEMENT',
  })
  pageKey?: ContentPageKey;
}

// ------------------------------------------------------------------ gallery
export class CreateGalleryItemDto {
  @ApiProperty({ example: 'FOOD', enum: GalleryCategory })
  @IsEnum(GalleryCategory, { message: 'category must be FOOD, ROOM, BAR or EVENTS' })
  category!: GalleryCategory;

  @ApiProperty({ example: 'https://example.com/images/gallery-octopus.jpg', format: 'uri-reference', description: 'Image path/URL, e.g. from POST /admin/media/upload' })
  @IsString()
  @MinLength(1, { message: 'imageUrl is required' })
  @MaxLength(1000, { message: 'imageUrl must be at most 1,000 characters' })
  imageUrl!: string;

  @ApiProperty({ example: 'Charred octopus on a ceramic plate' })
  @IsString()
  @MinLength(1, { message: 'imageAlt is required for accessibility' })
  @MaxLength(300)
  imageAlt!: string;

  @ApiPropertyOptional({ example: 'Charred octopus with smoked paprika oil.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string | null;

  @ApiPropertyOptional({ example: 'Photo by Jordan Lee' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  credit?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateGalleryItemDto {
  @ApiPropertyOptional({ example: 'FOOD', enum: GalleryCategory })
  @IsOptional()
  @IsEnum(GalleryCategory, { message: 'category must be FOOD, ROOM, BAR or EVENTS' })
  category?: GalleryCategory;

  @ApiPropertyOptional({ example: 'https://example.com/images/gallery-octopus.jpg', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'imageUrl must not be empty' })
  @MaxLength(1000, { message: 'imageUrl must be at most 1,000 characters' })
  imageUrl?: string;

  @ApiPropertyOptional({ example: 'Charred octopus on a ceramic plate' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'imageAlt must not be empty' })
  @MaxLength(300)
  imageAlt?: string;

  @ApiPropertyOptional({ example: 'Charred octopus with smoked paprika oil.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string | null;

  @ApiPropertyOptional({ example: 'Photo by Jordan Lee' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  credit?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

// ---------------------------------------------------------------------- faq
export class CreateFaqDto {
  @ApiProperty({ example: 'booking' })
  @IsString()
  @MinLength(1, { message: 'category is required' })
  @MaxLength(60)
  category!: string;

  @ApiProperty({ example: 'Do you hold tables if we are running late?' })
  @IsString()
  @MinLength(3, { message: 'question is required' })
  @MaxLength(500)
  question!: string;

  @ApiProperty({ example: 'Yes — we hold tables for 15 minutes past the booking time; please call if you are running late.' })
  @IsString()
  @MinLength(3, { message: 'answer is required' })
  @MaxLength(10000, { message: 'answer must be at most 10,000 characters' })
  answer!: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateFaqDto {
  @ApiPropertyOptional({ example: 'Bookings' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'category must not be empty' })
  @MaxLength(60)
  category?: string;

  @ApiPropertyOptional({ example: 'Do you hold tables if we are running late?' })
  @IsOptional()
  @IsString()
  @MinLength(3, { message: 'question must not be empty' })
  @MaxLength(500)
  question?: string;

  @ApiPropertyOptional({ example: 'Yes — we hold tables for 15 minutes past the booking time; please call if you are running late.' })
  @IsOptional()
  @IsString()
  @MinLength(3, { message: 'answer must not be empty' })
  @MaxLength(10000, { message: 'answer must be at most 10,000 characters' })
  answer?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

// --------------------------------------------------------------------- team
export class CreateTeamMemberDto {
  @ApiProperty({ example: 'Maya Chen' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'Head Chef' })
  @IsString()
  @MinLength(1, { message: 'roleTitle is required' })
  @MaxLength(120)
  roleTitle!: string;

  @ApiPropertyOptional({ example: 'Maya leads the kitchen team and writes the seasonal menu.' })
  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'bio must be at most 5,000 characters' })
  bio?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/team-maya.jpg', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'photoUrl must be at most 1,000 characters' })
  photoUrl?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateTeamMemberDto {
  @ApiPropertyOptional({ example: 'Maya Chen' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Head Chef' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'roleTitle must not be empty' })
  @MaxLength(120)
  roleTitle?: string;

  @ApiPropertyOptional({ example: 'Maya leads the kitchen team and writes the seasonal menu.' })
  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'bio must be at most 5,000 characters' })
  bio?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/team-maya.jpg', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'photoUrl must be at most 1,000 characters' })
  photoUrl?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

// ----------------------------------------------------------------- timeline
export class CreateTimelineItemDto {
  @ApiProperty({ example: '2019' })
  @IsString()
  @MinLength(1, { message: 'yearLabel is required' })
  @MaxLength(40)
  yearLabel!: string;

  @ApiProperty({ example: 'We opened our doors' })
  @IsString()
  @MinLength(1, { message: 'title is required' })
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ example: 'Ember & Oak opened on Grove Street with a twelve-seat counter.' })
  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'body must be at most 5,000 characters' })
  body?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateTimelineItemDto {
  @ApiPropertyOptional({ example: '2024' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'yearLabel must not be empty' })
  @MaxLength(40)
  yearLabel?: string;

  @ApiPropertyOptional({ example: 'We opened our doors' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'title must not be empty' })
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ example: 'Ember & Oak opened on Grove Street with a twelve-seat counter.' })
  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'body must be at most 5,000 characters' })
  body?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

// ---------------------------------------------------------------- suppliers
export class CreateSupplierDto {
  @ApiProperty({ example: 'Green Acre Farm' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: 'farm' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  kind?: string | null;

  @ApiPropertyOptional({ example: '42 miles' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  distanceLabel?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional({ example: 'Green Acre Farm' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ example: 'farm' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  kind?: string | null;

  @ApiPropertyOptional({ example: '42 miles' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  distanceLabel?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

// -------------------------------------------------------------------- press
export class CreatePressItemDto {
  @ApiPropertyOptional({ example: 'City Food Journal' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  outletName?: string | null;

  @ApiPropertyOptional({ example: 'A dining room that already feels like a neighbourhood institution.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'quote must be at most 2,000 characters' })
  quote?: string | null;

  @ApiPropertyOptional({ example: 'Best New Restaurant 2026' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  awardLabel?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/press/review', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'url must be at most 1,000 characters' })
  url?: string | null;

  @ApiPropertyOptional({ example: false, default: true, description: 'Placeholder until owner supplies verified coverage' })
  @IsOptional()
  @IsBoolean()
  isPlaceholder?: boolean;

  @ApiPropertyOptional({ example: true, default: false })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdatePressItemDto {
  @ApiPropertyOptional({ example: 'City Food Journal' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  outletName?: string | null;

  @ApiPropertyOptional({ example: 'A dining room that already feels like a neighbourhood institution.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'quote must be at most 2,000 characters' })
  quote?: string | null;

  @ApiPropertyOptional({ example: 'Best New Restaurant 2026' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  awardLabel?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/press/review', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'url must be at most 1,000 characters' })
  url?: string | null;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isPlaceholder?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}
