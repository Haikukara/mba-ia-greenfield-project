import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue, Worker } from 'bullmq';
import { randomUUID } from 'node:crypto';
import queueConfig from '../config/queue.config';
import videosConfig from '../config/videos.config';
import { VIDEO_JOBS, VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { VideoProcessingProducer } from './video-processing.producer';

const createModule = (): Promise<TestingModule> =>
  Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        load: [queueConfig, videosConfig],
      }),
      QueueModule,
    ],
    providers: [VideoProcessingProducer],
  }).compile();

describe('VideoProcessingProducer (integration, real Redis)', () => {
  let moduleRef: TestingModule;
  let producer: VideoProcessingProducer;
  let queue: Queue;
  const createdIds: string[] = [];

  const newVideoId = (): string => {
    const id = randomUUID();
    createdIds.push(id);
    return id;
  };

  beforeAll(async () => {
    moduleRef = await createModule();
    producer = moduleRef.get(VideoProcessingProducer);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    for (const id of createdIds) {
      await (await queue.getJob(id))?.remove().catch(() => undefined);
    }
    await moduleRef.close();
  });

  it('keeps a single job when the same video is enqueued twice', async () => {
    const videoId = newVideoId();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    const jobs = (await queue.getJobs(['waiting', 'delayed', 'active'])).filter(
      (job) => job.id === videoId,
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe(VIDEO_JOBS.PROCESS_VIDEO);
    expect(jobs[0].data).toEqual({ videoId });
  });

  it('applies the retry and exponential backoff options', async () => {
    const videoId = newVideoId();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job?.opts.attempts).toBe(3);
    expect(job?.opts.backoff).toEqual({ type: 'exponential', delay: 5000 });
  });

  it('requeues a failed job under the same job id', async () => {
    const videoId = newVideoId();
    const config = moduleRef.get<{ processingAttempts: number }>(
      videosConfig.KEY,
    );
    const originalAttempts = config.processingAttempts;
    config.processingAttempts = 1;
    await producer.enqueue(videoId);
    config.processingAttempts = originalAttempts;

    const worker = new Worker(
      VIDEO_PROCESSING_QUEUE,
      (job) =>
        job.id === videoId
          ? Promise.reject(new Error('boom'))
          : Promise.resolve(),
      {
        connection: {
          host: process.env.REDIS_HOST ?? 'redis',
          port: Number(process.env.REDIS_PORT ?? 6379),
        },
      },
    );
    await new Promise<void>((resolve) =>
      worker.on('failed', (job) => job?.id === videoId && resolve()),
    );
    await worker.close();
    expect(await (await queue.getJob(videoId))?.getState()).toBe('failed');

    await producer.requeue(videoId);

    const job = await queue.getJob(videoId);
    expect(job?.id).toBe(videoId);
    expect(await job?.getState()).toBe('waiting');
  });
});
