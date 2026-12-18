import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';

/**
 * Loyalty response DTOs (round 23A) — OpenAPI documentation of the
 * exact shapes returned by LoyaltyService (public rules, account
 * balance/history/redeem-quote, admin config/members/adjust).
 * Documentation only. Enum values mirror prisma/schema.prisma
 * (LoyaltyTier / LoyaltyTxnType). Transaction and member rows are
 * returned verbatim (full Prisma rows, timestamps included).
 */

const ID_EXAMPLE = 'clx1a2b3c0000abcd1234efgh';

export const LOYALTY_TIER_VALUES = ['MEMBER', 'REGULAR', 'VIP'] as const;

export const LOYALTY_TXN_TYPE_VALUES = [
  'WELCOME', 'EARN_ORDER', 'EARN_RESERVATION', 'EARN_EVENT',
  'REDEEM', 'BIRTHDAY', 'ADMIN_ADJUST', 'EXPIRE',
] as const;

/** One tier-ladder rung (sanitized loyalty config). */
export class LoyaltyTierRungResponseDto {
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) name!: (typeof LOYALTY_TIER_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 1000, description: 'Lifetime points needed to reach this tier' }) minLifetimePoints!: number;
}

/**
 * Sanitized loyalty config — data of GET /public/loyalty/rules,
 * GET /admin/loyalty/config and PATCH /admin/loyalty/config.
 * Public rules sort tiers by threshold ascending.
 */
export class LoyaltyRulesResponseDto {
  @ApiProperty({ type: 'integer', example: 1 }) earnPointsPerDollar!: number;
  @ApiProperty({ type: 'integer', example: 500, description: 'Points are redeemed in blocks of this size' }) redeemPoints!: number;
  @ApiProperty({ type: 'integer', example: 2500, description: 'Value of one redeem block, in cents' }) redeemValueCents!: number;
  @ApiProperty({ type: 'integer', example: 100 }) welcomePoints!: number;
  @ApiProperty({ type: 'integer', example: 100 }) birthdayPoints!: number;
  @ApiProperty({ type: [LoyaltyTierRungResponseDto] }) tiers!: LoyaltyTierRungResponseDto[];
}

/** Rules summary embedded in the account balance view (no tier ladder). */
export class LoyaltyRulesSummaryResponseDto {
  @ApiProperty({ type: 'integer', example: 1 }) earnPointsPerDollar!: number;
  @ApiProperty({ type: 'integer', example: 500 }) redeemPoints!: number;
  @ApiProperty({ type: 'integer', example: 2500 }) redeemValueCents!: number;
  @ApiProperty({ type: 'integer', example: 100 }) welcomePoints!: number;
  @ApiProperty({ type: 'integer', example: 100 }) birthdayPoints!: number;
}

/** Next tier above the member's lifetime points. */
export class LoyaltyNextTierResponseDto {
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) name!: (typeof LOYALTY_TIER_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 400, description: 'Lifetime points still needed' }) pointsToGo!: number;
}

/** data of GET /account/loyalty. */
export class MyLoyaltyResponseDto {
  @ApiProperty({ type: 'integer', example: 750 }) pointsBalance!: number;
  @ApiProperty({ type: 'integer', example: 1600 }) lifetimePoints!: number;
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) tier!: (typeof LOYALTY_TIER_VALUES)[number];
  @ApiProperty({ type: LoyaltyNextTierResponseDto, nullable: true, description: 'Null when already past the top configured tier' }) nextTier!: LoyaltyNextTierResponseDto | null;
  @ApiProperty({ type: LoyaltyRulesSummaryResponseDto }) rules!: LoyaltyRulesSummaryResponseDto;
  @ApiProperty({ type: 'integer', example: 2500, description: 'Value of the whole redeemable blocks in the balance' }) redeemableValueCents!: number;
  @ApiProperty({ type: 'integer', example: 250, description: 'Points to the next redeem block (0 when the balance is an exact positive multiple)' }) pointsToNextReward!: number;
}

/** Full LoyaltyTransaction row. */
export class LoyaltyTransactionResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) accountId!: string;
  @ApiProperty({ enum: LOYALTY_TXN_TYPE_VALUES, example: 'EARN_ORDER' }) type!: (typeof LOYALTY_TXN_TYPE_VALUES)[number];
  @ApiProperty({ type: 'integer', example: 120, description: 'Signed: positive earn, negative redeem' }) points!: number;
  @ApiProperty({ type: 'integer', example: 870, description: 'Balance after this transaction' }) balanceAfter!: number;
  @ApiProperty({ type: 'string', nullable: true }) orderId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) reservationId!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) reason!: string | null;
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
}

/** data of GET /account/loyalty/transactions. */
export class LoyaltyTransactionListResponseDto {
  @ApiProperty({ type: [LoyaltyTransactionResponseDto] }) items!: LoyaltyTransactionResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of POST /account/loyalty/redeem-quote (does not spend points). */
export class RedeemQuoteResponseDto {
  @ApiProperty({ type: 'integer', example: 500 }) points!: number;
  @ApiProperty({ type: 'integer', example: 2500 }) valueCents!: number;
  @ApiProperty({ type: 'integer', example: 250, description: 'Balance that would remain after redeeming' }) balanceAfter!: number;
  @ApiProperty({ example: 'Points are applied at checkout; this quote does not spend them.' }) note!: string;
}

/** Member identity embedded in admin loyalty rows. */
export class LoyaltyMemberUserResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ format: 'email', example: 'jordan@example.com' }) email!: string;
  @ApiProperty({ example: 'Jordan' }) firstName!: string;
  @ApiProperty({ type: 'string', nullable: true, example: 'Lee' }) lastName!: string | null;
  @ApiProperty({ type: 'string', nullable: true, example: '+12125550123' }) phone!: string | null;
}

/** Full LoyaltyAccount row plus the member identity (admin list item). */
export class LoyaltyMemberResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) id!: string;
  @ApiProperty({ example: ID_EXAMPLE }) userId!: string;
  @ApiProperty({ type: 'integer', example: 750 }) pointsBalance!: number;
  @ApiProperty({ type: 'integer', example: 1600 }) lifetimePoints!: number;
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) tier!: (typeof LOYALTY_TIER_VALUES)[number];
  @ApiProperty({ type: 'string', format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: LoyaltyMemberUserResponseDto }) user!: LoyaltyMemberUserResponseDto;
}

/** data of GET /admin/loyalty/members. */
export class LoyaltyMemberListResponseDto {
  @ApiProperty({ type: [LoyaltyMemberResponseDto] }) items!: LoyaltyMemberResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of GET /admin/loyalty/members/:userId (latest 100 transactions). */
export class LoyaltyMemberDetailResponseDto extends LoyaltyMemberResponseDto {
  @ApiProperty({ type: [LoyaltyTransactionResponseDto], description: 'Newest first, at most 100' }) transactions!: LoyaltyTransactionResponseDto[];
}

/** data of POST /admin/loyalty/members/:userId/adjust. */
export class AdjustLoyaltyResponseDto {
  @ApiProperty({ example: ID_EXAMPLE }) userId!: string;
  @ApiProperty({ type: 'integer', example: 850 }) pointsBalance!: number;
  @ApiProperty({ type: 'integer', example: 1700 }) lifetimePoints!: number;
  @ApiProperty({ enum: LOYALTY_TIER_VALUES, example: 'REGULAR' }) tier!: (typeof LOYALTY_TIER_VALUES)[number];
}
