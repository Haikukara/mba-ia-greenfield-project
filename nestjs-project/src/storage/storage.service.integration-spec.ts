import { randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { UploadIncompleteException } from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { StorageProvisionerService } from './storage-provisioner.service';
import { StorageModule } from './storage.module';
import { StorageService, type UploadedPart } from './storage.service';

const PART_SIZE = 5 * 1024 * 1024;

const rawGet = (
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: Record<string, unknown> }> =>
  new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET', headers }, (res) => {
      res.resume();
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers }),
      );
    });
    req.on('error', reject);
    req.end();
  });

describe('StorageService (integration, real storage)', () => {
  const originalEnv = { ...process.env };
  let moduleRef: TestingModule;
  let service: StorageService;
  const prefix = `videos/test-${randomUUID()}/`;

  beforeAll(async () => {
    // Containers cannot reach the browser-facing endpoint; sign for the internal host.
    process.env.STORAGE_PUBLIC_ENDPOINT = process.env.STORAGE_ENDPOINT;
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await moduleRef.get(StorageProvisionerService).provision();
    service = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await service.deleteByPrefix(prefix);
    await moduleRef.close();
    process.env = originalEnv;
  });

  const uploadTwoParts = async (key: string) => {
    const uploadId = await service.createMultipartUpload(key, 'video/mp4');
    const urls = await service.presignUploadParts(key, uploadId, 2, 600);
    const bodies = [randomBytes(PART_SIZE), randomBytes(1024)];
    const parts: UploadedPart[] = [];
    for (const [index, { url, partNumber }] of urls.entries()) {
      const response = await fetch(url, { method: 'PUT', body: bodies[index] });
      expect(response.status).toBe(200);
      const etag = response.headers.get('etag');
      expect(etag).toBeTruthy();
      parts.push({ partNumber, etag: etag! });
    }
    return { uploadId, parts, total: PART_SIZE + 1024 };
  };

  it('uploads two parts via presigned URLs and reports the summed size', async () => {
    const key = `${prefix}multipart.mp4`;
    const { uploadId, parts, total } = await uploadTwoParts(key);

    const result = await service.completeMultipartUpload(key, uploadId, parts);
    const head = await service.headObject(key);

    expect(result).toEqual({ status: 'completed' });
    expect(head?.contentLength).toBe(total);
  });

  it('serves a 206 for a Range request on a presigned GET URL', async () => {
    const key = `${prefix}range.bin`;
    await service.putObject(key, randomBytes(1024), 'application/octet-stream');
    const url = await service.presignGetUrl(key, { ttl: 600 });

    const response = await fetch(url, { headers: { Range: 'bytes=100-199' } });
    await response.arrayBuffer();

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toMatch(/^bytes 100-199\//);
  });

  it('sets Content-Disposition for download URLs', async () => {
    const key = `${prefix}download.bin`;
    await service.putObject(
      key,
      Buffer.from('hello'),
      'application/octet-stream',
    );
    const url = await service.presignGetUrl(key, {
      ttl: 600,
      downloadFilename: 'meu video.mp4',
    });

    const response = await fetch(url);
    await response.arrayBuffer();

    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="meu video.mp4"',
    );
  });

  it('rejects a signed URL used with a different host', async () => {
    const key = `${prefix}host.bin`;
    await service.putObject(
      key,
      Buffer.from('hello'),
      'application/octet-stream',
    );
    const url = await service.presignGetUrl(key, { ttl: 600 });

    const response = await rawGet(url, { Host: 'attacker.example:8333' });

    expect(response.status).toBe(403);
  });

  it('throws UploadIncompleteException for an invalid part list', async () => {
    const key = `${prefix}invalid.mp4`;
    const { uploadId } = await uploadTwoParts(key);

    await expect(
      service.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"deadbeef"' },
        { partNumber: 2, etag: '"cafebabe"' },
      ]),
    ).rejects.toBeInstanceOf(UploadIncompleteException);
    await service.abortMultipartUpload(key, uploadId);
  });

  it('returns null for a missing object and deletes by prefix', async () => {
    const key = `${prefix}gone.bin`;
    await service.putObject(key, Buffer.from('x'), 'application/octet-stream');

    await service.deleteByPrefix(`${prefix}gone`);

    await expect(service.headObject(key)).resolves.toBeNull();
  });
});
