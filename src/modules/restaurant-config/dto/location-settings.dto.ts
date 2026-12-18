import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

// ---------------------------------------------------------- location settings
export class UpdateLocationSettingsDto {
  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3-letter ISO code (for example "USD")' })
  currency?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  orderingEnabled?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  orderingPaused?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  pickupEnabled?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  deliveryEnabled?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  reservationsEnabled?: boolean;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 395 })
  @IsOptional()
  @IsInt({ message: 'deliveryFeeCents must be a whole number of cents' })
  @Min(0, { message: 'deliveryFeeCents must be at least $0.00' }) @Max(1000000, { message: 'deliveryFeeCents must be at most $10,000.00' })
  deliveryFeeCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 2000 })
  @IsOptional()
  @IsInt({ message: 'deliveryMinimumCents must be a whole number of cents' })
  @Min(0, { message: 'deliveryMinimumCents must be at least $0.00' }) @Max(1000000, { message: 'deliveryMinimumCents must be at most $10,000.00' })
  deliveryMinimumCents?: number;

  @ApiPropertyOptional({ type: 'number', minimum: 0, maximum: 200, nullable: true, example: 5 })
  @IsOptional()
  @IsNumber({}, { message: 'deliveryRadiusMiles must be a number' })
  @Min(0, { message: 'deliveryRadiusMiles must be at least 0' })
  @Max(200, { message: 'deliveryRadiusMiles must be at most 200' })
  deliveryRadiusMiles?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 600, nullable: true, example: 45 })
  @IsOptional()
  @IsInt({ message: 'deliveryEtaMinutes must be a whole number' })
  @Min(0, { message: 'deliveryEtaMinutes must be at least 0' })
  @Max(600, { message: 'deliveryEtaMinutes must be at most 600' })
  deliveryEtaMinutes?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, nullable: true, example: 6000 })
  @IsOptional()
  @IsInt({ message: 'freeDeliveryThresholdCents must be a whole number of cents' })
  @Min(0, { message: 'freeDeliveryThresholdCents must be at least $0.00' }) @Max(1000000, { message: 'freeDeliveryThresholdCents must be at most $10,000.00' })
  freeDeliveryThresholdCents?: number | null;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 600, example: 25 })
  @IsOptional()
  @IsInt({ message: 'prepMinutesDefault must be a whole number' })
  @Min(0, { message: 'prepMinutesDefault must be at least 0' })
  @Max(600, { message: 'prepMinutesDefault must be at most 600' })
  prepMinutesDefault?: number;

  @ApiPropertyOptional({ type: 'array', items: { type: 'integer', minimum: 0, maximum: 100 }, maxItems: 20, example: [15, 18, 20] })
  @IsOptional()
  @IsArray({ message: 'tipOptionsPercent must be an array of whole percentages' })
  @IsInt({ each: true, message: 'each tip option must be a whole percentage' })
  @Min(0, { each: true, message: 'each tip option must be at least 0' })
  @Max(100, { each: true, message: 'each tip option must be at most 100' }) @ArrayMaxSize(20)
  tipOptionsPercent?: number[];

  @ApiPropertyOptional({ type: 'number', minimum: 0, maximum: 100, example: 25 })
  @IsOptional()
  @IsNumber({}, { message: 'commissionRatePercent must be a number' })
  @Min(0, { message: 'commissionRatePercent must be at least 0' })
  @Max(100, { message: 'commissionRatePercent must be at most 100' })
  commissionRatePercent?: number;

  @ApiPropertyOptional({ type: 'number', minimum: 0, maximum: 100, example: 2.9 })
  @IsOptional()
  @IsNumber({}, { message: 'cardFeePercent must be a number' })
  @Min(0, { message: 'cardFeePercent must be at least 0' })
  @Max(100, { message: 'cardFeePercent must be at most 100' })
  cardFeePercent?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 1000000, example: 30 })
  @IsOptional()
  @IsInt({ message: 'cardFeeFixedCents must be a whole number of cents' })
  @Min(0, { message: 'cardFeeFixedCents must be at least $0.00' }) @Max(1000000, { message: 'cardFeeFixedCents must be at most $10,000.00' })
  cardFeeFixedCents?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000000000, example: 3, description: 'Optimistic concurrency: version you loaded' })
  @IsOptional()
  @IsInt({ message: 'version must be a whole number' })
  @Min(1, { message: 'version must be at least 1' }) @Max(1000000000, { message: 'version must be at most 1,000,000,000' })
  version?: number;
}
