import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MatchesTime as time } from '../../../common/dto/validators';

// ------------------------------------------------------------ service periods
export class CreateServicePeriodDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;

  @ApiProperty({ example: 'Dinner' })
  @IsString()
  @MinLength(1, { message: 'name is required' })
  @MaxLength(80)
  name!: string;

  @ApiProperty({ type: 'integer', example: 5, minimum: 0, maximum: 6 })
  @IsInt({ message: 'dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)' })
  @Min(0, { message: 'dayOfWeek must be at least 0 (Sunday)' })
  @Max(6, { message: 'dayOfWeek must be at most 6 (Saturday)' })
  dayOfWeek!: number;

  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '17:00' })
  @IsString()
  @time('startTime')
  startTime!: string;

  @ApiProperty({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '23:00' })
  @IsString()
  @time('endTime')
  endTime!: string;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '22:00' })
  @IsOptional()
  @IsString()
  @time('lastSeatingTime')
  lastSeatingTime?: string | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 5, maximum: 120, example: 15, default: 15 })
  @IsOptional()
  @IsInt({ message: 'slotIntervalMinutes must be a whole number' })
  @Min(5, { message: 'slotIntervalMinutes must be at least 5' })
  @Max(120, { message: 'slotIntervalMinutes must be at most 120' })
  slotIntervalMinutes?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 15, maximum: 600, example: 120, default: 105 })
  @IsOptional()
  @IsInt({ message: 'defaultDurationMinutes must be a whole number' })
  @Min(15, { message: 'defaultDurationMinutes must be at least 15' })
  @Max(600, { message: 'defaultDurationMinutes must be at most 600' })
  defaultDurationMinutes?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, nullable: true, example: 40 })
  @IsOptional()
  @IsInt({ message: 'maxCoversPerSlot must be a whole number' })
  @Min(1, { message: 'maxCoversPerSlot must be at least 1' }) @Max(10000, { message: 'maxCoversPerSlot must be at most 10,000' })
  maxCoversPerSlot?: number | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}

export class UpdateServicePeriodDto {
  @ApiPropertyOptional({ example: 'Dinner' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'name must not be empty' })
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 6, example: 5 })
  @IsOptional()
  @IsInt({ message: 'dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)' })
  @Min(0, { message: 'dayOfWeek must be at least 0 (Sunday)' })
  @Max(6, { message: 'dayOfWeek must be at most 6 (Saturday)' })
  dayOfWeek?: number;

  @ApiPropertyOptional({ example: '17:00', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
  @IsOptional()
  @IsString()
  @time('startTime')
  startTime?: string;

  @ApiPropertyOptional({ example: '23:00', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
  @IsOptional()
  @IsString()
  @time('endTime')
  endTime?: string;

  @ApiPropertyOptional({ example: '22:00', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
  @IsOptional()
  @IsString()
  @time('lastSeatingTime')
  lastSeatingTime?: string | null;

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

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10000, nullable: true, example: 40 })
  @IsOptional()
  @IsInt({ message: 'maxCoversPerSlot must be a whole number' })
  @Min(1, { message: 'maxCoversPerSlot must be at least 1' }) @Max(10000, { message: 'maxCoversPerSlot must be at most 10,000' })
  maxCoversPerSlot?: number | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder?: number;
}
