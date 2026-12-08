import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { StorageUnavailableException } from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import {
  COMPLETED_JOB_RETENTION_SECONDS,
  FAILED_JOB_RETENTION_SECONDS,
  QUEUE_COMMAND_TIMEOUT_MS,
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';

export interface ProcessVideoJobData {
  videoId: string;
}

@Injectable()
export class VideoProcessingProducer {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /** Idempotent: the video id is the job id, so a live job is never duplicated. */
  async enqueue(videoId: string): Promise<void> {
    try {
      await this.withTimeout(
        this.queue.add(
          VIDEO_JOBS.PROCESS_VIDEO,
          { videoId },
          {
            jobId: videoId,
            attempts: this.config.processingAttempts,
            backoff: {
              type: 'exponential',
              delay: this.config.processingBackoffMs,
            },
            removeOnComplete: { age: COMPLETED_JOB_RETENTION_SECONDS },
            removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
          },
        ),
      );
    } catch {
      throw new StorageUnavailableException();
    }
  }

  /**
   * Re-enqueues a video whose previous job already finished (a finished job
   * with the same id would make `add` a no-op). Live jobs are left untouched.
   */
  async requeue(videoId: string): Promise<void> {
    try {
      const existing = await this.withTimeout(this.queue.getJob(videoId));
      if (existing) {
        const state = await existing.getState();
        if (state === 'completed' || state === 'failed') {
          await existing.remove();
        }
      }
    } catch {
      throw new StorageUnavailableException();
    }
    await this.enqueue(videoId);
  }

  /** With Redis down BullMQ commands wait on reconnects; bound the wait. */
  private async withTimeout<T>(operation: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Queue command timed out')),
        QUEUE_COMMAND_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
