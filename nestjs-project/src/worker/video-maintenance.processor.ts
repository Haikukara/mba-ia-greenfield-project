import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { VIDEO_JOBS, VIDEO_MAINTENANCE_QUEUE } from '../queue/queue.constants';
import { VideoMaintenanceService } from './video-maintenance.service';

@Processor(VIDEO_MAINTENANCE_QUEUE)
export class VideoMaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoMaintenanceProcessor.name);

  constructor(private readonly maintenance: VideoMaintenanceService) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case VIDEO_JOBS.SWEEP_STUCK_VIDEOS: {
        const result = await this.maintenance.sweepStuckVideos();
        if (result.requeued || result.timedOut) {
          this.logger.log(
            `Sweep: ${result.requeued} requeued, ${result.timedOut} timed out`,
          );
        }
        return;
      }
      case VIDEO_JOBS.CLEANUP_ABANDONED_DRAFTS: {
        const removed = await this.maintenance.cleanupAbandonedDrafts();
        if (removed) this.logger.log(`Removed ${removed} abandoned drafts`);
        return;
      }
      default:
        throw new Error(`Unknown maintenance job: ${job.name}`);
    }
  }
}
