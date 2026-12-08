import { randomUUID } from 'node:crypto';
import {
  DeleteBucketCommand,
  DeleteBucketCorsCommand,
  GetBucketCorsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { S3_INTERNAL_CLIENT } from './storage.constants';
import { StorageProvisionerService } from './storage-provisioner.service';
import { StorageModule } from './storage.module';

describe('StorageProvisionerService (integration, real storage)', () => {
  const originalEnv = { ...process.env };
  const bucket = `videos-prov-${randomUUID().slice(0, 8)}`;
  let moduleRef: TestingModule;
  let client: S3Client;
  let provisioner: StorageProvisionerService;

  beforeAll(async () => {
    process.env.STORAGE_BUCKET = bucket;
    process.env.STORAGE_CORS_ORIGINS = 'http://localhost:3001';
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    client = moduleRef.get<S3Client>(S3_INTERNAL_CLIENT);
    provisioner = moduleRef.get(StorageProvisionerService);
  });

  afterAll(async () => {
    await client
      .send(new DeleteBucketCorsCommand({ Bucket: bucket }))
      .catch(() => undefined);
    await client
      .send(new DeleteBucketCommand({ Bucket: bucket }))
      .catch(() => undefined);
    await moduleRef.close();
    process.env = originalEnv;
  });

  it('creates the bucket and exposes ETag in CORS, idempotently', async () => {
    await provisioner.provision();
    await expect(provisioner.provision()).resolves.toBeUndefined();

    const cors = await client.send(
      new GetBucketCorsCommand({ Bucket: bucket }),
    );

    expect(cors.CORSRules?.[0].ExposeHeaders).toEqual(
      expect.arrayContaining(['ETag', 'Content-Range', 'Accept-Ranges']),
    );
    expect(cors.CORSRules?.[0].AllowedOrigins).toEqual([
      'http://localhost:3001',
    ]);
  });
});
