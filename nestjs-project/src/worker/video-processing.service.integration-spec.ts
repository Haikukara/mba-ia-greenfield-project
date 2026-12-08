import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UnrecoverableError } from 'bullmq';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { ChannelsService } from '../channels/channels.service';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { originalKey, thumbnailKey } from '../storage/storage.constants';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  createFixtureDir,
  createTestMp4,
  createTextFile,
  type MediaFixtureDir,
} from '../test/media-fixtures';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VIDEO_STATUS } from '../videos/videos.constants';
import { VideosModule } from '../videos/videos.module';
import { MediaProbeService } from './media-probe.service';
import { ThumbnailService } from './thumbnail.service';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingService (integration: Postgres + storage + ffmpeg)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideoProcessingService;
  let storage: StorageService;
  let fixtures: MediaFixtureDir;
  let channelId: string;
  const videoIds: string[] = [];

  beforeAll(async () => {
    fixtures = await createFixtureDir();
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
        StorageModule,
        VideosModule,
      ],
      providers: [VideoProcessingService, MediaProbeService, ThumbnailService],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideoProcessingService);
    storage = moduleRef.get(StorageService);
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
    for (const id of videoIds) await storage.deleteByPrefix(`videos/${id}/`);
    await cleanAllTables(dataSource);
    await moduleRef.close();
    await fixtures.cleanup();
  });

  const processingVideo = async (file: string): Promise<Video> => {
    const id = randomUUID();
    videoIds.push(id);
    const key = originalKey(id, 'mp4');
    await storage.putObject(key, await readFile(file), 'video/mp4');
    return dataSource.getRepository(Video).save({
      id,
      public_id: id.replace(/-/g, '').slice(0, 11),
      channel_id: channelId,
      title: 'Processing video',
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 1000,
      status: VIDEO_STATUS.PROCESSING,
      storage_key: key,
    });
  };

  const reload = (id: string) =>
    dataSource.getRepository(Video).findOneByOrFail({ id });

  it('should turn a valid MP4 into a ready video with metadata and a stored thumbnail', async () => {
    const video = await processingVideo(await createTestMp4(fixtures.dir));

    await service.process(video.id, { isLastAttempt: false });

    const processed = await reload(video.id);
    expect(processed.status).toBe(VIDEO_STATUS.READY);
    expect(processed.duration_seconds).toBeCloseTo(3, 0);
    expect(processed.width).toBe(320);
    expect(processed.height).toBe(240);
    expect(processed.video_codec).toBe('h264');
    expect(processed.format_name).toContain('mp4');
    expect(processed.processed_at).toBeInstanceOf(Date);
    expect(processed.thumbnail_key).toBe(thumbnailKey(video.id));
    const head = await storage.headObject(thumbnailKey(video.id));
    expect(head?.contentType).toBe('image/jpeg');
  });

  it('should mark a non-media object as INVALID_MEDIA without retry', async () => {
    const video = await processingVideo(await createTextFile(fixtures.dir));

    await expect(
      service.process(video.id, { isLastAttempt: false }),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    const processed = await reload(video.id);
    expect(processed.status).toBe(VIDEO_STATUS.ERROR);
    expect(processed.failure_reason).toBe('INVALID_MEDIA');
    expect(await storage.headObject(thumbnailKey(video.id))).toBeNull();
  });

  it('should not touch or regenerate anything for an already ready video', async () => {
    const video = await processingVideo(await createTestMp4(fixtures.dir));
    await service.process(video.id, { isLastAttempt: false });
    const first = await reload(video.id);
    const firstHead = await storage.headObject(thumbnailKey(video.id));

    await service.process(video.id, { isLastAttempt: false });

    const second = await reload(video.id);
    expect(second.updated_at).toEqual(first.updated_at);
    expect(second.processed_at).toEqual(first.processed_at);
    expect(await storage.headObject(thumbnailKey(video.id))).toEqual(firstHead);
  });
});
