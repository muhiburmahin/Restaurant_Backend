import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../public-content/public-content-response.dto';

/**
 * Media response DTOs (round 24D) — OpenAPI documentation of
 * MediaService.present (UploadAsset row minus publicId, the storage
 * key, plus publicUrl). Documentation only. The file bytes are the
 * ApiFileDownloadResponse route.
 */

const TS = '2026-12-18T00:00:00.000Z';

/** data of POST /admin/media/upload (201) and list items. */
export class MediaAssetResponseDto {
  @ApiProperty({ format: 'uuid', example: '3f6b2c1e-0000-4000-8000-000000000000' }) id!: string;
  @ApiProperty({ format: 'uri-reference', example: '/api/v1/public/media/3f6b2c1e-0000-4000-8000-000000000000/file' }) url!: string;
  @ApiProperty({ example: 'hero.jpg' }) fileName!: string;
  @ApiProperty({ example: 'image/jpeg', description: 'Sniffed from magic bytes, never the client Content-Type' }) mimeType!: string;
  @ApiProperty({ type: 'integer', example: 248120 }) sizeBytes!: number;
  @ApiProperty({ type: 'string', nullable: true }) altText!: string | null;
  @ApiProperty({ type: 'string', nullable: true }) credit!: string | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Uploader user id' }) uploadedById!: string | null;
  @ApiProperty({ format: 'date-time', example: TS }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'Always null in list/upload views (soft-deleted assets are excluded)' }) deletedAt!: string | null;
  @ApiProperty({ format: 'uri-reference', example: '/api/v1/public/media/3f6b2c1e-0000-4000-8000-000000000000/file', description: 'Public serving route for the file bytes' }) publicUrl!: string;
}

/** data of GET /admin/media (private assets excluded). */
export class MediaListResponseDto {
  @ApiProperty({ type: [MediaAssetResponseDto] }) items!: MediaAssetResponseDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

/** data of DELETE /admin/media/:id. */
export class DeleteMediaResponseDto {
  @ApiProperty({ enum: [true], example: true }) deleted!: true;
  @ApiProperty({ format: 'uuid', example: '3f6b2c1e-0000-4000-8000-000000000000' }) id!: string;
  @ApiProperty({ example: true, description: 'False when the record was soft-deleted but file removal failed' }) fileRemoved!: boolean;
}
