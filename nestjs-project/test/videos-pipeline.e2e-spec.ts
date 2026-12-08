import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { VIDEO_PROCESSING_QUEUE } from '../src/queue/queue.constants';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  createFixtureDir,
  createTestMp4,
  createTextFile,
  padMp4,
  type MediaFixtureDir,
} from '../src/test/media-fixtures';
import { Video } from '../src/videos/entities/video.entity';
import { WorkerModule } from '../src/worker/worker.module';

const MiB = 1024 * 1024;
const PROCESSING_TIMEOUT_MS = 60_000;

interface Draft {
  publicId: string;
  upload: {
    partSizeBytes: number;
    parts: { partNumber: number; url: string }[];
  };
}

describe('Video pipeline (e2e: API + worker, real Postgres/Redis/storage/ffmpeg)', () => {
  const originalEnv = { ...process.env };
  let app: INestApplication<App>;
  let workerModule: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let throttlerStorage: ThrottlerStorageService;
  let fixtures: MediaFixtureDir;
  let token: string;

  beforeAll(async () => {
    // The container cannot reach the browser-facing endpoint.
    process.env.STORAGE_PUBLIC_ENDPOINT = process.env.STORAGE_ENDPOINT;
    process.env.VIDEO_PART_SIZE_BYTES = String(5 * MiB);
    fixtures = await createFixtureDir();

    const apiModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = apiModule.createNestApplication();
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
    dataSource = apiModule.get(DataSource);
    storage = apiModule.get(StorageService);
    queue = apiModule.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    throttlerStorage = apiModule.get<ThrottlerStorageService>(ThrottlerStorage);

    // The worker runs in the same process as a plain application context.
    workerModule = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await workerModule.init();
  });

  afterAll(async () => {
    await cleanUp();
    await workerModule.close();
    await app.close();
    await fixtures.cleanup();
    process.env = originalEnv;
  });

  beforeEach(async () => {
    await cleanUp();
    throttlerStorage.storage.clear();
    token = await registerConfirmAndLogin('pipeline@example.com');
  });

  async function cleanUp(): Promise<void> {
    const videos = await dataSource.getRepository(Video).find();
    for (const video of videos) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.storage_key, video.upload_id);
      }
      await (await queue.getJob(video.id))?.remove().catch(() => undefined);
      await storage.deleteByPrefix(`videos/${video.id}/`);
    }
    await cleanAllTables(dataSource);
  }

  async function registerConfirmAndLogin(email: string): Promise<string> {
    const password = 'password123';
    const mailService = app.get(MailService);
    let confirmationToken = '';
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        confirmationToken = t;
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

  /** Creates the draft, PUTs every part straight to the storage, completes. */
  async function uploadAndComplete(file: string): Promise<string> {
    const body = await readFile(file);
    const created = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Pipeline video',
        filename: 'pipeline.mp4',
        contentType: 'video/mp4',
        sizeBytes: body.length,
      })
      .expect(201);
    const draft = created.body as Draft;
    expect(draft.upload.parts).toHaveLength(
      Math.ceil(body.length / draft.upload.partSizeBytes),
    );

    const parts: { partNumber: number; etag: string }[] = [];
    for (const part of draft.upload.parts) {
      // Part URLs point at the storage, never at the API.
      expect(part.url.startsWith(process.env.STORAGE_ENDPOINT as string)).toBe(
        true,
      );
      const start = (part.partNumber - 1) * draft.upload.partSizeBytes;
      const put = await fetch(part.url, {
        method: 'PUT',
        body: body.subarray(start, start + draft.upload.partSizeBytes),
      });
      expect(put.status).toBe(200);
      parts.push({
        partNumber: part.partNumber,
        etag: put.headers.get('etag') as string,
      });
    }

    await request(app.getHttpServer())
      .post(`/videos/${draft.publicId}/upload-completions`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts })
      .expect(202);
    return draft.publicId;
  }

  async function waitForFinalStatus(
    publicId: string,
  ): Promise<Record<string, any>> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    for (;;) {
      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      if (res.body.status === 'ready' || res.body.status === 'error') {
        return res.body;
      }
      if (Date.now() > deadline) {
        throw new Error(`Video still ${res.body.status} after 60 s`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  it('processes an uploaded MP4 to ready and serves stream, download and thumbnail', async () => {
    const file = await createTestMp4(fixtures.dir, {
      seconds: 3,
      width: 320,
      height: 240,
    });
    const size = await padMp4(file, 6 * MiB);
    expect(size).toBeGreaterThan(5 * MiB);
    const original = await readFile(file);

    const publicId = await uploadAndComplete(file);
    const video = await waitForFinalStatus(publicId);

    expect(video.status).toBe('ready');
    expect(video.durationSeconds).toBeGreaterThan(0);
    expect(video.width).toBe(320);
    expect(video.hasThumbnail).toBe(true);

    const stream = await request(app.getHttpServer())
      .get(`/videos/${publicId}/stream`)
      .redirects(0)
      .expect(302);
    const ranged = await fetch(stream.headers.location, {
      headers: { Range: 'bytes=0-99' },
    });
    expect(ranged.status).toBe(206);
    expect((await ranged.arrayBuffer()).byteLength).toBe(100);

    const download = await request(app.getHttpServer())
      .get(`/videos/${publicId}/download`)
      .redirects(0)
      .expect(302);
    const downloaded = await fetch(download.headers.location);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('content-disposition')).toContain(
      'attachment',
    );
    expect(Buffer.from(await downloaded.arrayBuffer()).equals(original)).toBe(
      true,
    );

    const thumbnail = await request(app.getHttpServer())
      .get(`/videos/${publicId}/thumbnail`)
      .redirects(0)
      .expect(302);
    const image = await fetch(thumbnail.headers.location);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
  });

  it('ends a non-video upload in error with INVALID_MEDIA', async () => {
    const file = await createTextFile(fixtures.dir);

    const publicId = await uploadAndComplete(file);
    const video = await waitForFinalStatus(publicId);

    expect(video.status).toBe('error');
    expect(video.failureReason).toBe('INVALID_MEDIA');
    expect(video.hasThumbnail).toBe(false);
  });
});
