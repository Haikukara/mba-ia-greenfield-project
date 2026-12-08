import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import videosConfig from '../config/videos.config';
import { videoPrefix } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { VIDEO_FAILURE_REASON, VIDEO_STATUS } from '../videos/videos.constants';

export interface SweepResult {
  requeued: number;
  timedOut: number;
}

@Injectable()
export class VideoMaintenanceService {
  private readonly logger = new Logger(VideoMaintenanceService.name);

  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
    private readonly producer: VideoProcessingProducer,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Videos stuck in `processing` (lost job, crashed worker, enqueue that
   * failed after the DB update) are re-enqueued up to `maxReprocess` times and
   * then marked `error` / `PROCESSING_TIMEOUT`.
   */
  async sweepStuckVideos(): Promise<SweepResult> {
    const stuck = await this.videos
      .createQueryBuilder('video')
      .where('video.status = :status', { status: VIDEO_STATUS.PROCESSING })
      .andWhere('video.updated_at < now() - make_interval(mins => :minutes)', {
        minutes: this.config.stuckAfterMinutes,
      })
      .getMany();

    const result: SweepResult = { requeued: 0, timedOut: 0 };
    for (const video of stuck) {
      try {
        if (video.reprocess_count >= this.config.maxReprocess) {
          const update = await this.videos.update(
            { id: video.id, status: VIDEO_STATUS.PROCESSING },
            {
              status: VIDEO_STATUS.ERROR,
              failure_reason: VIDEO_FAILURE_REASON.PROCESSING_TIMEOUT,
              processed_at: () => 'now()',
            },
          );
          if (update.affected) result.timedOut += 1;
          continue;
        }
        const update = await this.videos.update(
          { id: video.id, status: VIDEO_STATUS.PROCESSING },
          { reprocess_count: () => 'reprocess_count + 1' },
        );
        if (!update.affected) continue;
        await this.producer.requeue(video.id);
        result.requeued += 1;
      } catch (error) {
        this.logger.error(
          `Sweeping video ${video.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return result;
  }

  /**
   * Drafts older than `draftAbandonAfterHours` never finished their upload:
   * abort the multipart upload, delete leftovers and remove the row.
   */
  async cleanupAbandonedDrafts(): Promise<number> {
    const abandoned = await this.videos
      .createQueryBuilder('video')
      .where('video.status = :status', { status: VIDEO_STATUS.DRAFT })
      .andWhere('video.created_at < now() - make_interval(hours => :hours)', {
        hours: this.config.draftAbandonAfterHours,
      })
      .getMany();

    let removed = 0;
    for (const video of abandoned) {
      try {
        if (video.upload_id) {
          // false (NoSuchUpload) means it is already gone: not an error.
          await this.storage.abortMultipartUpload(
            video.storage_key,
            video.upload_id,
          );
        }
        await this.storage.deleteByPrefix(videoPrefix(video.id));
        const deleted = await this.videos.delete({
          id: video.id,
          status: VIDEO_STATUS.DRAFT,
        });
        if (deleted.affected) removed += 1;
      } catch (error) {
        this.logger.error(
          `Cleaning draft ${video.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return removed;
  }
}
