import { ApiProperty } from '@nestjs/swagger';
import { VIDEO_STATUS, type VideoStatus } from '../videos.constants';
import type { Video } from '../entities/video.entity';

export class VideoResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty({ example: 'My first video' })
  title: string;

  @ApiProperty({ enum: Object.values(VIDEO_STATUS) })
  status: VideoStatus;

  @ApiProperty({ type: String, nullable: true, example: 'INVALID_MEDIA' })
  failureReason: string | null;

  @ApiProperty({ example: 'holidays.mp4' })
  originalFilename: string;

  @ApiProperty({ example: 'video/mp4' })
  contentType: string;

  @ApiProperty({ example: 157286400 })
  sizeBytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 61.5 })
  durationSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audioCodec: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 4500000 })
  bitrateBps: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'mov,mp4,m4a,3gp' })
  formatName: string | null;

  @ApiProperty({ example: true })
  hasThumbnail: boolean;

  @ApiProperty({ example: '2026-12-07T00:19:00.000Z' })
  createdAt: string;

  @ApiProperty({ example: '2026-12-07T00:19:00.000Z' })
  updatedAt: string;

  static fromEntity(video: Video): VideoResponseDto {
    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      failureReason: video.failure_reason ?? null,
      originalFilename: video.original_filename,
      contentType: video.content_type,
      sizeBytes: video.size_bytes,
      durationSeconds: video.duration_seconds ?? null,
      width: video.width ?? null,
      height: video.height ?? null,
      videoCodec: video.video_codec ?? null,
      audioCodec: video.audio_codec ?? null,
      bitrateBps: video.bitrate_bps ?? null,
      formatName: video.format_name ?? null,
      hasThumbnail: !!video.thumbnail_key,
      createdAt: video.created_at.toISOString(),
      updatedAt: video.updated_at.toISOString(),
    };
  }
}
