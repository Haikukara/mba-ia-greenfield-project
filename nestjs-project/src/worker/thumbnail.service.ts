import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import videosConfig from '../config/videos.config';
import { MediaProcessingError } from './media.errors';
import {
  ProcessSpawnError,
  ProcessTimeoutError,
  runProcess,
  type RunProcessResult,
} from './process-runner';
import {
  FFMPEG_BIN,
  JPEG_MAGIC,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_POSITION_RATIO,
  THUMBNAIL_TIMEOUT_MS,
  THUMBNAIL_WIDTH,
} from './worker.constants';

@Injectable()
export class ThumbnailService {
  constructor(
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /** Frame position: 10% of the duration, never later than the configured cap. */
  captureSecond(durationSeconds: number | null): number {
    const tenth = (durationSeconds ?? 0) * THUMBNAIL_POSITION_RATIO;
    return Math.max(0, Math.min(tenth, this.config.thumbnailMaxSecond));
  }

  /** Extracts one JPEG frame (640 px wide) from a (presigned) URL or path. */
  async generate(
    source: string,
    durationSeconds: number | null,
  ): Promise<Buffer> {
    const second = this.captureSecond(durationSeconds).toFixed(3);
    let result: RunProcessResult;
    try {
      result = await runProcess(
        FFMPEG_BIN,
        [
          '-v',
          'error',
          '-ss',
          second,
          '-i',
          source,
          '-frames:v',
          '1',
          '-vf',
          `scale=${THUMBNAIL_WIDTH}:-2`,
          '-q:v',
          '3',
          '-f',
          'image2',
          'pipe:1',
        ],
        {
          timeoutMs: THUMBNAIL_TIMEOUT_MS,
          maxStdoutBytes: THUMBNAIL_MAX_BYTES,
        },
      );
    } catch (error) {
      if (
        error instanceof ProcessTimeoutError ||
        error instanceof ProcessSpawnError
      ) {
        throw new MediaProcessingError(error.message);
      }
      throw error;
    }

    if (
      result.code !== 0 ||
      result.truncated ||
      result.stdout.length < JPEG_MAGIC.length ||
      !result.stdout.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)
    ) {
      throw new MediaProcessingError(
        `ffmpeg did not produce a thumbnail (exit ${result.code}): ${result.stderr.trim()}`,
      );
    }
    return result.stdout;
  }
}
