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

interface DraftResponse {
  publicId: string;
  upload: { parts: { partNumber: number; url: string }[] };
}

describe('POST /videos/:publicId/upload-completions (e2e)', () => {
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
    // Smallest legal part size so a ~6 MiB upload has two parts.
    process.env.VIDEO_PART_SIZE_BYTES = String(5 * MiB);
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

  async function createDraft(sizeBytes: number): Promise<DraftResponse> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Upload completion',
        filename: 'a.mp4',
        contentType: 'video/mp4',
        sizeBytes,
      })
      .expect((r) => {
        if (r.status !== 201) throw new Error(JSON.stringify(r.body));
      });
    return res.body;
  }

  async function putPart(url: string, bytes: number): Promise<string> {
    const res = await fetch(url, {
      method: 'PUT',
      body: Buffer.alloc(bytes, 7),
    });
    expect(res.status).toBe(200);
    return res.headers.get('etag') as string;
  }

  async function uploadAllParts(
    draft: DraftResponse,
    sizes: number[],
  ): Promise<{ partNumber: number; etag: string }[]> {
    const parts: { partNumber: number; etag: string }[] = [];
    for (const [i, size] of sizes.entries()) {
      const part = draft.upload.parts[i];
      parts.push({
        partNumber: part.partNumber,
        etag: await putPart(part.url, size),
      });
    }
    return parts;
  }

  function complete(publicId: string, token: string | null, body: object) {
    const req = request(app.getHttpServer()).post(
      `/videos/${publicId}/upload-completions`,
    );
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  }

  const statusOf = async (publicId: string): Promise<string | undefined> =>
    (await dataSource.getRepository(Video).findOneBy({ public_id: publicId }))
      ?.status;

  it('completes the upload and moves the video to processing', async () => {
    const draft = await createDraft(6 * MiB);
    const parts = await uploadAllParts(draft, [5 * MiB, 1 * MiB]);

    const res = await complete(draft.publicId, ownerToken, { parts }).expect(
      202,
    );

    expect(res.body.status).toBe('processing');
    expect(res.body.publicId).toBe(draft.publicId);
    expect(await statusOf(draft.publicId)).toBe('processing');
  });

  it('rejects a second completion with 409 INVALID_VIDEO_STATE', async () => {
    const draft = await createDraft(6 * MiB);
    const parts = await uploadAllParts(draft, [5 * MiB, 1 * MiB]);
    await complete(draft.publicId, ownerToken, { parts }).expect(202);

    const res = await complete(draft.publicId, ownerToken, { parts }).expect(
      409,
    );

    expect(res.body.error).toBe('INVALID_VIDEO_STATE');
  });

  it('hides the video from a non-owner with 404 VIDEO_NOT_FOUND', async () => {
    const draft = await createDraft(6 * MiB);
    const parts = await uploadAllParts(draft, [5 * MiB, 1 * MiB]);

    const res = await complete(draft.publicId, otherToken, { parts }).expect(
      404,
    );

    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
    expect(await statusOf(draft.publicId)).toBe('draft');
  });

  it('rejects a request without a token with 401', async () => {
    const draft = await createDraft(6 * MiB);

    await complete(draft.publicId, null, {
      parts: [{ partNumber: 1, etag: 'x' }],
    }).expect(401);
  });

  it('rejects empty parts with 400 VALIDATION_ERROR', async () => {
    const draft = await createDraft(6 * MiB);

    const res = await complete(draft.publicId, ownerToken, {
      parts: [],
    }).expect(400);

    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  it('rejects incomplete parts with 422 UPLOAD_INCOMPLETE and keeps the draft', async () => {
    const draft = await createDraft(6 * MiB);
    const [first] = await uploadAllParts(draft, [5 * MiB]);

    const res = await complete(draft.publicId, ownerToken, {
      parts: [first, { partNumber: 2, etag: '"deadbeef"' }],
    }).expect(422);

    expect(res.body.error).toBe('UPLOAD_INCOMPLETE');
    expect(await statusOf(draft.publicId)).toBe('draft');
  });

  it('rejects a stored size different from the declared one with 422 UPLOAD_SIZE_MISMATCH', async () => {
    const draft = await createDraft(6 * MiB);
    const parts = await uploadAllParts(draft, [5 * MiB]);

    const res = await complete(draft.publicId, ownerToken, { parts }).expect(
      422,
    );

    expect(res.body.error).toBe('UPLOAD_SIZE_MISMATCH');
  });
});
