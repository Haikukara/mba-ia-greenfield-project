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
import { thumbnailKey } from '../src/storage/storage.constants';
import { Video } from '../src/videos/entities/video.entity';

const MiB = 1024 * 1024;

describe('GET /videos/:publicId/thumbnail (e2e)', () => {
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
    withThumbnail: boolean,
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Thumbnail video',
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
    let thumbnail_key: string | null = null;
    if (withThumbnail) {
      thumbnail_key = thumbnailKey(video.id);
      await storage.putObject(
        thumbnail_key,
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
        'image/jpeg',
      );
    }
    await repo.update(
      { id: video.id },
      { status, upload_id: null, thumbnail_key },
    );
    return publicId;
  }

  it('redirects a ready video anonymously to the thumbnail image', async () => {
    const publicId = await createVideo('ready', true);

    const res = await request(app.getHttpServer())
      .get(`/videos/${publicId}/thumbnail`)
      .redirects(0)
      .expect(302);

    expect(res.headers['cache-control']).toBe('no-store');
    const image = await fetch(res.headers.location);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
  });

  it('rejects a video that is not ready with 409 VIDEO_NOT_READY', async () => {
    const publicId = await createVideo('processing', false);

    const res = await request(app.getHttpServer())
      .get(`/videos/${publicId}/thumbnail`)
      .expect(409);

    expect(res.body.error).toBe('VIDEO_NOT_READY');
  });

  it('returns 404 VIDEO_NOT_FOUND for a ready video without thumbnail', async () => {
    const publicId = await createVideo('ready', false);

    const res = await request(app.getHttpServer())
      .get(`/videos/${publicId}/thumbnail`)
      .expect(404);

    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });

  it('returns 404 VIDEO_NOT_FOUND for an unknown public id', async () => {
    const res = await request(app.getHttpServer())
      .get('/videos/inexistente01/thumbnail')
      .expect(404);

    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });
});
