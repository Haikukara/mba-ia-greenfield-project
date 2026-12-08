import { ApiProperty } from '@nestjs/swagger';
import { VIDEO_STATUS, type VideoStatus } from '../videos.constants';

export class CompleteUploadResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty({
    enum: Object.values(VIDEO_STATUS),
    example: VIDEO_STATUS.PROCESSING,
  })
  status: VideoStatus;
}
