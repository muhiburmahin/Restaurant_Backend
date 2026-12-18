import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Query,
  StreamableFile,
  UploadedFile as UploadedFileParam,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ApiCreatedTypedEnvelopeResponse, ApiErrorEnvelopeResponses, ApiFileDownloadResponse, ApiOkTypedEnvelopeResponse } from '../../common/decorators/api-envelope.decorator';
import { DeleteMediaResponseDto, MediaAssetResponseDto, MediaListResponseDto } from './media-response.dto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { AuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { ListQueryDto } from '../../common/dto/list-query.dto';
import { MediaService, safeDownloadFileName, type UploadedFile } from './media.service';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe';
import { idParamSchema } from '../../common/validation/zod-helpers';
import {
  plainListQuerySchema,
  uploadMediaSchema,
} from './media.validation';

class UploadMediaDto {
  @ApiPropertyOptional({ description: 'Alt text for accessibility' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  altText?: string;

  @ApiPropertyOptional({ description: 'Photographer/source credit' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  credit?: string;
}

/**
 * Hard cap at the interceptor (10 MB, the MAX_UPLOAD_MB default); the
 * service re-checks against the configured MAX_UPLOAD_MB and sniffs
 * the real mime type from magic bytes.
 */
const INTERCEPTOR_MAX_BYTES = 10 * 1024 * 1024;

@ApiTags('admin-media')
@ApiBearerAuth()
@ApiErrorEnvelopeResponses()
@Controller('admin/media')
export class AdminMediaController {
  constructor(private readonly service: MediaService) {}

  @RequirePermissions('uploads.create')
  @ApiCreatedTypedEnvelopeResponse(MediaAssetResponseDto)
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      // Bound every multipart dimension, not just file size: unbounded
      // field/part counts are a memory/CPU sink in the parser.
      limits: {
        fileSize: INTERCEPTOR_MAX_BYTES,
        files: 1,
        fields: 10,
        parts: 12,
        fieldSize: 4096,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        altText: { type: 'string', example: 'Charred octopus on a ceramic plate' },
        credit: { type: 'string', example: 'Photo by Jordan Lee' },
      },
      required: ['file'],
    },
  })
  @ApiOperation({
    summary: 'Upload an image/PDF (mime sniffed, size capped, local storage)',
  })
  upload(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFileParam() file: UploadedFile | undefined,
    @Body(new ZodValidationPipe(uploadMediaSchema)) dto: UploadMediaDto,
  ) {
    return this.service.upload(file, dto, user.id);
  }

  @RequirePermissions('content.read')
  @ApiOkTypedEnvelopeResponse(MediaListResponseDto)
  @Get()
  @ApiOperation({ summary: 'List uploaded media assets' })
  // Round 29A: parameter examples for OpenAPI/Swagger UI only (schema, enum and required still come from the DTO/@Param; values mirror the Zod query/param schemas).
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  list(@Query(new ZodValidationPipe(plainListQuerySchema)) query: ListQueryDto) {
    return this.service.list(query);
  }

  @RequirePermissions('content.manage')
  @ApiOkTypedEnvelopeResponse(DeleteMediaResponseDto)
  @Delete(':id')
  @ApiOperation({ summary: 'Delete a media asset (file removed, record soft-deleted)' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.service.delete(id, user.id);
  }
}

/**
 * Public file serving for uploaded assets. main.ts registers no static
 * /uploads route, so assets are served here by id (soft-deleted assets
 * 404). StreamableFile bypasses the JSON envelope interceptor.
 */
@ApiTags('public-media')
@ApiErrorEnvelopeResponses()
@Controller('public/media')
export class PublicMediaController {
  constructor(private readonly service: MediaService) {}

  @Public()
  @ApiFileDownloadResponse()
  @Get(':id/file')
  @Header('Cache-Control', 'public, max-age=3600') // bounded so a deleted asset ages out of caches
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  @ApiOperation({ summary: 'Serve an uploaded media file by asset id' })
  @ApiParam({ name: 'id', example: 'clx1a2b3c0000abcd1234efgh' })
  async getFile(@Param('id', new ZodValidationPipe(idParamSchema)) id: string): Promise<StreamableFile> {
    const { buffer, mimeType, fileName } = await this.service.getPublicFile(id);
    // Round 17B: also strips control + unicode bidi-override characters
    // (extension spoofing in download UIs), not just quotes/CRLF.
    const safeName = safeDownloadFileName(fileName);
    // PDFs download as attachments (no inline script execution surface);
    // images render inline. RFC 5987 filename for non-ASCII names.
    const disposition = mimeType === 'application/pdf' ? 'attachment' : 'inline';
    return new StreamableFile(buffer, {
      type: mimeType,
      disposition:
        `${disposition}; filename="${safeName.replace(/[^\x20-\x7E]/g, '_')}"; `
        + `filename*=UTF-8''${encodeURIComponent(safeName)}`,
    });
  }
}
