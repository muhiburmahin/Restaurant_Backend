import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { SLUG_PATTERN } from '../../../common/dto/validators';
import { SLUG_MESSAGE } from './shared';

// ---------------------------------------------------------------- location
export class CreateLocationDto {
  @ApiPropertyOptional({ example: 'grove-street', description: 'Derived from name when omitted' })
  @IsOptional()
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80)
  slug?: string;

  @ApiProperty({ example: 'Grove Street' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: '128 Grove Street' })
  @IsString()
  @MinLength(1, { message: 'addressLine1 is required' })
  @MaxLength(200)
  addressLine1!: string;

  @ApiPropertyOptional({ example: 'Suite 2' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string | null;

  @ApiProperty({ example: 'New York' })
  @IsString()
  @MinLength(1, { message: 'city is required' })
  @MaxLength(100)
  city!: string;

  @ApiPropertyOptional({ example: 'NY' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string | null;

  @ApiPropertyOptional({ example: '10014' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string | null;

  @ApiPropertyOptional({ example: 'US', default: 'US' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{2}$/, { message: 'country must be a 2-letter ISO code (for example "US")' })
  country?: string;

  @ApiProperty({ example: '+12125550123' })
  @IsString()
  @MinLength(3, { message: 'phone is required' })
  @MaxLength(32)
  phone!: string;

  @ApiPropertyOptional({ example: 'alex@example.com', format: 'email' })
  @IsOptional()
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ type: 'number', minimum: -90, maximum: 90, nullable: true, example: 40.7359 })
  @IsOptional()
  @IsLatitude({ message: 'latitude must be between -90 and 90' })
  latitude?: number | null;

  @ApiPropertyOptional({ type: 'number', minimum: -180, maximum: 180, nullable: true, example: -74.0036 })
  @IsOptional()
  @IsLongitude({ message: 'longitude must be between -180 and 180' })
  longitude?: number | null;

  @ApiPropertyOptional({ example: 'America/New_York', default: 'America/New_York' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  timezone?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isFlagship?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isComingSoon?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 480, example: 20 })
  @IsOptional()
  @IsInt({ message: 'walkInWaitMinutes must be a whole number' })
  @Min(0, { message: 'walkInWaitMinutes must be at least 0' })
  @Max(480, { message: 'walkInWaitMinutes must be at most 480' })
  walkInWaitMinutes?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  walkInWaitVisible?: boolean;

  @ApiPropertyOptional({ example: 'Street parking on Grove Street; garage on the next block.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'parkingInfo must be at most 1,000 characters' })
  parkingInfo?: string | null;

  @ApiPropertyOptional({ example: 'Two blocks from the Grove Street station.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'transitInfo must be at most 1,000 characters' })
  transitInfo?: string | null;

  @ApiPropertyOptional({ example: 'Step-free entrance and accessible restroom on the ground floor.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'accessibilityInfo must be at most 1,000 characters' })
  accessibilityInfo?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt({ message: 'sortOrder must be a whole number' })
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdateLocationDto {
  @ApiPropertyOptional({ example: 'grove-street' })
  @IsOptional()
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  @MaxLength(80)
  slug?: string;

  @ApiPropertyOptional({ example: 'Grove Street' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: '128 Grove Street' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'addressLine1 must not be empty' })
  @MaxLength(200)
  addressLine1?: string;

  @ApiPropertyOptional({ example: 'Suite 2' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string | null;

  @ApiPropertyOptional({ example: 'New York' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'city must not be empty' })
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ example: 'NY' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string | null;

  @ApiPropertyOptional({ example: '10014' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string | null;

  @ApiPropertyOptional({ example: 'US' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{2}$/, { message: 'country must be a 2-letter ISO code (for example "US")' })
  country?: string;

  @ApiPropertyOptional({ example: '+12125550123' })
  @IsOptional()
  @IsString()
  @MinLength(3, { message: 'phone must not be empty' })
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional({ example: 'alex@example.com', format: 'email' })
  @IsOptional()
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ type: 'number', minimum: -90, maximum: 90, nullable: true, example: 40.7359 })
  @IsOptional()
  @IsLatitude({ message: 'latitude must be between -90 and 90' })
  latitude?: number | null;

  @ApiPropertyOptional({ type: 'number', minimum: -180, maximum: 180, nullable: true, example: -74.0036 })
  @IsOptional()
  @IsLongitude({ message: 'longitude must be between -180 and 180' })
  longitude?: number | null;

  @ApiPropertyOptional({ example: 'America/New_York' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  timezone?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isFlagship?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isComingSoon?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 480, example: 20 })
  @IsOptional()
  @IsInt({ message: 'walkInWaitMinutes must be a whole number' })
  @Min(0, { message: 'walkInWaitMinutes must be at least 0' })
  @Max(480, { message: 'walkInWaitMinutes must be at most 480' })
  walkInWaitMinutes?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  walkInWaitVisible?: boolean;

  @ApiPropertyOptional({ example: 'Street parking on Grove Street; garage on the next block.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'parkingInfo must be at most 1,000 characters' })
  parkingInfo?: string | null;

  @ApiPropertyOptional({ example: 'Two blocks from the Grove Street station.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'transitInfo must be at most 1,000 characters' })
  transitInfo?: string | null;

  @ApiPropertyOptional({ example: 'Step-free entrance and accessible restroom on the ground floor.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'accessibilityInfo must be at most 1,000 characters' })
  accessibilityInfo?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt({ message: 'sortOrder must be a whole number' })
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class WalkInWaitDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh', description: 'Defaults to the flagship location' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 480, example: 25 })
  @IsInt({ message: 'walkInWaitMinutes must be a whole number' })
  @Min(0, { message: 'walkInWaitMinutes must be at least 0' })
  @Max(480, { message: 'walkInWaitMinutes must be at most 480' })
  walkInWaitMinutes!: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean({ message: 'walkInWaitVisible must be true or false' })
  walkInWaitVisible?: boolean;
}
