import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { UnrecoverableError } from 'bullmq';
import { Repository } from 'typeorm';
import videosConfig from '../config/videos.config';
import { thumbnailKey } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VIDEO_FAILURE_REASON, VIDEO_STATUS } from '../videos/videos.constants';
import { InvalidMediaError } from './media.errors';
import { MediaProbeService } from './media-probe.service';
import { ThumbnailService } from './thumbnail.service';

export interface ProcessVideoOptions {
  /** True when a failure now would not be retried by the queue. */
  isLastAttempt: boolean;
}

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
    private readonly probeService: MediaProbeService,
    private readonly thumbnailService: ThumbnailService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Probes the stored original, stores a thumbnail and moves the video to
   * `ready`. Idempotent: anything not in `processing` is left untouched.
   * Invalid media marks the video `error` and throws `UnrecoverableError`
   * (no retry); other failures are rethrown for the queue backoff and, on the
   * last attempt, mark the video `error` as well.
   */
  async process(videoId: string, options: ProcessVideoOptions): Promise<void> {
    const video = await this.videos.findOneBy({ id: videoId });
    if (!video) {
      this.logger.warn(`Video ${videoId} no longer exists; skipping`);
      return;
    }
    if (video.status !== VIDEO_STATUS.PROCESSING) {
      this.logger.log(
        `Video ${videoId} is ${video.status}, not processing; skipping`,
      );
      return;
    }

    try {
      await this.extractAndStore(video);
    } catch (error) {
      if (error instanceof InvalidMediaError) {
        await this.markError(videoId, VIDEO_FAILURE_REASON.INVALID_MEDIA);
        throw new UnrecoverableError(error.message);
      }
      this.logger.error(
        `Processing video ${videoId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (options.isLastAttempt) {
        await this.markError(videoId, VIDEO_FAILURE_REASON.PROCESSING_FAILED);
      }
      throw error;
    }
  }

  private async extractAndStore(video: Video): Promise<void> {
    const url = await this.storage.presignGetUrl(video.storage_key, {
      ttl: this.config.streamUrlTtlSeconds,
      internal: true,
    });
    const metadata = await this.probeService.probe(url);
    const jpeg = await this.thumbnailService.generate(
      url,
      metadata.durationSeconds,
    );
    const key = thumbnailKey(video.id);
    await this.storage.putObject(key, jpeg, 'image/jpeg');

    await this.videos.update(
      { id: video.id, status: VIDEO_STATUS.PROCESSING },
      {
        status: VIDEO_STATUS.READY,
        failure_reason: null,
        thumbnail_key: key,
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        bitrate_bps: metadata.bitrateBps,
        format_name: metadata.formatName,
        processed_at: () => 'now()',
      },
    );
  }

  private async markError(videoId: string, reason: string): Promise<void> {
    await this.videos.update(
      { id: videoId, status: VIDEO_STATUS.PROCESSING },
      {
        status: VIDEO_STATUS.ERROR,
        failure_reason: reason,
        processed_at: () => 'now()',
      },
    );
  }
}
