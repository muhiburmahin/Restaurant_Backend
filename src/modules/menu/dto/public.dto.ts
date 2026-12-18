import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { MenuKind } from '@prisma/client';

// ------------------------------------------------------------------- public
export class PublicMenuQueryDto {
  @ApiPropertyOptional({ description: 'Menu slug, for example "dinner"' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  menu?: string;

  @ApiPropertyOptional({ enum: MenuKind })
  @IsOptional()
  @IsEnum(MenuKind, {
    message: 'kind must be one of DINE_IN, TAKEOUT, DELIVERY, TASTING, DRINKS, PRIVATE_DINING',
  })
  kind?: MenuKind;

  @ApiPropertyOptional({
    description:
      'Server-side text search over dish name, description, ingredients and slug (case-insensitive substring)',
    example: 'salmon',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  // Explicit type: string | string[] emits design:type Object, which
  // Swagger rendered as an empty allOf Object schema (round 12). The
  // comma-separated form is the documented wire format; repeated
  // parameters are also accepted by the Zod query schema.
  @ApiPropertyOptional({
    type: String,
    description:
      'Only dishes carrying ALL of these dietary tags. Comma-separated and/or repeated: VEGETARIAN, VEGAN, GLUTEN_FREE (gluten-free accepted), SPICY',
    example: 'VEGAN,GLUTEN_FREE',
  })
  @IsOptional()
  dietary?: string | string[];

  @ApiPropertyOptional({
    type: String,
    description:
      'Exclude dishes containing ANY of these allergens (denormalised list and normalised links, every severity). Comma-separated and/or repeated: NUTS, DAIRY, GLUTEN, SHELLFISH, EGG, SOY',
    example: 'NUTS,SHELLFISH',
  })
  @IsOptional()
  excludeAllergens?: string | string[];

  @ApiPropertyOptional({
    type: String,
    description:
      'signature=true keeps only signature dishes (isSignature or SIGNATURE badge); signature=false keeps only non-signature dishes',
    example: 'true',
  })
  @IsOptional()
  signature?: string | boolean;
}
