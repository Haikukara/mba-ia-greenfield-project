import { getQueueToken } from '@nestjs/bullmq';
import { ListMultipartUploadsCommand, type S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { ChannelsModule } from '../channels/channels.module';
import { ChannelsService } from '../channels/channels.service';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { QueueModule } from '../queue/queue.module';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { originalKey } from '../storage/storage.constants';
import { S3_INTERNAL_CLIENT } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { VIDEO_STATUS } from '../videos/videos.constants';
import { VideoMaintenanceService } from './video-maintenance.service';

describe('VideoMaintenanceService (integration: Postgres + Redis + storage)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideoMaintenanceService;
  let storage: StorageService;
  let s3: S3Client;
  let queue: Queue;
  let bucket: string;
  let channelId: string;
  const videoIds: string[] = [];

  beforeAll(async () => {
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
        TypeOrmModule.forFeature([Video]),
        ChannelsModule,
        StorageModule,
        QueueModule,
      ],
      providers: [VideoMaintenanceService, VideoProcessingProducer],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideoMaintenanceService);
    storage = moduleRef.get(StorageService);
    s3 = moduleRef.get<S3Client>(S3_INTERNAL_CLIENT);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    bucket = moduleRef.get(storageConfig.KEY).bucket;
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: `${randomUUID()}@example.com`, password: 'hash' });
    const channel = await moduleRef
      .get(ChannelsService)
      .createChannel(user.id, `${randomUUID().slice(0, 8)}@example.com`);
    channelId = channel.id;
  });

  afterAll(async () => {
    for (const id of videoIds) {
      await (await queue.getJob(id))?.remove().catch(() => undefined);
      await storage.deleteByPrefix(`videos/${id}/`);
    }
    await cleanAllTables(dataSource);
    await moduleRef.close();
  });

  const makeVideo = async (
    status: string,
    overrides: Partial<Video> = {},
  ): Promise<Video> => {
    const id = randomUUID();
    videoIds.push(id);
    return dataSource.getRepository(Video).save({
      id,
      public_id: id.replace(/-/g, '').slice(0, 11),
      channel_id: channelId,
      title: 'Maintenance video',
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 1000,
      status,
      storage_key: originalKey(id, 'mp4'),
      ...overrides,
    } as Video);
  };

  const age = (
    id: string,
    column: 'updated_at' | 'created_at',
    hours: number,
  ) =>
    dataSource.query(
      `UPDATE videos SET ${column} = now() - make_interval(hours => $1) WHERE id = $2`,
      [hours, id],
    );

  const reload = (id: string) =>
    dataSource.getRepository(Video).findOneBy({ id });

  const openUploadIds = async (key: string): Promise<string[]> => {
    const listing = await s3.send(
      new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: key }),
    );
    return (listing.Uploads ?? []).map((u) => u.UploadId as string);
  };

  describe('sweepStuckVideos', () => {
    it('should requeue a stuck video and count the reprocess', async () => {
      const video = await makeVideo(VIDEO_STATUS.PROCESSING);
      await age(video.id, 'updated_at', 2);

      const result = await service.sweepStuckVideos();

      expect(result).toEqual({ requeued: 1, timedOut: 0 });
      expect((await reload(video.id))?.reprocess_count).toBe(1);
      expect(await queue.getJob(video.id)).toBeDefined();
    });

    it('should mark PROCESSING_TIMEOUT once the reprocess limit is reached', async () => {
      const video = await makeVideo(VIDEO_STATUS.PROCESSING, {
        reprocess_count: 3,
      });
      await age(video.id, 'updated_at', 2);

      const result = await service.sweepStuckVideos();

      expect(result).toEqual({ requeued: 0, timedOut: 1 });
      const updated = await reload(video.id);
      expect(updated?.status).toBe(VIDEO_STATUS.ERROR);
      expect(updated?.failure_reason).toBe('PROCESSING_TIMEOUT');
    });

    it('should not touch a recent processing video', async () => {
      const video = await makeVideo(VIDEO_STATUS.PROCESSING);

      const result = await service.sweepStuckVideos();

      expect(result).toEqual({ requeued: 0, timedOut: 0 });
      expect((await reload(video.id))?.reprocess_count).toBe(0);
    });
  });

  describe('cleanupAbandonedDrafts', () => {
    const draftWithUpload = async (): Promise<Video> => {
      const id = randomUUID();
      const key = originalKey(id, 'mp4');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      videoIds.push(id);
      return dataSource.getRepository(Video).save({
        id,
        public_id: id.replace(/-/g, '').slice(0, 11),
        channel_id: channelId,
        title: 'Draft',
        original_filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: 1000,
        status: VIDEO_STATUS.DRAFT,
        storage_key: key,
        upload_id: uploadId,
      } as Video);
    };

    it('should remove an abandoned draft together with its multipart upload', async () => {
      const draft = await draftWithUpload();
      await age(draft.id, 'created_at', 48);
      expect(await openUploadIds(draft.storage_key)).toHaveLength(1);

      const removed = await service.cleanupAbandonedDrafts();

      expect(removed).toBe(1);
      expect(await reload(draft.id)).toBeNull();
      expect(await openUploadIds(draft.storage_key)).toHaveLength(0);
    });

    it('should keep a recent draft', async () => {
      const draft = await draftWithUpload();

      const removed = await service.cleanupAbandonedDrafts();

      expect(removed).toBe(0);
      expect(await reload(draft.id)).not.toBeNull();
      expect(await openUploadIds(draft.storage_key)).toHaveLength(1);
    });
  });
});
