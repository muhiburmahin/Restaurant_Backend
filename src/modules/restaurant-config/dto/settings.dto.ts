import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Allow, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../../../common/dto/list-query.dto';

// ---------------------------------------------------------------- settings
export class CreateSettingDto {
  @ApiProperty({ example: 'reservations.policy' })
  @IsString()
  @Matches(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/, {
    message: 'key must be dot-separated lowercase segments (for example "reservations.policy")',
  })
  @MaxLength(120)
  key!: string;

  @ApiProperty({ example: 'reservations' })
  @IsString()
  @MinLength(1, { message: 'group is required' })
  @MaxLength(60)
  group!: string;

  @ApiProperty({ example: 'Reservation policy' })
  @IsString()
  @MinLength(1, { message: 'label is required' })
  @MaxLength(120)
  label!: string;

  @ApiPropertyOptional({ example: 'Free-cancel window shown to guests.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ example: { freeCancelHours: 24 }, description: 'JSON value (object, array, string, number or boolean)' })
  @Allow()
  value!: unknown;

  @ApiPropertyOptional({ example: false, default: false, description: 'Safe to expose on the public restaurant payload' })
  @IsOptional()
  @IsBoolean({ message: 'isPublic must be true or false' })
  isPublic?: boolean;
}

export class UpdateSettingDto {
  @ApiPropertyOptional({ example: 'reservations' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'group must not be empty' })
  @MaxLength(60)
  group?: string;

  @ApiPropertyOptional({ example: 'Reservation policy' })
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'label must not be empty' })
  @MaxLength(120)
  label?: string;

  @ApiPropertyOptional({ example: 'Free-cancel window shown to guests.', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ example: { freeCancelHours: 24 }, description: 'JSON value' })
  @IsOptional()
  value?: unknown;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean({ message: 'isPublic must be true or false' })
  isPublic?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000000, example: 3, description: 'Optimistic concurrency: version you loaded' })
  @IsOptional()
  @IsInt({ message: 'version must be a whole number' })
  @Min(1, { message: 'version must be at least 1' }) @Max(1000000000, { message: 'version must be at most 1,000,000,000' })
  version?: number;
}

export class SettingsListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ example: 'reservations' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  group?: string;
}
