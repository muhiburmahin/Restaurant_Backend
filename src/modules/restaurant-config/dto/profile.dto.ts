import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

// ----------------------------------------------------------------- profile
export class UpsertProfileDto {
  @ApiProperty({ example: 'The Corner Bistro' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ example: 'Wood-fired, seasonal, neighbourhood-first.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  tagline?: string | null;

  @ApiPropertyOptional({ example: 'Seasonal wood-fired cooking in the heart of the neighbourhood.' })
  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'description must be at most 5,000 characters' })
  description?: string | null;

  @ApiPropertyOptional({ example: 'Modern American, wood-fired' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cuisine?: string | null;

  @ApiPropertyOptional({ example: '$$$' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  priceRange?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/logo.png', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'logoUrl must be at most 1,000 characters' })
  logoUrl?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com/images/hero.jpg', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'heroImageUrl must be at most 1,000 characters' })
  heroImageUrl?: string | null;

  @ApiPropertyOptional({ example: 'alex@example.com', format: 'email' })
  @IsOptional()
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ example: '+12125550123' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com', format: 'uri-reference' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  websiteUrl?: string | null;

  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3-letter ISO code (for example "USD")' })
  currency?: string;

  @ApiPropertyOptional({ example: 'en-US' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  locale?: string;

  @ApiPropertyOptional({ example: 'America/New_York' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  timezone?: string;

  @ApiPropertyOptional({ example: { instagram: 'https://example.com/instagram' }, type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject({ message: 'socialLinks must be an object' })
  socialLinks?: Record<string, unknown> | null;

  @ApiPropertyOptional({ example: { title: 'Ember & Oak — Wood-fired dining', description: 'Seasonal wood-fired cooking, nightly from 5pm.' }, type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject({ message: 'seo must be an object' })
  seo?: Record<string, unknown> | null;
}
