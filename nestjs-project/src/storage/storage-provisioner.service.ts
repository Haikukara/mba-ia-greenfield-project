import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import { S3_INTERNAL_CLIENT, STORAGE_CORS } from './storage.constants';

@Injectable()
export class StorageProvisionerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StorageProvisionerService.name);

  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
    @Inject(S3_INTERNAL_CLIENT) private readonly client: S3Client,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.provision();
    } catch (error) {
      // Storage may still be starting; do not prevent the app from booting.
      this.logger.error(
        `Storage provisioning failed: ${(error as Error).message}`,
      );
    }
  }

  async provision(): Promise<void> {
    await this.ensureBucket();
    await this.applyCors();
  }

  private async ensureBucket(): Promise<void> {
    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.config.bucket }),
      );
      return;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })
        .$metadata?.httpStatusCode;
      if (status !== 404) throw error;
    }
    try {
      await this.client.send(
        new CreateBucketCommand({ Bucket: this.config.bucket }),
      );
    } catch (error) {
      const name = (error as Error).name;
      if (
        name !== 'BucketAlreadyOwnedByYou' &&
        name !== 'BucketAlreadyExists'
      ) {
        throw error;
      }
    }
  }

  private async applyCors(): Promise<void> {
    if (this.config.corsOrigins.length === 0) return;
    await this.client.send(
      new PutBucketCorsCommand({
        Bucket: this.config.bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: [...this.config.corsOrigins],
              AllowedMethods: [...STORAGE_CORS.ALLOWED_METHODS],
              AllowedHeaders: [...STORAGE_CORS.ALLOWED_HEADERS],
              ExposeHeaders: [...STORAGE_CORS.EXPOSED_HEADERS],
              MaxAgeSeconds: 3600,
            },
          ],
        },
      }),
    );
  }
}
