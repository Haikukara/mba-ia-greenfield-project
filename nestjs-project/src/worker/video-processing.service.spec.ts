import { UnrecoverableError } from 'bullmq';
import { VIDEO_STATUS } from '../videos/videos.constants';
import { InvalidMediaError, MediaProcessingError } from './media.errors';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingService', () => {
  let videos: { findOneBy: jest.Mock; update: jest.Mock };
  let storage: { presignGetUrl: jest.Mock; putObject: jest.Mock };
  let probe: { probe: jest.Mock };
  let thumbnail: { generate: jest.Mock };
  let service: VideoProcessingService;

  const video = (status: string = VIDEO_STATUS.PROCESSING) => ({
    id: 'video-1',
    status,
    storage_key: 'videos/video-1/original.mp4',
  });
  const metadata = {
    durationSeconds: 3,
    width: 320,
    height: 240,
    videoCodec: 'h264',
    audioCodec: 'aac',
    bitrateBps: 1000,
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
  };

  beforeEach(() => {
    videos = {
      findOneBy: jest.fn().mockResolvedValue(video()),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    storage = {
      presignGetUrl: jest.fn().mockResolvedValue('http://storage/signed'),
      putObject: jest.fn().mockResolvedValue(undefined),
    };
    probe = { probe: jest.fn().mockResolvedValue(metadata) };
    thumbnail = { generate: jest.fn().mockResolvedValue(Buffer.from('jpeg')) };
    service = new VideoProcessingService(
      videos as never,
      storage as never,
      probe as never,
      thumbnail as never,
      { streamUrlTtlSeconds: 3600 } as never,
    );
  });

  it.each([VIDEO_STATUS.READY, VIDEO_STATUS.ERROR, VIDEO_STATUS.DRAFT])(
    'should leave a %s video untouched',
    async (status) => {
      videos.findOneBy.mockResolvedValue(video(status));

      await service.process('video-1', { isLastAttempt: false });

      expect(probe.probe).not.toHaveBeenCalled();
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(videos.update).not.toHaveBeenCalled();
    },
  );

  it('should skip a video that no longer exists', async () => {
    videos.findOneBy.mockResolvedValue(null);

    await service.process('video-1', { isLastAttempt: false });

    expect(videos.update).not.toHaveBeenCalled();
  });

  it('should probe through the internal endpoint, store the thumbnail and mark ready', async () => {
    await service.process('video-1', { isLastAttempt: false });

    expect(storage.presignGetUrl).toHaveBeenCalledWith(
      'videos/video-1/original.mp4',
      { ttl: 3600, internal: true },
    );
    expect(thumbnail.generate).toHaveBeenCalledWith('http://storage/signed', 3);
    expect(storage.putObject).toHaveBeenCalledWith(
      'videos/video-1/thumbnail.jpg',
      Buffer.from('jpeg'),
      'image/jpeg',
    );
    expect(videos.update).toHaveBeenCalledWith(
      { id: 'video-1', status: VIDEO_STATUS.PROCESSING },
      expect.objectContaining({
        status: VIDEO_STATUS.READY,
        thumbnail_key: 'videos/video-1/thumbnail.jpg',
        width: 320,
        height: 240,
        video_codec: 'h264',
      }),
    );
  });

  it('should mark INVALID_MEDIA and throw UnrecoverableError for invalid media', async () => {
    probe.probe.mockRejectedValue(new InvalidMediaError('not media'));

    await expect(
      service.process('video-1', { isLastAttempt: false }),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expect(videos.update).toHaveBeenCalledWith(
      { id: 'video-1', status: VIDEO_STATUS.PROCESSING },
      expect.objectContaining({
        status: VIDEO_STATUS.ERROR,
        failure_reason: 'INVALID_MEDIA',
      }),
    );
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('should keep the video processing and rethrow on a transient failure before the last attempt', async () => {
    probe.probe.mockRejectedValue(new MediaProcessingError('timeout'));

    await expect(
      service.process('video-1', { isLastAttempt: false }),
    ).rejects.toBeInstanceOf(MediaProcessingError);

    expect(videos.update).not.toHaveBeenCalled();
  });

  it('should mark PROCESSING_FAILED on a transient failure in the last attempt', async () => {
    thumbnail.generate.mockRejectedValue(new MediaProcessingError('ffmpeg'));

    await expect(
      service.process('video-1', { isLastAttempt: true }),
    ).rejects.toBeInstanceOf(MediaProcessingError);

    expect(videos.update).toHaveBeenCalledWith(
      { id: 'video-1', status: VIDEO_STATUS.PROCESSING },
      expect.objectContaining({
        status: VIDEO_STATUS.ERROR,
        failure_reason: 'PROCESSING_FAILED',
      }),
    );
  });

  it('should treat a storage failure while saving the thumbnail as transient', async () => {
    storage.putObject.mockRejectedValue(new Error('storage down'));

    await expect(
      service.process('video-1', { isLastAttempt: false }),
    ).rejects.toThrow('storage down');

    expect(videos.update).not.toHaveBeenCalled();
  });
});
