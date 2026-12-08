import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  UploadPartCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';
import {
  StorageUnavailableException,
  UploadIncompleteException,
} from '../common/exceptions/domain.exception';
import { S3_INTERNAL_CLIENT, S3_PUBLIC_CLIENT } from './storage.constants';

export interface PresignedPart {
  partNumber: number;
  url: string;
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export interface StoredObjectInfo {
  contentLength: number;
  contentType?: string;
}

export type CompleteUploadResult = { status: 'completed' | 'no-such-upload' };

export interface PresignGetOptions {
  ttl: number;
  downloadFilename?: string;
  /** Sign for the internal (Compose) endpoint, e.g. for the worker. */
  internal?: boolean;
}

const INVALID_PART_ERRORS = [
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
];
const CONNECTION_ERROR_CODES = [
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EHOSTUNREACH',
];
const DELETE_BATCH_SIZE = 1000;

interface SdkErrorLike {
  name?: string;
  code?: string;
  $metadata?: { httpStatusCode?: number };
}

const isNotFound = (error: SdkErrorLike): boolean =>
  error.name === 'NoSuchUpload' ||
  error.name === 'NotFound' ||
  error.name === 'NoSuchKey' ||
  error.$metadata?.httpStatusCode === 404;

const isUnavailable = (error: SdkErrorLike): boolean =>
  error.name === 'TimeoutError' ||
  (error.code !== undefined && CONNECTION_ERROR_CODES.includes(error.code)) ||
  (error.$metadata?.httpStatusCode ?? 0) >= 500;

@Injectable()
export class StorageService {
  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
    @Inject(S3_INTERNAL_CLIENT) private readonly internalClient: S3Client,
    @Inject(S3_PUBLIC_CLIENT) private readonly publicClient: S3Client,
  ) {}

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const output = await this.run(() =>
      this.internalClient.send(
        new CreateMultipartUploadCommand({
          Bucket: this.config.bucket,
          Key: key,
          ContentType: contentType,
        }),
      ),
    );
    return output.UploadId!;
  }

  async presignUploadParts(
    key: string,
    uploadId: string,
    partCount: number,
    ttl: number,
  ): Promise<PresignedPart[]> {
    return this.run(() =>
      Promise.all(
        Array.from({ length: partCount }, async (_, index) => {
          const partNumber = index + 1;
          const url = await getSignedUrl(
            this.publicClient,
            new UploadPartCommand({
              Bucket: this.config.bucket,
              Key: key,
              UploadId: uploadId,
              PartNumber: partNumber,
            }),
            { expiresIn: ttl },
          );
          return { partNumber, url };
        }),
      ),
    );
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: UploadedPart[],
  ): Promise<CompleteUploadResult> {
    try {
      await this.run(() =>
        this.internalClient.send(
          new CompleteMultipartUploadCommand({
            Bucket: this.config.bucket,
            Key: key,
            UploadId: uploadId,
            MultipartUpload: {
              Parts: parts.map((part) => ({
                PartNumber: part.partNumber,
                ETag: part.etag,
              })),
            },
          }),
        ),
      );
      return { status: 'completed' };
    } catch (error) {
      if ((error as SdkErrorLike).name === 'NoSuchUpload') {
        return { status: 'no-such-upload' };
      }
      throw error;
    }
  }

  /** Returns false when the upload no longer exists. */
  async abortMultipartUpload(key: string, uploadId: string): Promise<boolean> {
    try {
      await this.run(() =>
        this.internalClient.send(
          new AbortMultipartUploadCommand({
            Bucket: this.config.bucket,
            Key: key,
            UploadId: uploadId,
          }),
        ),
      );
      return true;
    } catch (error) {
      if (isNotFound(error as SdkErrorLike)) return false;
      throw error;
    }
  }

  /** Returns null when the object does not exist. */
  async headObject(key: string): Promise<StoredObjectInfo | null> {
    try {
      const output = await this.run(() =>
        this.internalClient.send(
          new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
        ),
      );
      return {
        contentLength: output.ContentLength ?? 0,
        contentType: output.ContentType,
      };
    } catch (error) {
      if (isNotFound(error as SdkErrorLike)) return null;
      throw error;
    }
  }

  async presignGetUrl(
    key: string,
    options: PresignGetOptions,
  ): Promise<string> {
    const client = options.internal ? this.internalClient : this.publicClient;
    return this.run(() =>
      getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          ResponseContentDisposition: options.downloadFilename
            ? this.attachmentDisposition(options.downloadFilename)
            : undefined,
        }),
        { expiresIn: options.ttl },
      ),
    );
  }

  async putObject(
    key: string,
    body: Buffer | Uint8Array,
    contentType: string,
  ): Promise<void> {
    await this.run(() =>
      this.internalClient.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      ),
    );
  }

  async deleteByPrefix(prefix: string): Promise<void> {
    let continuationToken: string | undefined;
    do {
      const listing = await this.run(() =>
        this.internalClient.send(
          new ListObjectsV2Command({
            Bucket: this.config.bucket,
            Prefix: prefix,
            MaxKeys: DELETE_BATCH_SIZE,
            ContinuationToken: continuationToken,
          }),
        ),
      );
      const objects = (listing.Contents ?? []).map((item) => ({
        Key: item.Key!,
      }));
      if (objects.length > 0) {
        await this.run(() =>
          this.internalClient.send(
            new DeleteObjectsCommand({
              Bucket: this.config.bucket,
              Delete: { Objects: objects, Quiet: true },
            }),
          ),
        );
      }
      continuationToken = listing.IsTruncated
        ? listing.NextContinuationToken
        : undefined;
    } while (continuationToken);
  }

  private attachmentDisposition(filename: string): string {
    const safe = filename.replace(/[\r\n"\\]/g, '_');
    return `attachment; filename="${safe}"`;
  }

  /** Maps SDK failures to domain exceptions; not-found errors pass through. */
  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      const sdkError = error as SdkErrorLike;
      if (sdkError.name && INVALID_PART_ERRORS.includes(sdkError.name)) {
        throw new UploadIncompleteException();
      }
      if (isUnavailable(sdkError)) {
        throw new StorageUnavailableException();
      }
      throw error;
    }
  }
}
