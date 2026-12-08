import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';

const MiB = 1024 * 1024;

describe('GET /videos/:publicId/stream (e2e)', () => {
  const originalEnv = { ...process.env };
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;

  beforeAll(async () => {
    // The container cannot reach the browser-facing endpoint.
    process.env.STORAGE_PUBLIC_ENDPOINT = process.env.STORAGE_ENDPOINT;
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();
    dataSource = moduleFixture.get(DataSource);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    await app.close();
    process.env = originalEnv;
  });

  beforeEach(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    ownerToken = await registerConfirmAndLogin('owner@example.com');
  });

  async function abortOpenUploads(): Promise<void> {
    const drafts = await dataSource.getRepository(Video).find();
    for (const video of drafts) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.storage_key, video.upload_id);
      }
    }
  }

  async function registerConfirmAndLogin(
    email: string,
    password = 'password123',
  ): Promise<string> {
    const mailService = app.get(MailService);
    let confirmationToken = '';
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, token: string) => {
        confirmationToken = token;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password });
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: confirmationToken });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password });
    return res.body.access_token;
  }

  async function createVideo(
    status: 'processing' | 'ready',
    withObject: boolean,
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Stream video',
        filename: 'a.mp4',
        contentType: 'video/mp4',
        sizeBytes: 6 * MiB,
      })
      .expect(201);
    const publicId: string = res.body.publicId;
    const repo = dataSource.getRepository(Video);
    const video = await repo.findOneByOrFail({ public_id: publicId });
    if (video.upload_id) {
      await storage.abortMultipartUpload(video.storage_key, video.upload_id);
    }
    if (withObject) {
      await storage.putObject(
        video.storage_key,
        Buffer.alloc(1024, 3),
        'video/mp4',
      );
    }
    await repo.update({ id: video.id }, { status, upload_id: null });
    return publicId;
  }

  it('redirects a ready video anonymously to a presigned URL that serves ranges', async () => {
    const publicId = await createVideo('ready', true);

    const res = await request(app.getHttpServer())
      .get(`/videos/${publicId}/stream`)
      .redirects(0)
      .expect(302);

    expect(res.headers['cache-control']).toBe('no-store');
    const location: string = res.headers.location;
    expect(location.startsWith(process.env.STORAGE_ENDPOINT as string)).toBe(
      true,
    );
    const ranged = await fetch(location, { headers: { Range: 'bytes=0-99' } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toMatch(/^bytes 0-99\//);
    expect((await ranged.arrayBuffer()).byteLength).toBe(100);
  });

  it('rejects a video that is not ready with 409 VIDEO_NOT_READY', async () => {
    const publicId = await createVideo('processing', false);

    const res = await request(app.getHttpServer())
      .get(`/videos/${publicId}/stream`)
      .expect(409);

    expect(res.body.error).toBe('VIDEO_NOT_READY');
  });

  it('returns 404 VIDEO_NOT_FOUND for an unknown public id', async () => {
    const res = await request(app.getHttpServer())
      .get('/videos/inexistente01/stream')
      .expect(404);

    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });
});
