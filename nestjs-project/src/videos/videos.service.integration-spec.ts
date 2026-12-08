import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import {
  InvalidVideoStateException,
  UnsupportedVideoTypeException,
  UploadSizeMismatchException,
  VideoNotReadyException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VIDEO_STATUS } from './videos.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const MiB = 1024 * 1024;

describe('VideosService (integration: Postgres + storage + Redis)', () => {
  const originalEnv = { ...process.env };
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let storage: StorageService;
  let queue: Queue;
  let userId: string;
  const createdVideoIds: string[] = [];

  beforeAll(async () => {
    // The container cannot reach the browser-facing endpoint.
    process.env.STORAGE_PUBLIC_ENDPOINT = process.env.STORAGE_ENDPOINT;
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, videosConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(
            [User, Channel, RefreshToken, VerificationToken, Video],
            { synchronize: false },
          ).options,
        ),
        VideosModule,
      ],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideosService);
    storage = moduleRef.get(StorageService);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: `${randomUUID()}@example.com`, password: 'hash' });
    await moduleRef
      .get(ChannelsService)
      .createChannel(user.id, `${randomUUID().slice(0, 8)}@example.com`);
    userId = user.id;
  });

  afterAll(async () => {
    for (const id of createdVideoIds) {
      await (await queue.getJob(id))?.remove().catch(() => undefined);
      await storage.deleteByPrefix(`videos/${id}/`);
    }
    await cleanAllTables(dataSource);
    await moduleRef.close();
    process.env = originalEnv;
  });

  const draft = async (sizeBytes: number) => {
    const result = await service.createDraft(userId, {
      title: 'Integration video',
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes,
    });
    createdVideoIds.push(result.video.id);
    return result;
  };

  const uploadSinglePart = async (
    url: string,
    bytes: number,
  ): Promise<string> => {
    const response = await fetch(url, {
      method: 'PUT',
      body: randomBytes(bytes),
    });
    expect(response.status).toBe(200);
    return response.headers.get('etag')!;
  };

  it('creates a draft with 3 presigned parts for 150 MiB', async () => {
    const { video, upload } = await draft(150 * MiB);

    expect(video.status).toBe(VIDEO_STATUS.DRAFT);
    expect(video.public_id).toHaveLength(11);
    expect(upload.parts).toHaveLength(3);
    expect(upload.partSizeBytes).toBe(64 * MiB);
    await storage.abortMultipartUpload(video.storage_key, upload.uploadId);
  });

  it('rejects an unsupported type and an oversized video', async () => {
    await expect(
      service.createDraft(userId, {
        title: 't',
        filename: 'a.avi',
        contentType: 'video/avi',
        sizeBytes: 10,
      }),
    ).rejects.toBeInstanceOf(UnsupportedVideoTypeException);
    await expect(
      service.createDraft(userId, {
        title: 't',
        filename: 'a.mp4',
        contentType: 'video/mp4',
        sizeBytes: 10737418881,
      }),
    ).rejects.toBeInstanceOf(VideoTooLargeException);
  });

  it('completes an upload: processing, upload_id cleared, job enqueued', async () => {
    const { video, upload } = await draft(2048);
    const etag = await uploadSinglePart(upload.parts[0].url, 2048);

    const completed = await service.completeUpload(userId, video.public_id, [
      { partNumber: 1, etag },
    ]);

    expect(completed.status).toBe(VIDEO_STATUS.PROCESSING);
    expect(completed.upload_id).toBeNull();
    expect(completed.processing_started_at).toBeInstanceOf(Date);
    const job = await queue.getJob(video.id);
    expect(job?.name).toBe('process-video');
    expect(job?.data).toEqual({ videoId: video.id });
  });

  it('enqueues a single job when completed twice concurrently', async () => {
    const { video, upload } = await draft(2048);
    const etag = await uploadSinglePart(upload.parts[0].url, 2048);
    const parts = [{ partNumber: 1, etag }];

    const results = await Promise.allSettled([
      service.completeUpload(userId, video.public_id, parts),
      service.completeUpload(userId, video.public_id, parts),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(InvalidVideoStateException);
    const jobs = (await queue.getJobs(['waiting', 'delayed', 'active'])).filter(
      (j) => j.id === video.id,
    );
    expect(jobs).toHaveLength(1);
  });

  it('rejects a stored size different from the declared one and stays draft', async () => {
    const { video, upload } = await draft(4096);
    const etag = await uploadSinglePart(upload.parts[0].url, 1024);

    await expect(
      service.completeUpload(userId, video.public_id, [
        { partNumber: 1, etag },
      ]),
    ).rejects.toBeInstanceOf(UploadSizeMismatchException);

    const persisted = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(persisted.status).toBe(VIDEO_STATUS.DRAFT);
  });

  it('refuses stream for a processing video and signs it once ready', async () => {
    const { video, upload } = await draft(2048);
    const etag = await uploadSinglePart(upload.parts[0].url, 2048);
    await service.completeUpload(userId, video.public_id, [
      { partNumber: 1, etag },
    ]);

    await expect(
      service.resolveStreamUrl(video.public_id),
    ).rejects.toBeInstanceOf(VideoNotReadyException);

    await dataSource
      .getRepository(Video)
      .update({ id: video.id }, { status: VIDEO_STATUS.READY });
    const url = await service.resolveStreamUrl(video.public_id);
    const response = await fetch(url, { headers: { Range: 'bytes=0-9' } });
    await response.arrayBuffer();
    expect(response.status).toBe(206);
  });
});
