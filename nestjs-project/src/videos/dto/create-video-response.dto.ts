import { ApiProperty } from '@nestjs/swagger';
import { VIDEO_STATUS, type VideoStatus } from '../videos.constants';

export class UploadPartResponseDto {
  @ApiProperty({ example: 1, description: '1-based part number' })
  partNumber: number;

  @ApiProperty({
    description: 'Presigned PUT URL on the public storage endpoint',
  })
  url: string;
}

export class UploadInstructionsResponseDto {
  @ApiProperty({ description: 'S3 multipart upload id' })
  uploadId: string;

  @ApiProperty({
    example: 67108864,
    description: 'Size of every part but the last one',
  })
  partSizeBytes: number;

  @ApiProperty({ format: 'date-time', description: 'Presigned URLs expiry' })
  expiresAt: string;

  @ApiProperty({ type: [UploadPartResponseDto] })
  parts: UploadPartResponseDto[];
}

export class CreateVideoResponseDto {
  @ApiProperty({
    example: 'dQw4w9WgXcQ',
    description: '11-character public id',
  })
  publicId: string;

  @ApiProperty()
  title: string;

  @ApiProperty({
    enum: Object.values(VIDEO_STATUS),
    example: VIDEO_STATUS.DRAFT,
  })
  status: VideoStatus;

  @ApiProperty({ type: UploadInstructionsResponseDto })
  upload: UploadInstructionsResponseDto;
}
