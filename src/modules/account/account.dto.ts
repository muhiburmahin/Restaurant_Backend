import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';

const DATE_MSG = 'date must be a calendar date in YYYY-MM-DD format';
const TIME_MSG = 'time must be a local time in HH:MM (24-hour) format';

export const ACCOUNT_RESERVATION_SCOPES = ['upcoming', 'past', 'all'] as const;
export type AccountReservationScope = (typeof ACCOUNT_RESERVATION_SCOPES)[number];

export const ACCOUNT_ORDER_SCOPES = ['active', 'past', 'all'] as const;
export type AccountOrderScope = (typeof ACCOUNT_ORDER_SCOPES)[number];

export class AccountReservationsQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    enum: ACCOUNT_RESERVATION_SCOPES,
    default: 'upcoming',
    description:
      'upcoming = future PENDING/CONFIRMED/SEATED bookings (soonest first); ' +
      'past = started or finished/cancelled/no-show bookings (most recent first); all = everything',
  })
  @IsOptional()
  @IsEnum(ACCOUNT_RESERVATION_SCOPES, {
    message: 'scope must be upcoming, past or all',
  })
  scope: AccountReservationScope = 'upcoming';

  @ApiPropertyOptional({
    enum: ['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'],
  })
  @IsOptional()
  @IsEnum(['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'], {
    message: 'status must be PENDING, CONFIRMED, SEATED, COMPLETED, CANCELLED or NO_SHOW',
  })
  status?: string;
}

export class AccountOrdersQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    enum: ACCOUNT_ORDER_SCOPES,
    default: 'all',
    description:
      'active = NEW/ACCEPTED/PREPARING/READY/OUT_FOR_DELIVERY; ' +
      'past = DELIVERED/COLLECTED/CANCELLED; all = everything (newest first)',
  })
  @IsOptional()
  @IsEnum(ACCOUNT_ORDER_SCOPES, {
    message: 'scope must be active, past or all',
  })
  scope: AccountOrderScope = 'all';

  @ApiPropertyOptional({
    enum: [
      'NEW', 'ACCEPTED', 'PREPARING', 'READY',
      'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED',
    ],
  })
  @IsOptional()
  @IsEnum(
    [
      'NEW', 'ACCEPTED', 'PREPARING', 'READY',
      'OUT_FOR_DELIVERY', 'DELIVERED', 'COLLECTED', 'CANCELLED',
    ],
    {
      message:
        'status must be NEW, ACCEPTED, PREPARING, READY, OUT_FOR_DELIVERY, DELIVERED, COLLECTED or CANCELLED',
    },
  )
  status?: string;
}

/**
 * Account-scoped modify: same editable fields as the guest modify flow,
 * minus the phone proof — ownership is the Bearer token + userId match.
 */
export class AccountModifyReservationDto {
  @ApiPropertyOptional({ format: 'date', example: '2026-12-20' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MSG })
  date?: string;

  @ApiPropertyOptional({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', example: '20:00' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: TIME_MSG })
  time?: string;

  @ApiPropertyOptional({ type: 'integer', example: 4, minimum: 1, maximum: 50 })
  @IsOptional()
  @IsInt({ message: 'partySize must be a whole number' })
  @Min(1, { message: 'partySize must be at least 1' })
  @Max(50, { message: 'partySize must be at most 50' })
  partySize?: number;

  @ApiPropertyOptional({ example: 'dining-room' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  areaSlug?: string;

  @ApiPropertyOptional({ example: 'Anniversary' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  occasion?: string;

  @ApiPropertyOptional({ example: 'One guest has a shellfish allergy.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  allergyNote?: string;

  @ApiPropertyOptional({ example: 'Window table if possible, please.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'guestNote must be at most 1,000 characters' })
  guestNote?: string;
}

export class AccountCancelDto {
  @ApiPropertyOptional({ example: 'Plans changed — we will rebook soon.', description: 'Optional cancellation reason shown to the restaurant' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
