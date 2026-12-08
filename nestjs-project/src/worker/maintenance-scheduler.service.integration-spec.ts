import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import videosConfig from '../config/videos.config';
import { QueueModule } from '../queue/queue.module';
import {
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_SCHEDULERS,
} from '../queue/queue.constants';
import { MaintenanceSchedulerService } from './maintenance-scheduler.service';

describe('MaintenanceSchedulerService (integration, real Redis)', () => {
  let moduleRef: TestingModule;
  let queue: Queue;
  let service: MaintenanceSchedulerService;

  const clear = async () => {
    await queue.removeJobScheduler(VIDEO_SCHEDULERS.SWEEP);
    await queue.removeJobScheduler(VIDEO_SCHEDULERS.DRAFT_CLEANUP);
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, videosConfig],
        }),
        QueueModule,
      ],
      providers: [MaintenanceSchedulerService],
    }).compile();
    await moduleRef.init();
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_MAINTENANCE_QUEUE));
    service = moduleRef.get(MaintenanceSchedulerService);
  });

  beforeEach(clear);

  afterAll(async () => {
    await clear();
    await moduleRef.close();
  });

  it('should register exactly two schedulers, even when registered twice', async () => {
    await service.register();
    await service.register();

    const schedulers = await queue.getJobSchedulers();
    expect(schedulers.map((s) => s.key).sort()).toEqual(
      [VIDEO_SCHEDULERS.DRAFT_CLEANUP, VIDEO_SCHEDULERS.SWEEP].sort(),
    );
    const sweep = schedulers.find((s) => s.key === VIDEO_SCHEDULERS.SWEEP);
    expect(sweep?.name).toBe('sweep-stuck-videos');
    expect(sweep?.every).toBe(videosConfig().maintenanceIntervalMs);
  });
});
