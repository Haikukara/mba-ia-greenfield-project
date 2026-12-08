import { Transform } from 'class-transformer';
import { IsInt, IsString, Length, Min } from 'class-validator';
import { VIDEO_TITLE_MAX_LENGTH } from '../videos.constants';

export class CreateVideoDto {
  /** Video title, 1 to 100 characters (trimmed). */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(1, VIDEO_TITLE_MAX_LENGTH)
  title: string;

  /** Original file name. */
  @IsString()
  @Length(1, 255)
  filename: string;

  /** MIME type; one of video/mp4, video/quicktime, video/webm, video/x-matroska. */
  @IsString()
  contentType: string;

  /** Declared file size in bytes (max 10 GiB, enforced by the service). */
  @IsInt()
  @Min(1)
  sizeBytes: number;
}
