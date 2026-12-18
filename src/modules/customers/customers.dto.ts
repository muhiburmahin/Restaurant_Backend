/** Customer segments and request DTOs (round-11 split from
 * customers.service.ts; re-exported by the facade). */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsEmail, IsEnum, IsOptional, IsString, MaxLength, ArrayMaxSize } from 'class-validator';
import type { DietaryTagCode } from '@prisma/client';
import { ListQueryDto } from '../../common/dto/list-query.dto';

export const CUSTOMER_SEGMENTS = [
  'all', 'repeat', 'vip', 'new', 'no-show-risk', 'allergy-note',
] as const;
export type CustomerSegment = (typeof CUSTOMER_SEGMENTS)[number];

/** Segment rule (pure, shared by list + summary counts). */
export function segmentFor(profile: {
  visitCount: number;
  lifetimeSpendCents: number;
  noShowCount: number;
  allergenNotes: string | null;
  dietaryTags: string[];
  createdAt: Date;
  loyaltyTier?: string | null;
}): CustomerSegment[] {
  const segments: CustomerSegment[] = ['all'];
  if (profile.visitCount >= 2) segments.push('repeat');
  if (profile.loyaltyTier === 'VIP' || profile.lifetimeSpendCents >= 50000) segments.push('vip');
  if (profile.visitCount <= 1 && Date.now() - profile.createdAt.getTime() < 30 * 24 * 3600 * 1000) {
    segments.push('new');
  }
  if (profile.noShowCount >= 2) segments.push('no-show-risk');
  if (profile.allergenNotes || profile.dietaryTags.length > 0) segments.push('allergy-note');
  return segments;
}

export class CustomerQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) segment?: string;
}
export class CreateCustomerDto {
  @ApiProperty({ example: 'Alex', maxLength: 80 })
  @IsString() @MaxLength(80) firstName!: string;
  @ApiPropertyOptional({ example: 'Morgan', maxLength: 80 })
  @IsOptional() @IsString() @MaxLength(80) lastName?: string;
  @ApiProperty({ example: '+12125550123', maxLength: 30 })
  @IsString() @MaxLength(30) phone!: string;
  @ApiPropertyOptional({ example: 'alex@example.com', format: 'email' })
  @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional({ example: 'Peanut allergy — flag every dish.', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'allergenNotes must be at most 1,000 characters' }) allergenNotes?: string;
  @ApiPropertyOptional({ example: 'Window table', maxLength: 200 })
  @IsOptional() @IsString() @MaxLength(200) seatingPreference?: string;
}
export class UpdateCustomerDto {
  @ApiPropertyOptional({ example: 'Alex', maxLength: 80 })
  @IsOptional() @IsString() @MaxLength(80) firstName?: string;
  @ApiPropertyOptional({ example: 'Morgan', maxLength: 80 })
  @IsOptional() @IsString() @MaxLength(80) lastName?: string;
  @ApiPropertyOptional({ example: '+12125550123', maxLength: 30 })
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional({ example: ['regular', 'wine-club'], type: [String] })
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(50) @MaxLength(80, { each: true }) tags?: string[];
  @ApiPropertyOptional({ example: 'Prefers a quiet corner table; regular since 2024.', maxLength: 4000 })
  @IsOptional() @IsString() @MaxLength(4000, { message: 'adminNotes must be at most 4,000 characters' }) adminNotes?: string;
  @ApiPropertyOptional({ example: 'Peanut allergy — flag every dish.', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'allergenNotes must be at most 1,000 characters' }) allergenNotes?: string;
  @ApiPropertyOptional({ example: 'Window table', maxLength: 200 })
  @IsOptional() @IsString() @MaxLength(200) seatingPreference?: string;
  /** Marketing consent only. Admins may revoke, never grant (see service). */
  @ApiPropertyOptional({ example: false })
  @IsOptional() @IsBoolean() consentSms?: boolean;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() consentEmail?: boolean;
  /** Transactional opt-outs are separate from marketing consent. */
  @ApiPropertyOptional({ example: false })
  @IsOptional() @IsBoolean() transactionalSmsOptOut?: boolean;
  @ApiPropertyOptional({ example: false })
  @IsOptional() @IsBoolean() transactionalEmailOptOut?: boolean;
}
export class AnonymizeDto {
  @ApiProperty({ example: 'Guest exercised their right to erasure.', maxLength: 500 })
  @IsString() @MaxLength(500) reason!: string;
}
export class PreferencesDto {
  @ApiPropertyOptional({ example: ['GLUTEN_FREE'], enum: ['VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'SPICY'], isArray: true })
  @IsOptional() @IsArray()
  @IsEnum(['VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'SPICY'], { each: true }) @ArrayMaxSize(10)
  dietaryTags?: DietaryTagCode[];
  @ApiPropertyOptional({ example: 'Peanut allergy — flag every dish.', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000, { message: 'allergenNotes must be at most 1,000 characters' }) allergenNotes?: string;
  @ApiPropertyOptional({ example: 'Window table', maxLength: 200 })
  @IsOptional() @IsString() @MaxLength(200) seatingPreference?: string;
  @ApiPropertyOptional({ example: '1990-05-14' })
  @IsOptional() @IsString() @MaxLength(64) birthday?: string;
  @ApiPropertyOptional({ example: '2026-12-20' })
  @IsOptional() @IsString() @MaxLength(64) anniversary?: string;
  /** Marketing consent (profile flags). */
  @ApiPropertyOptional({ example: false })
  @IsOptional() @IsBoolean() consentSms?: boolean;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() consentEmail?: boolean;
  /** Transactional consent, recorded separately from marketing. */
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() consentSmsTransactional?: boolean;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() consentEmailTransactional?: boolean;
}
