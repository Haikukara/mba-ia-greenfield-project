import {
  createFixtureDir,
  createTestAudio,
  createTestMp4,
  createTextFile,
  type MediaFixtureDir,
} from '../test/media-fixtures';
import { InvalidMediaError, MediaProcessingError } from './media.errors';
import { MediaProbeService } from './media-probe.service';

describe('MediaProbeService (integration, real ffprobe)', () => {
  const service = new MediaProbeService();
  let fixtures: MediaFixtureDir;

  beforeAll(async () => {
    fixtures = await createFixtureDir();
  });

  afterAll(async () => {
    await fixtures.cleanup();
  });

  it('should extract metadata from a generated MP4', async () => {
    const file = await createTestMp4(fixtures.dir, {
      seconds: 3,
      width: 320,
      height: 240,
    });

    const metadata = await service.probe(file);

    expect(metadata.durationSeconds).toBeCloseTo(3, 0);
    expect(metadata.width).toBe(320);
    expect(metadata.height).toBe(240);
    expect(metadata.videoCodec).toBe('h264');
    expect(metadata.audioCodec).toBe('aac');
    expect(metadata.bitrateBps).toBeGreaterThan(0);
    expect(metadata.formatName).toContain('mp4');
  });

  it('should reject a text file as invalid media', async () => {
    const file = await createTextFile(fixtures.dir);

    await expect(service.probe(file)).rejects.toBeInstanceOf(InvalidMediaError);
  });

  it('should reject an audio-only file as invalid media', async () => {
    const file = await createTestAudio(fixtures.dir);

    await expect(service.probe(file)).rejects.toBeInstanceOf(InvalidMediaError);
  });

  it('should treat an unreachable URL as invalid media (ffprobe exits non-zero)', async () => {
    await expect(
      service.probe('http://127.0.0.1:1/missing.mp4'),
    ).rejects.toBeInstanceOf(InvalidMediaError);
  });

  it('should not classify tool failures as invalid media', () => {
    expect(new MediaProcessingError('x')).not.toBeInstanceOf(InvalidMediaError);
  });
});
