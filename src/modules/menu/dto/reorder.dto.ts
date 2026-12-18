import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

// ------------------------------------------------------------------ reorder
export class ReorderEntryDto {
  @ApiProperty({ example: 'clx1a2b3c0000abcd1234efgh' })
  @IsString()
  @MinLength(1, { message: 'id is required' })
  @MaxLength(60)
  id!: string;

  @ApiProperty({ type: 'integer', minimum: 0, maximum: 1000000, example: 0 })
  @IsInt({ message: 'sortOrder must be a whole number' })
  @Min(0, { message: 'sortOrder must be at least 0' }) @Max(1000000, { message: 'sortOrder must be at most 1,000,000' })
  sortOrder!: number;
}

export class ReorderDto {
  @ApiProperty({ example: [{ id: 'clx1a2b3c0000abcd1234efgh', sortOrder: 0 }, { id: 'clx1a2b3c0001abcd1234efgh', sortOrder: 1 }], type: [ReorderEntryDto] })
  @IsArray({ message: 'items must be an array of {id, sortOrder}' })
  // Reorder runs one update per entry in a transaction; cap the batch
  // (a menu section/category list is far below this) so a single
  // request cannot hold a transaction open over thousands of updates.
  @ArrayMaxSize(500, { message: 'items must contain at most 500 entries; reorder in batches' })
  @ValidateNested({ each: true })
  @Type(() => ReorderEntryDto)
  items!: ReorderEntryDto[];
}
