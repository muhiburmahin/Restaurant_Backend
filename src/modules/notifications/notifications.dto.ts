import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsBoolean, IsEnum, IsObject, IsOptional, IsString, MaxLength,
} from 'class-validator';
import type { NotificationChannel } from '@prisma/client';
import { ListQueryDto } from '../../common/dto/list-query.dto';

export class UpsertTemplateDto {
  @ApiProperty({ example: 'booking.confirm', maxLength: 100 })
  @IsString() @MaxLength(100) key!: string;
  @ApiProperty({ example: 'EMAIL', enum: ['EMAIL', 'SMS'] })
  @IsEnum(['EMAIL', 'SMS']) channel!: NotificationChannel;
  @ApiPropertyOptional({ example: 'Your table is confirmed', maxLength: 300 })
  @IsOptional() @IsString() @MaxLength(300) subject?: string;
  @ApiProperty({ example: 'Hi {guestName}, your table for {date} at {time} is confirmed.', maxLength: 5000 })
  @IsString() @MaxLength(5000, { message: 'body must be at most 5,000 characters' }) body!: string;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isEnabled?: boolean;
}
export class UpdateTemplateDto extends PartialType(UpsertTemplateDto) {}
export class TestSendDto {
  @ApiProperty({ example: 'booking.confirm', maxLength: 100 })
  @IsString() @MaxLength(100) templateKey!: string;
  @ApiProperty({ example: 'EMAIL', enum: ['EMAIL', 'SMS'] })
  @IsEnum(['EMAIL', 'SMS']) channel!: NotificationChannel;
  @ApiProperty({ example: 'alex@example.com', maxLength: 200 })
  @IsString() @MaxLength(200) to!: string;
  @ApiPropertyOptional({ example: { guestName: 'Alex Morgan', date: '2026-12-20', time: '19:30' }, type: 'object', additionalProperties: true })
  @IsOptional() @IsObject() variables?: Record<string, unknown>;
}
export class LogQueryDto extends ListQueryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) channel?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64) templateKey?: string;
}
