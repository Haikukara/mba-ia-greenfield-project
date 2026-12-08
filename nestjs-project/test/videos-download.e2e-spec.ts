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

describe('GET /videos/:publicId/download (e2e)', () => {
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
    status: 'draft' | 'processing' | 'ready' | 'error',
    withObject: boolean,
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Download video',
        filename: 'meu video.mp4',
        contentType: 'video/mp4',
        sizeBytes: 6 * MiB,
      })
      .expect(201);
    const publicId: string = res.body.publicId;
    if (status === 'draft') return publicId;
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

  it('redirects a ready video anonymously to an attachment download', async () => {
    const publicId = await createVideo('ready', true);

    const res = await request(app.getHttpServer())
      .get(`/videos/${publicId}/download`)
      .redirects(0)
      .expect(302);

    const file = await fetch(res.headers.location);
    expect(file.status).toBe(200);
    const disposition = file.headers.get('content-disposition') ?? '';
    expect(disposition).toContain('attachment');
    expect(decodeURIComponent(disposition)).toContain('meu video.mp4');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(
      Buffer.alloc(1024, 3),
    );
  });

  it.each(['draft', 'processing', 'error'] as const)(
    'rejects a %s video with 409 VIDEO_NOT_READY',
    async (status) => {
      const publicId = await createVideo(status, false);

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/download`)
        .expect(409);

      expect(res.body.error).toBe('VIDEO_NOT_READY');
    },
  );

  it('returns 404 VIDEO_NOT_FOUND for an unknown public id', async () => {
    const res = await request(app.getHttpServer())
      .get('/videos/inexistente01/download')
      .expect(404);

    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });
});
