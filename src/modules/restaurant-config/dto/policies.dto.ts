import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

// ------------------------------------------------------------------ policies
export class ReservationPolicyDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 365, example: 60 })
  @IsOptional()
  @IsInt({ message: 'bookingWindowDays must be a whole number' })
  @Min(1, { message: 'bookingWindowDays must be at least 1' })
  @Max(365, { message: 'bookingWindowDays must be at most 365' })
  bookingWindowDays?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 525600, example: 60 })
  @IsOptional()
  @IsInt({ message: 'minAdvanceMinutes must be a whole number' })
  @Min(0, { message: 'minAdvanceMinutes must be at least 0' }) @Max(525600, { message: 'minAdvanceMinutes must be at most 525,600' })
  minAdvanceMinutes?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, example: 8 })
  @IsOptional()
  @IsInt({ message: 'maxOnlinePartySize must be a whole number' })
  @Min(1, { message: 'maxOnlinePartySize must be at least 1' })
  @Max(100, { message: 'maxOnlinePartySize must be at most 100' })
  maxOnlinePartySize?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 1 })
  @IsOptional()
  @IsInt({ message: 'minPartySize must be a whole number' })
  @Min(1, { message: 'minPartySize must be at least 1' }) @Max(10000, { message: 'minPartySize must be at most 10,000' })
  minPartySize?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1000 })
  @IsOptional()
  @IsInt({ message: 'depositPerGuestCents must be a whole number of cents' })
  @Min(0, { message: 'depositPerGuestCents must be at least $0.00' }) @Max(1000000, { message: 'depositPerGuestCents must be at most $10,000.00' })
  depositPerGuestCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, example: 6 })
  @IsOptional()
  @IsInt({ message: 'depositPartyThreshold must be a whole number' })
  @Min(1, { message: 'depositPartyThreshold must be at least 1' }) @Max(10000, { message: 'depositPartyThreshold must be at most 10,000' })
  depositPartyThreshold?: number;

  @ApiPropertyOptional({ example: ['private-dining'], type: [String] })
  @IsOptional()
  @IsArray({ message: 'depositAreaSlugs must be an array of area slugs' })
  @IsString({ each: true, message: 'each deposit area slug must be a string' }) @ArrayMaxSize(100) @MaxLength(128, { each: true })
  depositAreaSlugs?: string[];

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 240, example: 15 })
  @IsOptional()
  @IsInt({ message: 'graceMinutes must be a whole number' })
  @Min(0, { message: 'graceMinutes must be at least 0' })
  @Max(240, { message: 'graceMinutes must be at most 240' })
  graceMinutes?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 5, maximum: 120, example: 15 })
  @IsOptional()
  @IsInt({ message: 'slotIntervalMinutes must be a whole number' })
  @Min(5, { message: 'slotIntervalMinutes must be at least 5' })
  @Max(120, { message: 'slotIntervalMinutes must be at most 120' })
  slotIntervalMinutes?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 15, maximum: 600, example: 120 })
  @IsOptional()
  @IsInt({ message: 'defaultDurationMinutes must be a whole number' })
  @Min(15, { message: 'defaultDurationMinutes must be at least 15' })
  @Max(600, { message: 'defaultDurationMinutes must be at most 600' })
  defaultDurationMinutes?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10080, example: 15 })
  @IsOptional()
  @IsInt({ message: 'waitlistHoldMinutes must be a whole number' })
  @Min(1, { message: 'waitlistHoldMinutes must be at least 1' }) @Max(10080, { message: 'waitlistHoldMinutes must be at most 10,080' })
  waitlistHoldMinutes?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 10080, example: 10 })
  @IsOptional()
  @IsInt({ message: 'waitlistExtensionMinutes must be a whole number' })
  @Min(0, { message: 'waitlistExtensionMinutes must be at least 0' }) @Max(10080, { message: 'waitlistExtensionMinutes must be at most 10,080' })
  waitlistExtensionMinutes?: number;

  @ApiPropertyOptional({ example: 'Smart casual; no sportswear in the dining room.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  dressCode?: string | null;

  @ApiPropertyOptional({ example: 'Children are welcome at lunch and early dinner seatings.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  childrenPolicy?: string | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CancellationPolicyDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 720, example: 24 })
  @IsOptional()
  @IsInt({ message: 'freeCancelHours must be a whole number' })
  @Min(0, { message: 'freeCancelHours must be at least 0' })
  @Max(720, { message: 'freeCancelHours must be at most 720' })
  freeCancelHours?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1500 })
  @IsOptional()
  @IsInt({ message: 'lateCancelFeeCents must be a whole number of cents' })
  @Min(0, { message: 'lateCancelFeeCents must be at least $0.00' }) @Max(1000000, { message: 'lateCancelFeeCents must be at most $10,000.00' })
  lateCancelFeeCents?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  noShowForfeitsDeposit?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 2000 })
  @IsOptional()
  @IsInt({ message: 'noShowFeeCents must be a whole number of cents' })
  @Min(0, { message: 'noShowFeeCents must be at least $0.00' }) @Max(1000000, { message: 'noShowFeeCents must be at most $10,000.00' })
  noShowFeeCents?: number;

  @ApiPropertyOptional({ example: 'Free cancellation up to 24 hours before your booking.' })
  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'policyText must be at most 5,000 characters' })
  policyText?: string | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
