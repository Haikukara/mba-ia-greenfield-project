import { QueryFailedError } from 'typeorm';
import {
  InvalidVideoStateException,
  StorageUnavailableException,
  UnsupportedVideoTypeException,
  UploadIncompleteException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import { VIDEO_STATUS } from './videos.constants';
import { VideosService } from './videos.service';

const MiB = 1024 * 1024;
const config = {
  maxSizeBytes: 10 * 1024 * MiB,
  partSizeBytes: 64 * MiB,
  uploadUrlTtlSeconds: 21600,
  streamUrlTtlSeconds: 3600,
} as never;

const baseInput = {
  title: 'My video',
  filename: 'my video.mp4',
  contentType: 'video/mp4',
  sizeBytes: 150 * MiB,
};

const publicIdCollision = (): QueryFailedError => {
  const error = new QueryFailedError('INSERT', [], new Error()) as any;
  error.code = '23505';
  error.detail = 'Key (public_id)=(abc) already exists.';
  return error;
};

const makeVideo = (overrides: Record<string, unknown> = {}) => ({
  id: 'video-id',
  public_id: 'abcdefghijk',
  channel_id: 'channel-id',
  status: VIDEO_STATUS.DRAFT,
  size_bytes: 1000,
  storage_key: 'videos/video-id/original.mp4',
  upload_id: 'upload-1',
  original_filename: 'my video.mp4',
  thumbnail_key: null,
  ...overrides,
});

describe('VideosService', () => {
  let videos: any;
  let channels: any;
  let storage: any;
  let producer: any;
  let updateBuilder: any;
  let service: VideosService;

  beforeEach(() => {
    updateBuilder = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    videos = {
      create: jest.fn((v) => v),
      save: jest.fn((v) => Promise.resolve(v)),
      findOneBy: jest.fn(),
      findOneByOrFail: jest.fn().mockResolvedValue(makeVideo()),
      createQueryBuilder: jest.fn(() => updateBuilder),
    };
    channels = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'channel-id' }),
    };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      presignUploadParts: jest.fn().mockResolvedValue([]),
      abortMultipartUpload: jest.fn().mockResolvedValue(true),
      completeMultipartUpload: jest
        .fn()
        .mockResolvedValue({ status: 'completed' }),
      headObject: jest.fn().mockResolvedValue({ contentLength: 1000 }),
      deleteByPrefix: jest.fn().mockResolvedValue(undefined),
      presignGetUrl: jest.fn().mockResolvedValue('https://signed'),
    };
    producer = { enqueue: jest.fn().mockResolvedValue(undefined) };
    service = new VideosService(videos, channels, storage, producer, config);
  });

  describe('createDraft', () => {
    it('rejects unsupported content types before touching storage', async () => {
      await expect(
        service.createDraft('u', { ...baseInput, contentType: 'video/avi' }),
      ).rejects.toBeInstanceOf(UnsupportedVideoTypeException);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('rejects sizes above the maximum', async () => {
      await expect(
        service.createDraft('u', { ...baseInput, sizeBytes: 10737418881 }),
      ).rejects.toBeInstanceOf(VideoTooLargeException);
    });

    it('presigns ceil(size / partSize) parts and stores a draft', async () => {
      const result = await service.createDraft('u', baseInput);

      expect(storage.presignUploadParts).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original\.mp4$/),
        'upload-1',
        3,
        21600,
      );
      expect(result.video.status).toBe(VIDEO_STATUS.DRAFT);
      expect(result.video.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(result.upload.partSizeBytes).toBe(64 * MiB);
    });

    it('retries with a new public_id on a unique violation', async () => {
      videos.save
        .mockRejectedValueOnce(publicIdCollision())
        .mockImplementation((v: unknown) => Promise.resolve(v));

      await service.createDraft('u', baseInput);

      expect(videos.save).toHaveBeenCalledTimes(2);
      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('aborts the multipart upload when saving fails', async () => {
      videos.save.mockRejectedValue(new Error('db down'));

      await expect(service.createDraft('u', baseInput)).rejects.toThrow(
        'db down',
      );

      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringContaining('original.mp4'),
        'upload-1',
      );
    });

    it('gives up after 5 public_id collisions and compensates', async () => {
      videos.save.mockRejectedValue(publicIdCollision());

      await expect(service.createDraft('u', baseInput)).rejects.toBeInstanceOf(
        QueryFailedError,
      );

      expect(videos.save).toHaveBeenCalledTimes(5);
      expect(storage.abortMultipartUpload).toHaveBeenCalled();
    });
  });

  describe('completeUpload', () => {
    const parts = [{ partNumber: 1, etag: '"a"' }];

    it('moves a draft to processing and enqueues the job', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());

      await service.completeUpload('u', 'abcdefghijk', parts);

      expect(updateBuilder.execute).toHaveBeenCalled();
      expect(producer.enqueue).toHaveBeenCalledWith('video-id');
    });

    it('throws VideoNotFound for an unknown or foreign video', async () => {
      videos.findOneBy.mockResolvedValue(null);

      await expect(
        service.completeUpload('u', 'x', parts),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('throws InvalidVideoState when the video is not a draft', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({ status: VIDEO_STATUS.PROCESSING }),
      );

      await expect(
        service.completeUpload('u', 'x', parts),
      ).rejects.toBeInstanceOf(InvalidVideoStateException);
    });

    it('throws UploadSizeMismatch and keeps the draft', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      storage.headObject.mockResolvedValue({ contentLength: 999 });

      await expect(
        service.completeUpload('u', 'x', parts),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);
      expect(updateBuilder.execute).not.toHaveBeenCalled();
    });

    it('removes the object and throws VideoTooLarge when oversized', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      storage.headObject.mockResolvedValue({
        contentLength: 10737418881,
      });

      await expect(
        service.completeUpload('u', 'x', parts),
      ).rejects.toBeInstanceOf(VideoTooLargeException);
      expect(storage.deleteByPrefix).toHaveBeenCalledWith(
        'videos/video-id/original.mp4',
      );
    });

    it('accepts an already-completed upload when the object exists', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      storage.completeMultipartUpload.mockResolvedValue({
        status: 'no-such-upload',
      });

      await service.completeUpload('u', 'x', parts);

      expect(producer.enqueue).toHaveBeenCalled();
    });

    it('throws UploadIncomplete when the upload is gone and no object exists', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      storage.completeMultipartUpload.mockResolvedValue({
        status: 'no-such-upload',
      });
      storage.headObject.mockResolvedValue(null);

      await expect(
        service.completeUpload('u', 'x', parts),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
    });

    it('throws InvalidVideoState when the atomic update matches no row', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      updateBuilder.execute.mockResolvedValue({ affected: 0 });

      await expect(
        service.completeUpload('u', 'x', parts),
      ).rejects.toBeInstanceOf(InvalidVideoStateException);
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('does not fail when enqueueing fails after the transition', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      producer.enqueue.mockRejectedValue(new StorageUnavailableException());

      await expect(
        service.completeUpload('u', 'x', parts),
      ).resolves.toBeDefined();
    });
  });

  describe('URL resolution', () => {
    it('rejects stream for a video that is not ready', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({ status: VIDEO_STATUS.PROCESSING }),
      );

      await expect(service.resolveStreamUrl('x')).rejects.toBeInstanceOf(
        VideoNotReadyException,
      );
    });

    it('signs the original file for a ready video', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({ status: VIDEO_STATUS.READY }),
      );

      await expect(service.resolveStreamUrl('x')).resolves.toBe(
        'https://signed',
      );
      expect(storage.presignGetUrl).toHaveBeenCalledWith(
        'videos/video-id/original.mp4',
        { ttl: 3600 },
      );
    });

    it('adds the original filename as download name', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({ status: VIDEO_STATUS.READY }),
      );

      await service.resolveDownloadUrl('x');

      expect(storage.presignGetUrl).toHaveBeenCalledWith(
        'videos/video-id/original.mp4',
        { ttl: 3600, downloadFilename: 'my video.mp4' },
      );
    });

    it('throws VideoNotFound when a ready video has no thumbnail', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({ status: VIDEO_STATUS.READY }),
      );

      await expect(service.resolveThumbnailUrl('x')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
    });

    it('throws VideoNotReady when the video is not ready', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({ thumbnail_key: 'videos/video-id/thumbnail.jpg' }),
      );

      await expect(service.resolveThumbnailUrl('x')).rejects.toBeInstanceOf(
        VideoNotReadyException,
      );
    });

    it('signs the thumbnail key when present', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({
          status: VIDEO_STATUS.READY,
          thumbnail_key: 'videos/video-id/thumbnail.jpg',
        }),
      );

      await service.resolveThumbnailUrl('x');

      expect(storage.presignGetUrl).toHaveBeenCalledWith(
        'videos/video-id/thumbnail.jpg',
        { ttl: 3600 },
      );
    });
  });
});
