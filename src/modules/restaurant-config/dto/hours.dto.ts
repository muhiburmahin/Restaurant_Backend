import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { MatchesTime as time } from '../../../common/dto/validators';

// ------------------------------------------------------------------- hours
export class DayHoursDto {
  @ApiProperty({ type: 'integer', example: 5, minimum: 0, maximum: 6, description: '0=Sunday ... 6=Saturday' })
  @IsInt({ message: 'dayOfWeek must be a whole number from 0 (Sunday) to 6 (Saturday)' })
  @Min(0, { message: 'dayOfWeek must be at least 0 (Sunday)' })
  @Max(6, { message: 'dayOfWeek must be at most 6 (Saturday)' })
  dayOfWeek!: number;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isClosed?: boolean;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '17:00' })
  @IsOptional()
  @IsString()
  @time('venueOpen')
  venueOpen?: string | null;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '23:00' })
  @IsOptional()
  @IsString()
  @time('venueClose')
  venueClose?: string | null;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '17:00' })
  @IsOptional()
  @IsString()
  @time('kitchenOpen')
  kitchenOpen?: string | null;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '22:00' })
  @IsOptional()
  @IsString()
  @time('kitchenClose')
  kitchenClose?: string | null;
}

export class UpsertHoursDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh', description: 'Defaults to the flagship location' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;

  @ApiProperty({ example: [{ dayOfWeek: 5, isClosed: false, venueOpen: '17:00', venueClose: '23:00', kitchenOpen: '17:00', kitchenClose: '22:00' }], type: [DayHoursDto] })
  @IsArray({ message: 'days must be an array of day hours' })
  @ValidateNested({ each: true })
  @Type(() => DayHoursDto) @ArrayMaxSize(7)
  days!: DayHoursDto[];
}

export class CreateSpecialDateDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0001abcd1234efgh' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  locationId?: string;

  @ApiProperty({ format: 'date', example: '2026-12-25' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be in YYYY-MM-DD format' })
  date!: string;

  @ApiProperty({ example: 'Christmas Day' })
  @IsString()
  @MinLength(1, { message: 'label is required' })
  @MaxLength(120)
  label!: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isClosed?: boolean;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '12:00' })
  @IsOptional()
  @IsString()
  @time('venueOpen')
  venueOpen?: string | null;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '20:00' })
  @IsOptional()
  @IsString()
  @time('venueClose')
  venueClose?: string | null;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '19:00' })
  @IsOptional()
  @IsString()
  @time('kitchenClose')
  kitchenClose?: string | null;

  @ApiPropertyOptional({ example: 'Set menu only; last seating 22:00.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class UpdateSpecialDateDto {
  @ApiPropertyOptional({ format: 'date', example: '2026-12-25' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be in YYYY-MM-DD format' })
  date?: string;

  @ApiPropertyOptional({ example: 'New Year Eve' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'label must not be empty' })
  @MaxLength(120)
  label?: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isClosed?: boolean;

  @ApiPropertyOptional({ example: '17:00', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
  @IsOptional()
  @IsString()
  @time('venueOpen')
  venueOpen?: string | null;

  @ApiPropertyOptional({ example: '23:00', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
  @IsOptional()
  @IsString()
  @time('venueClose')
  venueClose?: string | null;

  @ApiPropertyOptional({ example: '22:00', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
  @IsOptional()
  @IsString()
  @time('kitchenClose')
  kitchenClose?: string | null;

  @ApiPropertyOptional({ example: 'Set menu only; last seating 22:00.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}
