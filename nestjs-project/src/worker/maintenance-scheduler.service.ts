import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import videosConfig from '../config/videos.config';
import {
  VIDEO_JOBS,
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_SCHEDULERS,
} from '../queue/queue.constants';

/** Registers the recurring maintenance jobs; upserting is idempotent. */
@Injectable()
export class MaintenanceSchedulerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MaintenanceSchedulerService.name);

  constructor(
    @InjectQueue(VIDEO_MAINTENANCE_QUEUE) private readonly queue: Queue,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.register();
  }

  async register(): Promise<void> {
    const every = this.config.maintenanceIntervalMs;
    await this.queue.upsertJobScheduler(
      VIDEO_SCHEDULERS.SWEEP,
      { every },
      { name: VIDEO_JOBS.SWEEP_STUCK_VIDEOS },
    );
    await this.queue.upsertJobScheduler(
      VIDEO_SCHEDULERS.DRAFT_CLEANUP,
      { every },
      { name: VIDEO_JOBS.CLEANUP_ABANDONED_DRAFTS },
    );
    this.logger.log(`Maintenance schedulers registered (every ${every} ms)`);
  }
}
