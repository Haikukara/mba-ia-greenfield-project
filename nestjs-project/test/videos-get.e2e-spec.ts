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

describe('GET /videos/:publicId (e2e)', () => {
  const originalEnv = { ...process.env };
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let otherToken: string;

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
    otherToken = await registerConfirmAndLogin('other@example.com');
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

  async function createDraft(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Get video',
        filename: 'a.mp4',
        contentType: 'video/mp4',
        sizeBytes: 6 * MiB,
      })
      .expect(201);
    return res.body.publicId;
  }

  async function insertVideo(
    status: 'ready' | 'error',
    extra: Partial<Video>,
  ): Promise<string> {
    const repo = dataSource.getRepository(Video);
    const draft = await createDraft();
    await repo.update(
      { public_id: draft },
      { status, upload_id: null, ...extra },
    );
    return draft;
  }

  const get = (publicId: string, token: string | null) => {
    const req = request(app.getHttpServer()).get(`/videos/${publicId}`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };

  it('shows a fresh draft to its owner with null metadata', async () => {
    const publicId = await createDraft();

    const res = await get(publicId, ownerToken).expect(200);

    expect(res.body.status).toBe('draft');
    expect(res.body.durationSeconds).toBeNull();
    expect(res.body.hasThumbnail).toBe(false);
    expect(res.body.publicId).toBe(publicId);
  });

  it('shows extracted metadata and thumbnail flag for a ready video', async () => {
    const publicId = await insertVideo('ready', {
      duration_seconds: 61.5,
      width: 1920,
      height: 1080,
      video_codec: 'h264',
      thumbnail_key: 'videos/x/thumbnail.jpg',
    });

    const res = await get(publicId, ownerToken).expect(200);

    expect(res.body).toMatchObject({
      status: 'ready',
      durationSeconds: 61.5,
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      hasThumbnail: true,
      sizeBytes: 6 * MiB,
    });
  });

  it('shows the failure reason of a video in error', async () => {
    const publicId = await insertVideo('error', {
      failure_reason: 'INVALID_MEDIA',
    });

    const res = await get(publicId, ownerToken).expect(200);

    expect(res.body.status).toBe('error');
    expect(res.body.failureReason).toBe('INVALID_MEDIA');
  });

  it('hides the video from a non-owner with 404 VIDEO_NOT_FOUND', async () => {
    const publicId = await createDraft();

    const res = await get(publicId, otherToken).expect(404);

    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });

  it('rejects a request without a token with 401', async () => {
    const publicId = await createDraft();

    await get(publicId, null).expect(401);
  });
});
