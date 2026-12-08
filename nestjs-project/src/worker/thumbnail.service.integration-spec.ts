import { Test } from '@nestjs/testing';
import videosConfig from '../config/videos.config';
import {
  createFixtureDir,
  createTestMp4,
  createTextFile,
  type MediaFixtureDir,
} from '../test/media-fixtures';
import { MediaProcessingError } from './media.errors';
import { ThumbnailService } from './thumbnail.service';

describe('ThumbnailService (integration, real ffmpeg)', () => {
  let service: ThumbnailService;
  let fixtures: MediaFixtureDir;

  beforeAll(async () => {
    fixtures = await createFixtureDir();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ThumbnailService,
        {
          provide: videosConfig.KEY,
          useValue: { ...videosConfig(), thumbnailMaxSecond: 5 },
        },
      ],
    }).compile();
    service = moduleRef.get(ThumbnailService);
  });

  afterAll(async () => {
    await fixtures.cleanup();
  });

  it('should return a non-empty JPEG buffer', async () => {
    const file = await createTestMp4(fixtures.dir, { seconds: 3 });

    const thumbnail = await service.generate(file, 3);

    expect(thumbnail.length).toBeGreaterThan(0);
    expect(thumbnail.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it('should capture at 10% of the duration, capped by thumbnailMaxSecond', () => {
    expect(service.captureSecond(20)).toBeCloseTo(2);
    expect(service.captureSecond(600)).toBe(5);
    expect(service.captureSecond(null)).toBe(0);
  });

  it('should throw MediaProcessingError when no frame can be produced', async () => {
    const file = await createTextFile(fixtures.dir);

    await expect(service.generate(file, 3)).rejects.toBeInstanceOf(
      MediaProcessingError,
    );
  });
});
