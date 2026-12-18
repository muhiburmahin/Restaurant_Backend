/**
 * Loyalty validation — checks redeem quotes, point adjustments and loyalty
 * settings before they reach the service.
 */
import { z } from 'zod';
import { listQuerySchema, strictObject } from '../../common/validation/zod-helpers';

/**
 * Round-7 Zod schemas mirroring the loyalty DTOs (strict unknown-key
 * rejection; same bounds/messages as class-validator). Optional body
 * fields accept null/undefined like @IsOptional(); list queries re-add
 * the skip/take values services read from PaginationDto.
 */

export const membersQuerySchema = listQuerySchema({
  tier: z.string({ required_error: "tier is required", invalid_type_error: "tier must be a string" }).max(64, { message: "tier must be at most 64 characters" }).optional(),
});

export const redeemQuoteSchema = strictObject({
  points: z.number({ required_error: "points is required", invalid_type_error: "points must be a whole number" }).finite({ message: "points must be a whole number" }).int({ message: "points must be a whole number" }).min(1, { message: "points must be at least 1" }).max(1000000, { message: "points must be at most 1,000,000" }),
});

export const adjustLoyaltySchema = strictObject({
  deltaPoints: z.number({ required_error: "deltaPoints is required", invalid_type_error: "deltaPoints must be a whole number" }).finite({ message: "deltaPoints must be a whole number" }).int({ message: "deltaPoints must be a whole number" }).min(-1000000, { message: "deltaPoints must be at least -1,000,000" }).max(1000000, { message: "deltaPoints must be at most 1,000,000" }),
  reason: z.string({ required_error: "reason is required", invalid_type_error: "reason must be a string" }).max(500, { message: "reason must be at most 500 characters" }),
});

export const loyaltyTierSchema = strictObject({
  name: z.string({ required_error: "name is required", invalid_type_error: "name must be a string" }).max(120, { message: "name must be at most 120 characters" }),
  minLifetimePoints: z.number({ required_error: "minLifetimePoints is required", invalid_type_error: "minLifetimePoints must be a whole number" }).finite({ message: "minLifetimePoints must be a whole number" }).int({ message: "minLifetimePoints must be a whole number" }).min(0, { message: "minLifetimePoints must be at least 0" }).max(10000000, { message: "minLifetimePoints must be at most 10,000,000" }),
});

export const loyaltyConfigSchema = strictObject({
  earnPointsPerDollar: z.number({ required_error: "earnPointsPerDollar is required", invalid_type_error: "earnPointsPerDollar must be a whole number" }).finite({ message: "earnPointsPerDollar must be a whole number" }).int({ message: "earnPointsPerDollar must be a whole number" }).min(1, { message: "earnPointsPerDollar must be at least 1" }).max(100, { message: "earnPointsPerDollar must be at most 100" }).nullable().optional(),
  redeemPoints: z.number({ required_error: "redeemPoints is required", invalid_type_error: "redeemPoints must be a whole number" }).finite({ message: "redeemPoints must be a whole number" }).int({ message: "redeemPoints must be a whole number" }).min(1, { message: "redeemPoints must be at least 1" }).max(1000000, { message: "redeemPoints must be at most 1,000,000" }).nullable().optional(),
  redeemValueCents: z.number({ required_error: "redeemValueCents is required", invalid_type_error: "redeemValueCents must be a whole number" }).finite({ message: "redeemValueCents must be a whole number" }).int({ message: "redeemValueCents must be a whole number" }).min(1, { message: "redeemValueCents must be at least $0.01" }).max(1000000, { message: "redeemValueCents must be at most $10,000.00" }).nullable().optional(),
  welcomePoints: z.number({ required_error: "welcomePoints is required", invalid_type_error: "welcomePoints must be a whole number" }).finite({ message: "welcomePoints must be a whole number" }).int({ message: "welcomePoints must be a whole number" }).min(0, { message: "welcomePoints must be at least 0" }).max(100000, { message: "welcomePoints must be at most 100,000" }).nullable().optional(),
  birthdayPoints: z.number({ required_error: "birthdayPoints is required", invalid_type_error: "birthdayPoints must be a whole number" }).finite({ message: "birthdayPoints must be a whole number" }).int({ message: "birthdayPoints must be a whole number" }).min(0, { message: "birthdayPoints must be at least 0" }).max(100000, { message: "birthdayPoints must be at most 100,000" }).nullable().optional(),
  tiers: z.array(loyaltyTierSchema, { required_error: "tiers is required", invalid_type_error: "tiers must be an array" }).max(10, { message: "tiers must contain at most 10 entries" }).nullable().optional(),
});

/** Direct ListQueryDto routes (pagination + sort/search only). */
export const plainListQuerySchema = listQuerySchema({});
