import { randomUUID } from 'node:crypto';
import { DataSource, type Repository } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { User } from '../../users/entities/user.entity';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { generatePublicId } from '../public-id.util';
import { VIDEO_STATUS } from '../videos.constants';
import { Video } from './video.entity';

const TEN_GIB = 10 * 1024 ** 3;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let channel: Channel;

  const buildVideo = (overrides: Partial<Video> = {}): Partial<Video> => {
    const id = randomUUID();
    return {
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: 'My video',
      original_filename: 'my-video.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      storage_key: `videos/${id}/original.mp4`,
      ...overrides,
    };
  };

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken, Video],
      { synchronize: false },
    );
    await dataSource.initialize();
    videos = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: `${randomUUID()}@example.com`, password: 'hash' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Channel',
      nickname: `nick-${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  it('defaults status to draft and reprocess_count to 0', async () => {
    const saved = await videos.save(videos.create(buildVideo()));

    const found = await videos.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VIDEO_STATUS.DRAFT);
    expect(found.reprocess_count).toBe(0);
    expect(found.thumbnail_key).toBeNull();
  });

  it('rejects a duplicated public_id', async () => {
    const publicId = generatePublicId();
    await videos.save(videos.create(buildVideo({ public_id: publicId })));

    await expect(
      videos.save(videos.create(buildVideo({ public_id: publicId }))),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it('rejects a non-existent channel_id', async () => {
    await expect(
      videos.save(videos.create(buildVideo({ channel_id: randomUUID() }))),
    ).rejects.toThrow(/foreign key/i);
  });

  it('rejects a status outside the enum', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO "videos" ("public_id","channel_id","title","original_filename","content_type","size_bytes","storage_key","status")
         VALUES ($1,$2,'t','f.mp4','video/mp4',1,'k','published')`,
        [generatePublicId(), channel.id],
      ),
    ).rejects.toThrow(/invalid input value for enum/i);
  });

  it('returns bigint and numeric columns as numbers', async () => {
    const saved = await videos.save(
      videos.create(
        buildVideo({
          size_bytes: TEN_GIB,
          bitrate_bps: 8_000_000,
          duration_seconds: 12.345,
        }),
      ),
    );

    const found = await videos.findOneByOrFail({ id: saved.id });

    expect(found.size_bytes).toBe(TEN_GIB);
    expect(found.bitrate_bps).toBe(8_000_000);
    expect(found.duration_seconds).toBe(12.345);
    expect(typeof found.size_bytes).toBe('number');
  });
});
