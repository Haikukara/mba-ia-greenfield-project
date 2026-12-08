import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export const MAX_UPLOAD_PARTS = 10000;

export class CompletedPartDto {
  /** Part number, starting at 1, as returned in the upload instructions. */
  @IsInt()
  @Min(1)
  @Max(MAX_UPLOAD_PARTS)
  partNumber: number;

  /** ETag header returned by the storage when the part was uploaded. */
  @IsString()
  @MinLength(1)
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part with its ETag. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_UPLOAD_PARTS)
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
