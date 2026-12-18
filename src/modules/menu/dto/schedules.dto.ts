import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ListQueryDto } from '../../../common/dto/list-query.dto';
import { MatchesTime as time } from '../../../common/dto/validators';

// ---------------------------------------------------------------- schedules
export class CreateScheduleDto {
  @ApiPropertyOptional({ example: 'clx1a2b3c0003abcd1234efgh', description: 'Exactly one of menuSectionId / menuItemId' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string | null;

  @ApiPropertyOptional({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Exactly one of menuSectionId / menuItemId' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuItemId?: string | null;

  @ApiProperty({ type: 'integer', example: 5, minimum: 0, maximum: 6, description: '0=Sunday..6=Saturday' })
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

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateScheduleDto {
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

  @ApiPropertyOptional({ example: '22:00', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
  @IsOptional()
  @IsString()
  @time('endTime')
  endTime?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class SchedulesListQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuItemId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  menuSectionId?: string;
}
