import {
  Body,
  Controller,
  HttpCode,
  Get,
  Header,
  HttpStatus,
  Param,
  Post,
  Redirect,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { Public } from '../auth/decorators/public.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Pre-register a video and open its upload',
    description:
      'Creates the video as a draft in the caller channel and opens an S3 multipart upload. The response carries presigned PUT URLs: the client uploads each part straight to the storage (never through the API) and keeps every ETag to complete the upload afterwards.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created with presigned upload parts',
    type: CreateVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'Unsupported content type or declared size above the limit',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage unavailable',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    const { video, upload } = await this.videosService.createDraft(
      user.sub,
      dto,
    );
    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      upload: {
        uploadId: upload.uploadId,
        partSizeBytes: upload.partSizeBytes,
        expiresAt: upload.expiresAt.toISOString(),
        parts: upload.parts,
      },
    };
  }

  @Post(':publicId/upload-completions')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the video upload',
    description:
      'Completes the S3 multipart upload with the ETags collected by the client, verifies the stored object size and moves the video to processing, enqueueing the processing job.',
  })
  @ApiParam({ name: 'publicId', description: '11-char public video id' })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; the video is being processed',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found for the caller channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not a draft (upload already completed)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'Parts incomplete/invalid or stored size differs from declared',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage or queue unavailable',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.videosService.completeUpload(
      user.sub,
      publicId,
      dto.parts,
    );
    return { publicId: video.public_id, status: video.status };
  }

  @Get(':publicId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a video of the caller channel',
    description:
      'Returns status, failure reason and the metadata extracted by the worker, so the owner can follow the processing.',
  })
  @ApiParam({ name: 'publicId', description: '11-char public video id' })
  @ApiResponse({
    status: 200,
    description: 'Video found',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found for the caller channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    const video = await this.videosService.findOwned(user.sub, publicId);
    return VideoResponseDto.fromEntity(video);
  }

  @Public()
  @Get(':publicId/stream')
  @Redirect()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Stream a ready video',
    description:
      'Anonymous in Phase 03. Redirects (302) to a short-lived presigned storage URL that serves the video with HTTP Range (206); the API never carries the bytes.',
  })
  @ApiParam({ name: 'publicId', description: '11-char public video id' })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the presigned storage URL (Location header)',
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready yet',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async stream(
    @Param('publicId') publicId: string,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.videosService.resolveStreamUrl(publicId);
    return { url, statusCode: HttpStatus.FOUND };
  }

  @Public()
  @Get(':publicId/download')
  @Redirect()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Download a ready video',
    description:
      'Anonymous in Phase 03. Redirects (302) to a short-lived presigned storage URL that forces an attachment download with the original filename; the API never carries the bytes.',
  })
  @ApiParam({ name: 'publicId', description: '11-char public video id' })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the presigned storage URL (Location header)',
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready yet',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async download(
    @Param('publicId') publicId: string,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.videosService.resolveDownloadUrl(publicId);
    return { url, statusCode: HttpStatus.FOUND };
  }

  @Public()
  @Get(':publicId/thumbnail')
  @Redirect()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Get the thumbnail of a ready video',
    description:
      'Anonymous in Phase 03. Redirects (302) to a short-lived presigned storage URL of the generated JPEG, so the bucket stays private.',
  })
  @ApiParam({ name: 'publicId', description: '11-char public video id' })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the presigned storage URL (Location header)',
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or without thumbnail',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready yet',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async thumbnail(
    @Param('publicId') publicId: string,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.videosService.resolveThumbnailUrl(publicId);
    return { url, statusCode: HttpStatus.FOUND };
  }
}
