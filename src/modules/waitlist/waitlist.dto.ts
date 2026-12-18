import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { PageMetaDto } from '../public-content/public-content-response.dto';

export class JoinWaitlistDto {
  @ApiProperty({ example: 'Alex Morgan' })
  @IsString({ message: 'guestName is required' })
  @MinLength(1, { message: 'guestName is required' })
  @MaxLength(120)
  guestName!: string;

  @ApiProperty({ example: '+1 (212) 555-0123' })
  @IsString({ message: 'guestPhone must contain 10 to 15 digits' })
  @MaxLength(32, { message: 'guestPhone must contain 10 to 15 digits' })
  guestPhone!: string;

  @ApiProperty({ type: 'integer', example: 2, minimum: 1, maximum: 50 })
  @IsInt({ message: 'partySize must be a whole number' })
  @Min(1, { message: 'partySize must be at least 1' })
  @Max(50, { message: 'partySize must be at most 50' })
  partySize!: number;

  @ApiPropertyOptional({ example: 'dining-room', description: 'Area slug; omit for any area' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  areaSlug?: string;

  @ApiPropertyOptional({ enum: ['ASAP', '18-19', '19-20', '20+'], example: '19-20' })
  @IsOptional()
  @IsEnum(['ASAP', '18-19', '19-20', '20+'], {
    message: 'preferredWindow must be ASAP, 18-19, 19-20 or 20+',
  })
  preferredWindow?: string;

  @ApiPropertyOptional({ example: 'Anniversary' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  occasion?: string;

  @ApiPropertyOptional({ example: 'Peanut allergy' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  allergyNote?: string;

  @ApiPropertyOptional({ example: true, description: 'Consent to receive the table-ready text' })
  @IsOptional()
  @IsBoolean({ message: 'smsConsent must be true or false' })
  smsConsent?: boolean;

  @ApiPropertyOptional({ example: 'flagship', description: 'Location slug (defaults to the flagship location)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationSlug?: string;
}

export class WaitlistGuestActionDto {
  @ApiProperty({ example: '+1 (212) 555-0123', description: 'Phone used when joining (in body, never query)' })
  @IsString({ message: 'phone must contain 10 to 15 digits' })
  @MaxLength(32, { message: 'phone must contain 10 to 15 digits' })
  phone!: string;
}

export class WaitlistListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ description: 'Restrict to one location slug' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationSlug?: string;

  @ApiPropertyOptional({ description: 'Restrict to one location id' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationId?: string;

  @ApiPropertyOptional({ enum: ['WAITING', 'NOTIFIED', 'CLAIMED', 'SEATED', 'LEFT', 'EXPIRED', 'REMOVED'] })
  @IsOptional()
  @IsEnum(['WAITING', 'NOTIFIED', 'CLAIMED', 'SEATED', 'LEFT', 'EXPIRED', 'REMOVED'], {
    message: 'status must be WAITING, NOTIFIED, CLAIMED, SEATED, LEFT, EXPIRED or REMOVED',
  })
  status?: string;
}

export class WaitlistActionDto {
  @ApiPropertyOptional({ example: 'Guest asked to be removed from the waitlist.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ example: 'clx1a2b3c0007abcd1234efgh',
    description: 'Notify/seat: bind this specific table (must fit and be free)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tableId?: string;
}

/**
 * Waitlist response DTOs (round 24A) — OpenAPI documentation of
 * WaitlistContext.serialize (guest base shape; admin adds phone /
 * allergy / consent / locationId) and the guest/admin wrappers in
 * waitlist-guest.ts / waitlist-admin.ts. Documentation only.
 * Enum values mirror prisma/schema.prisma (WaitlistStatus);
 * preferredWindow is a plain String column (join validates
 * ASAP/18-19/19-20/20+), so it stays an open nullable string.
 */
export const WAITLIST_STATUS_VALUES = [
  'WAITING', 'NOTIFIED', 'CLAIMED', 'SEATED', 'LEFT', 'EXPIRED', 'REMOVED',
] as const;

export class WaitlistAreaResponseDto {
  @ApiProperty({ example: 'dining-room' }) slug!: string;
  @ApiProperty({ example: 'Dining Room' }) name!: string;
}

/** Quoted wait range in minutes (never a fake-exact minute). */
export class WaitlistEstimatedWaitDto {
  @ApiProperty({ type: 'integer', example: 20 }) min!: number;
  @ApiProperty({ type: 'integer', example: 30 }) max!: number;
}

/** Table bound at notify time. */
export class WaitlistTableResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'T12', description: 'Empty string if the label was not recorded on the notify event' }) label!: string;
}

/**
 * Guest waitlist view (serialize with guest=true): no phone, allergy
 * note or SMS consent echoed back. Returned by position lookup,
 * claim, extend and leave; join adds alreadyWaiting.
 */
export class WaitlistEntryResponseDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' }) id!: string;
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh', description: 'Entry code for guest lookup — same value as id' }) code!: string;
  @ApiProperty({ enum: WAITLIST_STATUS_VALUES, example: 'WAITING' }) status!: (typeof WAITLIST_STATUS_VALUES)[number];
  @ApiProperty({ example: 'Jordan Lee' }) guestName!: string;
  @ApiProperty({ type: 'integer', example: 4 }) partySize!: number;
  @ApiProperty({ type: WaitlistAreaResponseDto, nullable: true, description: 'Null = any area' }) area!: WaitlistAreaResponseDto | null;
  @ApiProperty({ type: 'string', nullable: true, example: '19-20', description: 'ASAP / 18-19 / 19-20 / 20+ as validated at join; null when not given' }) preferredWindow!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) occasion!: string | null;
  @ApiProperty({ type: 'integer', nullable: true, example: 3, description: 'Live queue position (1 = front); null when not active or a stale WAITING entry' }) position!: number | null;
  @ApiProperty({ type: WaitlistEstimatedWaitDto, nullable: true, description: 'Null exactly when position is null' }) estimatedWaitMinutes!: WaitlistEstimatedWaitDto | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) joinedAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) notifiedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Table-hold deadline once notified/claimed' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) claimedAt!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) seatedAt!: string | null;
  @ApiProperty({ type: WaitlistTableResponseDto, nullable: true, description: 'Bound table; only looked up for NOTIFIED/CLAIMED/SEATED, null otherwise or when unbound' }) table!: WaitlistTableResponseDto | null;
}

/** data of POST /public/waitlist. */
export class JoinWaitlistResponseDto extends WaitlistEntryResponseDto {
  @ApiProperty({ example: false, description: 'True when this phone already had an active entry, which is returned instead of a duplicate' }) alreadyWaiting!: boolean;
}

/** Admin waitlist view (serialize without guest=true; contact fields included). */
export class AdminWaitlistEntryResponseDto extends WaitlistEntryResponseDto {
  @ApiProperty({ example: '+12125550123' }) guestPhone!: string;
  @ApiProperty({ type: 'string', nullable: true }) allergyNote!: string | null;
  @ApiProperty({ example: true, description: 'Consent to receive the table-ready text' }) smsConsent!: boolean;
  @ApiProperty({ type: 'string', nullable: true }) locationId!: string | null;
}

/** data of GET /admin/waitlist (active entries by default; no facet). */
export class AdminWaitlistListResponseDto {
  @ApiProperty({ type: [AdminWaitlistEntryResponseDto] }) items!: AdminWaitlistEntryResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/**
 * data of POST /admin/waitlist/:id/seat: admin entry view plus the
 * walk-in reservation created for the bound table (ids null when no
 * table/reservation could be bound).
 */
export class SeatWaitlistResponseDto extends AdminWaitlistEntryResponseDto {
  @ApiProperty({ type: 'string', nullable: true }) reservationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: 'EO-RES-1001-X7K2' }) reservationCode!: string | null;
  @ApiProperty({ type: WaitlistTableResponseDto, nullable: true, description: 'Table the party was seated at; null when seated without a bound table' }) tableAssignment!: WaitlistTableResponseDto | null;
}
