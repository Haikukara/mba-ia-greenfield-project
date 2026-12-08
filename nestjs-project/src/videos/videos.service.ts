import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { QueryFailedError, type Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidVideoStateException,
  UnsupportedVideoTypeException,
  UploadIncompleteException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import {
  StorageService,
  type PresignedPart,
  type UploadedPart,
} from '../storage/storage.service';
import { originalKey } from '../storage/storage.constants';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideoProcessingProducer } from './video-processing.producer';
import {
  ALLOWED_VIDEO_CONTENT_TYPES,
  VIDEO_EXTENSION_BY_CONTENT_TYPE,
  VIDEO_STATUS,
  type AllowedVideoContentType,
} from './videos.constants';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_COLUMN = 'public_id';
const PUBLIC_ID_MAX_ATTEMPTS = 5;

export interface CreateDraftInput {
  title: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface UploadInstructions {
  uploadId: string;
  partSizeBytes: number;
  expiresAt: Date;
  parts: PresignedPart[];
}

export interface CreateDraftResult {
  video: Video;
  upload: UploadInstructions;
}

const isPublicIdCollision = (error: unknown): boolean => {
  if (!(error instanceof QueryFailedError)) return false;
  const { code, detail } = error as QueryFailedError & {
    code?: string;
    detail?: unknown;
  };
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes(PUBLIC_ID_COLUMN)
  );
};

const isAllowedContentType = (
  contentType: string,
): contentType is AllowedVideoContentType =>
  (ALLOWED_VIDEO_CONTENT_TYPES as readonly string[]).includes(contentType);

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    private readonly producer: VideoProcessingProducer,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  async createDraft(
    userId: string,
    input: CreateDraftInput,
  ): Promise<CreateDraftResult> {
    if (!isAllowedContentType(input.contentType)) {
      throw new UnsupportedVideoTypeException();
    }
    if (input.sizeBytes > this.config.maxSizeBytes) {
      throw new VideoTooLargeException();
    }

    const channelId = await this.requireChannelId(userId);
    const id = randomUUID();
    const storageKey = originalKey(
      id,
      VIDEO_EXTENSION_BY_CONTENT_TYPE[input.contentType],
    );
    const partCount = Math.ceil(input.sizeBytes / this.config.partSizeBytes);

    const uploadId = await this.storage.createMultipartUpload(
      storageKey,
      input.contentType,
    );

    try {
      const parts = await this.storage.presignUploadParts(
        storageKey,
        uploadId,
        partCount,
        this.config.uploadUrlTtlSeconds,
      );
      const video = await this.saveDraft({
        id,
        channelId,
        storageKey,
        uploadId,
        input,
      });
      return {
        video,
        upload: {
          uploadId,
          partSizeBytes: this.config.partSizeBytes,
          expiresAt: new Date(
            Date.now() + this.config.uploadUrlTtlSeconds * 1000,
          ),
          parts,
        },
      };
    } catch (error) {
      await this.storage
        .abortMultipartUpload(storageKey, uploadId)
        .catch((abortError: Error) =>
          this.logger.warn(
            `Could not abort multipart upload ${uploadId}: ${abortError.message}`,
          ),
        );
      throw error;
    }
  }

  async completeUpload(
    userId: string,
    publicId: string,
    parts: UploadedPart[],
  ): Promise<Video> {
    const video = await this.findOwned(userId, publicId);
    if (video.status !== VIDEO_STATUS.DRAFT || !video.upload_id) {
      throw new InvalidVideoStateException();
    }

    const completion = await this.storage.completeMultipartUpload(
      video.storage_key,
      video.upload_id,
      parts,
    );
    const stored = await this.storage.headObject(video.storage_key);
    if (!stored) {
      // NoSuchUpload with no object: the upload was aborted or never finished.
      throw new UploadIncompleteException();
    }
    if (completion.status === 'no-such-upload') {
      this.logger.debug(
        `Upload ${video.upload_id} already completed; verifying stored object`,
      );
    }

    if (stored.contentLength > this.config.maxSizeBytes) {
      await this.storage.deleteByPrefix(video.storage_key);
      throw new VideoTooLargeException();
    }
    if (stored.contentLength !== video.size_bytes) {
      throw new UploadSizeMismatchException();
    }

    const result = await this.videos
      .createQueryBuilder()
      .update(Video)
      .set({
        status: VIDEO_STATUS.PROCESSING,
        upload_id: null,
        processing_started_at: () => 'now()',
      })
      .where('id = :id AND status = :draft', {
        id: video.id,
        draft: VIDEO_STATUS.DRAFT,
      })
      .execute();
    if (!result.affected) {
      throw new InvalidVideoStateException();
    }

    try {
      await this.producer.enqueue(video.id);
    } catch (error) {
      // The transition is committed; the maintenance sweep re-enqueues it.
      this.logger.error(
        `Failed to enqueue video ${video.id}: ${(error as Error).message}`,
      );
    }

    return this.videos.findOneByOrFail({ id: video.id });
  }

  async findOwned(userId: string, publicId: string): Promise<Video> {
    const channelId = await this.requireChannelId(userId);
    const video = await this.videos.findOneBy({
      public_id: publicId,
      channel_id: channelId,
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  async resolveStreamUrl(publicId: string): Promise<string> {
    const video = await this.findReady(publicId);
    return this.storage.presignGetUrl(video.storage_key, {
      ttl: this.config.streamUrlTtlSeconds,
    });
  }

  async resolveDownloadUrl(publicId: string): Promise<string> {
    const video = await this.findReady(publicId);
    return this.storage.presignGetUrl(video.storage_key, {
      ttl: this.config.streamUrlTtlSeconds,
      downloadFilename: video.original_filename,
    });
  }

  async resolveThumbnailUrl(publicId: string): Promise<string> {
    const video = await this.findReady(publicId);
    if (!video.thumbnail_key) throw new VideoNotFoundException();
    return this.storage.presignGetUrl(video.thumbnail_key, {
      ttl: this.config.streamUrlTtlSeconds,
    });
  }

  private async findByPublicId(publicId: string): Promise<Video> {
    const video = await this.videos.findOneBy({ public_id: publicId });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  private async findReady(publicId: string): Promise<Video> {
    const video = await this.findByPublicId(publicId);
    if (video.status !== VIDEO_STATUS.READY) throw new VideoNotReadyException();
    return video;
  }

  private async requireChannelId(userId: string): Promise<string> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new Error(`User ${userId} has no channel`);
    }
    return channel.id;
  }

  private async saveDraft(args: {
    id: string;
    channelId: string;
    storageKey: string;
    uploadId: string;
    input: CreateDraftInput;
  }): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videos.save(
          this.videos.create({
            id: args.id,
            public_id: generatePublicId(),
            channel_id: args.channelId,
            title: args.input.title,
            original_filename: args.input.filename,
            content_type: args.input.contentType,
            size_bytes: args.input.sizeBytes,
            status: VIDEO_STATUS.DRAFT,
            storage_key: args.storageKey,
            upload_id: args.uploadId,
          }),
        );
      } catch (error) {
        if (!isPublicIdCollision(error) || attempt >= PUBLIC_ID_MAX_ATTEMPTS) {
          throw error;
        }
      }
    }
  }
}
